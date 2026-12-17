/** Sender-side transfer orchestration. */

import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  ATTACHMENT_DIR, CANCEL_MARKER, COMMIT_MARKER, HEARTBEAT_FRESH_MS, LOG_DIR,
  MANIFEST_FILE, OUT_DIR, PLUGIN_VERSION, PROTOCOL, SUPPORTED_SESSION_FORMAT, TRASH_DIR,
} from './protocol.js'
import { TransferError } from './errors.js'
import { collectAttachmentRefs } from './attachments.js'
import { disposeLiveAgent } from './agent-control.js'
import { ensureDir, hashFile, pathExists, removeTree, writeJsonAtomic } from './files.js'
import { relativeInside } from './path-utils.js'
import {
  remoteTransferPaths, resolveRemoteDshHome, runSshRaw, shellQuote, uploadDirectory,
  waitRemoteFile, writeRemoteMarker,
} from './ssh.js'

function requiredServices(ctx) {
  const services = {}
  for (const name of ['sessionPersistence', 'sessionQuery', 'sessions', 'attachments', 'agents', 'workspaceRegistry']) {
    const value = ctx.get(name)
    if (value === undefined) {
      throw new TransferError('session-transfer/internal', `Host service "${name}" is unavailable`)
    }
    services[name] = value
  }
  return services
}

function sessionsRootOf(config, services) {
  const root = services.sessionPersistence?.config?.root
  return typeof root === 'string' && root !== '' ? path.resolve(root) : path.join(config.dshHome, 'sessions')
}

function attachmentsRootOf(config, services) {
  const root = services.attachments?.root
  return typeof root === 'string' && root !== '' ? path.resolve(root) : path.join(config.dshHome, 'attachments', 'v1')
}

function assertAgentIdle(agent, sessionId) {
  if (agent === undefined) return
  if (agent.status !== 'idle') {
    throw new TransferError('session-transfer/running', 'the session is busy; wait for the current turn to finish', {
      sessionId,
    })
  }
  const inbox = agent.inbox
  if ((inbox?.nextTurn?.length ?? 0) > 0 || (inbox?.nextStep?.length ?? 0) > 0) {
    throw new TransferError('session-transfer/pending-input', 'the session has queued input; clear it before transferring', {
      sessionId,
    })
  }
}

function collectTree(trace, includeSubagents, rootId) {
  const ids = [rootId]
  if (!includeSubagents) return ids
  const seen = new Set(ids)
  const visit = (nodes) => {
    for (const node of nodes ?? []) {
      const header = node?.session?.header
      // Only subagent lineage belongs to this conversation. Historical ordinary
      // forks may also carry parentSession and are intentionally left alone.
      if (header === undefined || header.origin !== 'subagent') continue
      if (seen.has(header.id)) continue
      seen.add(header.id)
      ids.push(header.id)
      visit(node.descendants)
    }
  }
  visit(trace.descendants)
  return ids
}

async function readDshVersion() {
  const dir = process.env.DSH_INSTALL_DIR
  if (typeof dir !== 'string' || dir === '') return null
  try {
    const manifest = JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8'))
    return typeof manifest.version === 'string' ? manifest.version : null
  } catch {
    return null
  }
}

async function readStoredSession(services, id) {
  const handle = await services.sessionPersistence.open(id, 'read')
  try {
    const result = await handle.read()
    return {
      header: handle.header,
      inheritedEventCount: handle.inheritedEventCount,
      events: result.events,
    }
  } finally {
    await handle.close()
  }
}

function attachmentRelativePath(hostPath, kind, attachmentRoot) {
  if (typeof hostPath !== 'string' || hostPath === '') return undefined
  const fromRoot = relativeInside(attachmentRoot, hostPath)
  if (fromRoot !== undefined) return fromRoot
  const marker = kind === 'image' ? '/objects/' : '/file-objects/'
  const at = hostPath.lastIndexOf(marker)
  if (at === -1) return undefined
  return hostPath.slice(at + 1).split(path.sep).join('/')
}

function attachmentPathPattern(relPath, kind, digest) {
  const prefix = kind === 'image' ? 'objects' : 'file-objects'
  return new RegExp(`^${prefix}/[0-9a-f]{2}/${digest}$`).test(relPath)
}

function collectAttachment(services, config, attachmentsByRel, attachmentsRoot, kind, attachmentId, ref) {
  const hostPath = kind === 'image'
    ? services.attachments.imageHostPath?.(ref)
    : services.attachments.fileHostPath?.(ref)
  if (typeof hostPath !== 'string' || hostPath === '') {
    throw new TransferError('session-transfer/attachment-missing', `attachment ${attachmentId} has no host file`, {
      attachmentId,
    })
  }
  const match = /^sha256:([0-9a-f]{64})$/.exec(attachmentId)
  if (match === null) {
    throw new TransferError('session-transfer/attachment-missing', `unsupported attachment id ${attachmentId}`, {
      attachmentId,
    })
  }
  const digest = match[1]
  const relPath = attachmentRelativePath(hostPath, kind, attachmentsRoot)
  if (relPath === undefined || !attachmentPathPattern(relPath, kind, digest)) {
    throw new TransferError('session-transfer/attachment-missing', `attachment ${attachmentId} has an unexpected store path`, {
      attachmentId,
    })
  }
  const existing = attachmentsByRel.get(relPath)
  if (existing !== undefined) return
  attachmentsByRel.set(relPath, {
    hostPath,
    kind,
    attachmentId,
    sha256: digest,
    size: 0,
  })
}

function errorFromTargetAck(ack, config, phase) {
  const targetCode = typeof ack?.code === 'string' ? ack.code : 'rejected'
  const reason = typeof ack?.message === 'string' && ack.message !== ''
    ? ack.message
    : 'the target rejected the transfer'
  let code = phase === 'result' ? 'session-transfer/target-failed' : 'session-transfer/target-rejected'
  if (targetCode === 'conflict') code = 'session-transfer/conflict'
  else if (targetCode === 'workspace-missing') code = 'session-transfer/workspace-missing'
  else if (targetCode === 'protocol' || targetCode === 'version' || targetCode === 'format') {
    code = 'session-transfer/target-version'
  }
  return new TransferError(code, reason, {
    target: config.peer.label,
    targetCode,
    reason,
    ...(typeof ack?.sessionId === 'string' ? { sessionId: ack.sessionId } : {}),
  })
}

function parseAck(raw) {
  try {
    return JSON.parse(raw)
  } catch {
    throw new TransferError('session-transfer/target-rejected', 'the target returned an invalid acknowledgement')
  }
}

async function checkTargetHeartbeat(peer, paths) {
  const quoted = shellQuote(paths.heartbeat)
  let result
  try {
    result = await runSshRaw(peer, `if [ -f ${quoted} ]; then cat ${quoted}; else exit 4; fi`, { timeoutMs: 15_000 })
  } catch (error) {
    throw new TransferError('session-transfer/target-unavailable', 'the target could not be reached over SSH', {
      target: peer.sshTarget,
      reason: error instanceof Error ? error.message : String(error),
    })
  }
  if (result.timedOut) {
    throw new TransferError('session-transfer/target-unavailable', 'the target did not answer over SSH', {
      target: peer.sshTarget,
    })
  }
  if (result.code === 4) {
    throw new TransferError('session-transfer/target-unavailable', 'the target DSH does not have the transfer plugin running', {
      target: peer.sshTarget,
    })
  }
  if (result.code !== 0) {
    throw new TransferError('session-transfer/target-unavailable', 'the target could not be reached over SSH', {
      target: peer.sshTarget,
      reason: (result.stderr || result.stdout).trim() || `SSH exited with ${String(result.code)}`,
    })
  }
  let heartbeat
  try {
    heartbeat = JSON.parse(result.stdout)
  } catch {
    throw new TransferError('session-transfer/target-unavailable', 'the target heartbeat is unreadable', {
      target: peer.sshTarget,
    })
  }
  if (heartbeat?.protocol !== PROTOCOL) {
    throw new TransferError('session-transfer/target-version', 'the target transfer plugin uses a different protocol', {
      target: peer.sshTarget,
    })
  }
  if (heartbeat?.sessionFormat !== SUPPORTED_SESSION_FORMAT) {
    throw new TransferError('session-transfer/target-version', 'the target uses a different Session format', {
      target: peer.sshTarget,
    })
  }
  const age = Math.abs(Date.now() - Number(heartbeat?.time))
  if (!Number.isFinite(age) || age > HEARTBEAT_FRESH_MS) {
    throw new TransferError('session-transfer/target-unavailable', 'the target transfer plugin heartbeat is stale', {
      target: peer.sshTarget,
    })
  }
  return heartbeat
}

async function verifySourceUnchanged(services, records, config, errorCode = 'session-transfer/session-changed') {
  for (const record of records) {
    const liveAgent = services.agents.get(record.id)
    try {
      assertAgentIdle(liveAgent, record.id)
    } catch (error) {
      throw new TransferError(errorCode, 'the session changed while the transfer was in progress', {
        sessionId: record.id,
        reason: error instanceof Error ? error.message : String(error),
      })
    }
    const liveSession = services.sessions.get(record.id)
    if (liveSession !== undefined) await services.sessions.flush(liveSession)
    const stat = await services.sessionPersistence.stat(record.id)
    if (stat === undefined || stat.location?.path !== record.sourcePath) {
      throw new TransferError(errorCode, 'the session changed while the transfer was in progress', {
        sessionId: record.id,
      })
    }
    let digest
    try {
      digest = await hashFile(record.sourcePath)
    } catch {
      throw new TransferError(errorCode, 'the session log disappeared while the transfer was in progress', {
        sessionId: record.id,
      })
    }
    if (digest.sha256 !== record.log.sha256 || digest.size !== record.log.size) {
      throw new TransferError(errorCode, 'the session changed while the transfer was in progress', {
        sessionId: record.id,
      })
    }
  }
}

async function stageTransfer(config, tx, records, attachments) {
  const stagingDir = path.join(config.transferRoot, OUT_DIR, tx.transferId)
  await removeTree(stagingDir)
  await ensureDir(path.join(stagingDir, LOG_DIR))
  await ensureDir(path.join(stagingDir, ATTACHMENT_DIR))
  try {
    for (const record of records) {
      const destination = path.join(stagingDir, LOG_DIR, ...record.relPath.split('/'))
      await ensureDir(path.dirname(destination))
      await fs.copyFile(record.sourcePath, destination)
      await fs.chmod(destination, 0o600).catch(() => {})
      const digest = await hashFile(destination)
      record.log = {
        relPath: record.relPath,
        archivePath: `${LOG_DIR}/${record.relPath}`,
        size: digest.size,
        sha256: digest.sha256,
      }
    }
    for (const [relPath, attachment] of attachments) {
      const destination = path.join(stagingDir, ATTACHMENT_DIR, ...relPath.split('/'))
      await ensureDir(path.dirname(destination))
      await fs.copyFile(attachment.hostPath, destination)
      await fs.chmod(destination, 0o600).catch(() => {})
      const digest = await hashFile(destination)
      if (digest.sha256 !== attachment.sha256) {
        throw new TransferError('session-transfer/attachment-corrupt', `attachment ${attachment.attachmentId} changed while it was copied`, {
          attachmentId: attachment.attachmentId,
        })
      }
      attachment.size = digest.size
    }
    const manifest = {
      protocol: PROTOCOL,
      transferId: tx.transferId,
      createdAt: tx.startedAt,
      rootSessionId: tx.sessionId,
      source: {
        hostname: os.hostname(),
        dshVersion: await readDshVersion(),
      },
      sessions: records.map(record => ({
        id: record.id,
        header: record.header,
        log: record.log,
      })),
      attachments: [...attachments.entries()].map(([relPath, attachment]) => ({
        relPath,
        archivePath: `${ATTACHMENT_DIR}/${relPath}`,
        size: attachment.size,
        sha256: attachment.sha256,
      })),
      sessionFormat: SUPPORTED_SESSION_FORMAT,
    }
    await writeJsonAtomic(path.join(stagingDir, MANIFEST_FILE), manifest)
    return stagingDir
  } catch (error) {
    await removeTree(stagingDir).catch(() => {})
    throw error
  }
}

async function cleanupSource(ctx, config, tx, records, services) {
  const sessionsRoot = sessionsRootOf(config, services)
  const trashRoot = path.join(config.transferRoot, TRASH_DIR, tx.transferId)
  for (const record of records) {
    await disposeLiveAgent(ctx, record.id)
  }
  await ensureDir(trashRoot)
  try {
    for (const record of records) {
      const sessionDirectory = path.dirname(record.sourcePath)
      if (relativeInside(sessionsRoot, sessionDirectory) === undefined) {
        throw new TransferError('session-transfer/cleanup-failed', 'refusing to remove a path outside the session store', {
          sessionId: record.id,
        })
      }
      let destination = path.join(trashRoot, path.basename(sessionDirectory))
      let suffix = 1
      while (await pathExists(destination)) {
        destination = path.join(trashRoot, `${path.basename(sessionDirectory)}-${String(suffix)}`)
        suffix += 1
      }
      try {
        await fs.rename(sessionDirectory, destination)
      } catch (error) {
        if (error?.code !== 'ENOENT') {
          throw new TransferError('session-transfer/cleanup-failed', 'could not remove the source session directory', {
            sessionId: record.id,
            reason: error instanceof Error ? error.message : String(error),
          })
        }
      }
    }
  } finally {
    await removeTree(trashRoot).catch(() => {})
  }
  for (const record of records) {
    if (record.header.cwd === undefined) continue
    try {
      const workspace = await services.workspaceRegistry.resolveByPath(record.header.cwd)
      if (workspace !== undefined) await workspace.detachSession(record.id)
    } catch (error) {
      // The stored session is already gone; a stale membership is a smaller
      // problem than turning a completed transfer into an error.
      ctx.logger?.warn?.('[session-transfer] could not detach %s from its workspace: %s', record.id, error instanceof Error ? error.message : String(error))
    }
  }
}

/**
 * Create the sender manager attached to one Host entry.
 * @param {object} ctx Host plugin context
 * @param {object} config normalized plugin config
 * @returns {{ info: Function, start: Function, status: Function }}
 */
export function createSource(ctx, config) {
  let current = null

  function publicStatus(tx) {
    return {
      transferId: tx.transferId,
      sessionId: tx.sessionId,
      state: tx.state,
      phase: tx.phase,
      message: tx.message ?? null,
      errorCode: tx.errorCode ?? null,
      errorMessage: tx.errorMessage ?? null,
      errorDetails: tx.errorDetails ?? null,
      targetLabel: config.peer.label,
      sessionCount: tx.sessionCount,
      attachmentCount: tx.attachmentCount,
      startedAt: tx.startedAt,
      updatedAt: tx.updatedAt,
    }
  }

  async function info() {
    return {
      enabled: config.senderEnabled,
      pluginVersion: PLUGIN_VERSION,
      peerId: config.peer.id,
      peerLabel: config.peer.label,
      includeSubagents: config.includeSubagents,
      active: current?.state === 'running' ? publicStatus(current) : null,
    }
  }

  async function start(sessionId) {
    if (!config.senderEnabled) {
      throw new TransferError('session-transfer/disabled', 'this DSH host is not configured as a sender')
    }
    if (typeof sessionId !== 'string' || sessionId === '' || sessionId.length > 512) {
      throw new TransferError('session-transfer/bad-request', 'sessionId is required')
    }
    if (current?.state === 'running') {
      throw new TransferError('session-transfer/busy', 'another session transfer is already running')
    }
    const services = requiredServices(ctx)
    const stat = await services.sessionPersistence.stat(sessionId)
    if (stat === undefined || stat.location?.path === undefined) {
      throw new TransferError('session-transfer/not-found', 'the session was not found or has no durable log yet')
    }
    if (stat.header.origin === 'subagent') {
      throw new TransferError('session-transfer/subagent', 'a subagent session cannot be transferred on its own')
    }
    if (stat.header.version !== SUPPORTED_SESSION_FORMAT
      || (stat.formatStatus !== undefined && stat.formatStatus !== 'current')) {
      throw new TransferError('session-transfer/format-not-current', 'open or resume the session once to update its storage format before transferring')
    }
    assertAgentIdle(services.agents.get(sessionId), sessionId)
    if (stat.header.cwd === undefined) {
      throw new TransferError('session-transfer/no-cwd', 'the session has no recorded working directory')
    }
    const tx = {
      transferId: randomUUID(),
      sessionId,
      state: 'running',
      phase: 'checking',
      message: null,
      errorCode: null,
      errorMessage: null,
      errorDetails: null,
      startedAt: Date.now(),
      updatedAt: Date.now(),
      sessionCount: undefined,
      attachmentCount: undefined,
    }
    current = tx
    void runTransfer(ctx, config, tx, services).catch(error => {
      ctx.logger?.warn?.('[session-transfer] sender crashed outside its own error handling: %s', error instanceof Error ? error.message : String(error))
    })
    return { transferId: tx.transferId }
  }

  async function status(transferId) {
    if (current === null || (transferId !== undefined && current.transferId !== transferId)) {
      throw new TransferError('session-transfer/not-found', 'transfer not found')
    }
    return publicStatus(current)
  }

  return { info, start, status }
}

/** Mutate the transfer state object shared with the Host RPC surface. */
function patch(tx, values) {
  Object.assign(tx, values, { updatedAt: Date.now() })
}

async function waitForAck(peer, remote, tx, suffix, timeoutMs) {
  const remotePath = path.posix.join(remote.paths.acks, `${tx.transferId}${suffix}`)
  const raw = await waitRemoteFile(peer, remotePath, timeoutMs)
  return parseAck(raw)
}

async function runTransfer(ctx, config, tx, services) {
  const peer = { sshTarget: config.peer.sshTarget, remoteDshHome: config.peer.remoteDshHome }
  let stagingDir
  let remote
  let uploaded = false
  let commitSent = false
  let committed = false
  try {
    patch(tx, { phase: 'checking' })
    const trace = await services.sessionQuery.traceSession(tx.sessionId)
    if (trace.target.header.origin === 'subagent') {
      throw new TransferError('session-transfer/subagent', 'a subagent session cannot be transferred on its own')
    }
    const ids = collectTree(trace, config.includeSubagents, tx.sessionId)
    for (const id of ids) assertAgentIdle(services.agents.get(id), id)

    const sessionsRoot = sessionsRootOf(config, services)
    const attachmentsRoot = attachmentsRootOf(config, services)
    const records = []
    const attachments = new Map()

    for (const id of ids) {
      const liveSession = services.sessions.get(id)
      if (liveSession !== undefined) await services.sessions.flush(liveSession)
      const stat = await services.sessionPersistence.stat(id)
      if (stat === undefined || stat.location?.kind !== 'jsonl' || stat.location.path === undefined) {
        throw new TransferError('session-transfer/no-log', 'a session in the transfer has no stored log yet', { sessionId: id })
      }
      if (stat.header.version !== SUPPORTED_SESSION_FORMAT
        || (stat.formatStatus !== undefined && stat.formatStatus !== 'current')) {
        throw new TransferError('session-transfer/format-not-current', 'a session in the transfer needs a storage-format update', {
          sessionId: id,
        })
      }
      const relPath = relativeInside(sessionsRoot, stat.location.path)
      if (relPath === undefined) {
        throw new TransferError('session-transfer/internal', 'the session log is outside the configured session store', {
          sessionId: id,
        })
      }
      const stored = await readStoredSession(services, id)
      if (stored.header.id !== id) {
        throw new TransferError('session-transfer/internal', 'the stored session header does not match its id', { sessionId: id })
      }
      const refs = collectAttachmentRefs(stored.events)
      for (const [attachmentId, ref] of refs.images) {
        collectAttachment(services, config, attachments, attachmentsRoot, 'image', attachmentId, ref)
      }
      for (const [attachmentId, ref] of refs.files) {
        collectAttachment(services, config, attachments, attachmentsRoot, 'file', attachmentId, ref)
      }
      records.push({
        id,
        header: stored.header,
        inheritedEventCount: stored.inheritedEventCount,
        sourcePath: stat.location.path,
        relPath,
        log: undefined,
      })
    }
    patch(tx, { sessionCount: records.length, attachmentCount: attachments.size })

    let remoteDshHome
    try {
      remoteDshHome = await resolveRemoteDshHome(peer)
    } catch (error) {
      if (error instanceof TransferError && error.code === 'session-transfer/timeout') throw error
      throw new TransferError('session-transfer/target-unavailable', 'could not resolve the target DSH home', {
        target: peer.sshTarget,
        reason: error instanceof Error ? error.message : String(error),
      })
    }
    remote = { dshHome: remoteDshHome, paths: remoteTransferPaths(remoteDshHome) }
    await checkTargetHeartbeat(peer, remote.paths)

    patch(tx, { phase: 'preparing' })
    stagingDir = await stageTransfer(config, tx, records, attachments)
    patch(tx, { phase: 'uploading' })
    await uploadDirectory(peer, stagingDir, remote.paths.root, tx.transferId, { timeoutMs: config.timeoutMs })
    uploaded = true
    await removeTree(stagingDir).catch(() => {})
    stagingDir = undefined

    patch(tx, { phase: 'waiting-prepared' })
    const prepared = await waitForAck(peer, remote, tx, '.prepared.json', config.timeoutMs)
    if (prepared?.status !== 'prepared') throw errorFromTargetAck(prepared, config, 'prepared')

    await verifySourceUnchanged(services, records, config)

    patch(tx, { phase: 'committing' })
    commitSent = true
    await writeRemoteMarker(peer, path.posix.join(remote.paths.inbox, tx.transferId, COMMIT_MARKER))
    const result = await waitForAck(peer, remote, tx, '.result.json', config.timeoutMs)
    if (result?.status !== 'committed') throw errorFromTargetAck(result, config, 'result')
    committed = true

    await verifySourceUnchanged(services, records, config, 'session-transfer/transferred-not-deleted')
    patch(tx, { phase: 'cleaning' })
    await cleanupSource(ctx, config, tx, records, services)
    for (const record of records) {
      try {
        ctx.emit('api-session/removed', record.id)
      } catch (error) {
        ctx.logger?.warn?.('[session-transfer] could not emit session removal for %s: %s', record.id, error instanceof Error ? error.message : String(error))
      }
    }
    patch(tx, { state: 'done', phase: 'done' })
  } catch (error) {
    if (uploaded && !commitSent && remote !== undefined) {
      try {
        await writeRemoteMarker(peer, path.posix.join(remote.paths.inbox, tx.transferId, CANCEL_MARKER))
      } catch {
        // The target may have moved or already removed the transfer directory.
      }
    }
    let failure = error
    if (committed) {
      failure = new TransferError('session-transfer/transferred-not-deleted',
        'the target received the session, but removing it from this device failed', {
          reason: error instanceof Error ? error.message : String(error),
        })
    }
    const code = failure instanceof TransferError ? failure.code : 'session-transfer/internal'
    const message = failure instanceof Error ? failure.message : String(failure)
    patch(tx, {
      state: 'error',
      phase: 'error',
      errorCode: code,
      errorMessage: message,
      errorDetails: failure instanceof TransferError ? failure.details : {},
    })
    ctx.logger?.warn?.('[session-transfer] transfer %s failed (%s): %s', tx.transferId, code, message)
  } finally {
    if (stagingDir !== undefined) await removeTree(stagingDir).catch(() => {})
  }
}
