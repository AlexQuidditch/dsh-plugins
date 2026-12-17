/** Receiver-side watcher and transactional importer. */

import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  ACK_DIR, ATTACHMENT_DIR, CANCEL_MARKER, COMMIT_MARKER, HEARTBEAT_FILE, HEARTBEAT_INTERVAL_MS,
  INBOX_DIR, LOG_DIR, MANIFEST_FILE, MAX_MANIFEST_BYTES, PLUGIN_VERSION, PREPARED_MARKER, PROCESSING_DIR, PROTOCOL,
  STAGING_DIR, SUPPORTED_SESSION_FORMAT,
} from './protocol.js'
import { TransferError } from './errors.js'
import {
  ensureDir, hashFile, isRegularFile, pathExists, removeTree, writeFileAtomic,
  writeJsonAtomic,
} from './files.js'
import { resolveInside } from './path-utils.js'

const STALE_PREPARED_MS = 30 * 60 * 1000
const CANONICAL_LOG = /^session(?:\.v\d+)?\.jsonl(?:\.zstd)?$/
const SHA256 = /^[0-9a-f]{64}$/
const ATTACHMENT_REL = /^(?:objects|file-objects)\/[0-9a-f]{2}\/[0-9a-f]{64}$/

function targetServices(services) {
  const persistence = services.sessionPersistence
  const root = persistence?.config?.root
  if (typeof root !== 'string' || root === '') {
    throw new TransferError('unsupported-backend', 'the target Session persistence backend does not expose a JSONL root')
  }
  const attachmentRoot = services.attachments?.root
  if (typeof attachmentRoot !== 'string' || attachmentRoot === '') {
    throw new TransferError('unsupported-backend', 'the target attachment provider does not expose a local store root')
  }
  const compression = persistence.config?.compression === 'none' ? 'none' : 'zstd'
  return {
    persistence,
    sessionsRoot: path.resolve(root),
    attachmentsRoot: path.resolve(attachmentRoot),
    compression,
  }
}

function canonicalFileName(relPath) {
  return CANONICAL_LOG.test(path.posix.basename(relPath))
}

function compressionMatches(relPath, compression) {
  return compression === 'none'
    ? relPath.endsWith('.jsonl')
    : relPath.endsWith('.jsonl.zstd')
}

function ackMeta(tx) {
  return {
    protocol: PROTOCOL,
    transferId: tx,
    at: Date.now(),
    target: { hostname: os.hostname() },
  }
}

function ackPath(config, tx, suffix) {
  return path.join(config.transferRoot, ACK_DIR, `${tx}${suffix}`)
}

function preparedMarkerPath(transferDir) {
  return path.join(transferDir, PREPARED_MARKER)
}

async function writeAck(config, tx, suffix, value) {
  await writeJsonAtomic(ackPath(config, tx, suffix), value)
}

async function recordError(error) {
  if (error instanceof TransferError) {
    return { code: error.code, message: error.message }
  }
  return { code: 'internal', message: error instanceof Error ? error.message : String(error) }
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

async function loadManifest(transferDir, tx) {
  const manifestPath = path.join(transferDir, MANIFEST_FILE)
  let info
  try {
    info = await fs.stat(manifestPath)
  } catch {
    throw new TransferError('invalid-manifest', 'the transfer has no manifest')
  }
  if (!info.isFile() || info.size > MAX_MANIFEST_BYTES) {
    throw new TransferError('invalid-manifest', 'the transfer manifest is missing or too large')
  }
  let manifest
  try {
    manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'))
  } catch {
    throw new TransferError('invalid-manifest', 'the transfer manifest is not valid JSON')
  }
  if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new TransferError('invalid-manifest', 'the transfer manifest is not an object')
  }
  if (manifest.protocol !== PROTOCOL) {
    throw new TransferError('protocol', 'the transfer protocol version is not supported')
  }
  if (manifest.transferId !== tx) {
    throw new TransferError('invalid-manifest', 'the manifest transfer id does not match its directory')
  }
  if (manifest.sessionFormat !== SUPPORTED_SESSION_FORMAT) {
    throw new TransferError('format', 'the transfer Session format is not supported')
  }
  if (!Array.isArray(manifest.sessions) || manifest.sessions.length === 0) {
    throw new TransferError('invalid-manifest', 'the transfer has no sessions')
  }
  if (!Array.isArray(manifest.attachments)) {
    throw new TransferError('invalid-manifest', 'the transfer attachment list is missing')
  }
  if (typeof manifest.rootSessionId !== 'string' || manifest.rootSessionId === '') {
    throw new TransferError('invalid-manifest', 'the transfer root session id is missing')
  }

  const ids = new Set()
  const archivePaths = new Set()
  let root
  for (const entry of manifest.sessions) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new TransferError('invalid-manifest', 'a transfer session entry is not an object')
    }
    if (typeof entry.id !== 'string' || entry.id === '') {
      throw new TransferError('invalid-manifest', 'a transfer session has no id')
    }
    if (ids.has(entry.id)) throw new TransferError('invalid-manifest', 'duplicate session id in transfer')
    ids.add(entry.id)
    const header = entry.header
    if (header === null || typeof header !== 'object' || Array.isArray(header)
      || header.id !== entry.id || header.version !== SUPPORTED_SESSION_FORMAT) {
      throw new TransferError('format', 'a transfer session header is invalid or uses an unsupported format', {
        sessionId: entry.id,
      })
    }
    const isRoot = entry.id === manifest.rootSessionId
    if (header.cwd !== undefined && (typeof header.cwd !== 'string' || !path.isAbsolute(header.cwd))) {
      throw new TransferError('invalid-manifest', 'a transfer session header has an invalid cwd', {
        sessionId: entry.id,
      })
    }
    if (isRoot && typeof header.cwd !== 'string') {
      throw new TransferError('invalid-manifest', 'the transfer root session has no absolute cwd', {
        sessionId: entry.id,
      })
    }
    const log = entry.log
    if (log === null || typeof log !== 'object' || Array.isArray(log)
      || typeof log.relPath !== 'string' || typeof log.archivePath !== 'string'
      || !canonicalFileName(log.relPath) || !SHA256.test(log.sha256)
      || !Number.isSafeInteger(log.size) || log.size < 0) {
      throw new TransferError('invalid-manifest', 'a transfer session log entry is invalid', { sessionId: entry.id })
    }
    if (log.archivePath !== `${LOG_DIR}/${log.relPath}`) {
      throw new TransferError('invalid-manifest', 'a transfer session archive path does not match its log path', { sessionId: entry.id })
    }
    const archivePath = resolveInside(transferDir, log.archivePath)
    if (archivePath === undefined) {
      throw new TransferError('invalid-manifest', 'a transfer session archive path escapes the transfer', { sessionId: entry.id })
    }
    archivePaths.add(log.archivePath)
    if (entry.id === manifest.rootSessionId) root = entry
  }
  if (root === undefined) {
    throw new TransferError('invalid-manifest', 'the transfer root session is not among its sessions')
  }

  for (const attachment of manifest.attachments) {
    if (attachment === null || typeof attachment !== 'object' || Array.isArray(attachment)
      || typeof attachment.relPath !== 'string' || !ATTACHMENT_REL.test(attachment.relPath)
      || typeof attachment.archivePath !== 'string' || attachment.archivePath !== `${ATTACHMENT_DIR}/${attachment.relPath}`
      || !SHA256.test(attachment.sha256) || !Number.isSafeInteger(attachment.size) || attachment.size < 0) {
      throw new TransferError('invalid-manifest', 'a transfer attachment entry is invalid')
    }
    if (archivePaths.has(attachment.archivePath)) {
      throw new TransferError('invalid-manifest', 'duplicate archive path in transfer')
    }
    archivePaths.add(attachment.archivePath)
    if (resolveInside(transferDir, attachment.archivePath) === undefined) {
      throw new TransferError('invalid-manifest', 'a transfer attachment path escapes the transfer')
    }
  }
  return { manifest, root }
}

async function verifyArchiveFiles(transferDir, manifest) {
  for (const entry of manifest.sessions) {
    const file = resolveInside(transferDir, entry.log.archivePath)
    if (file === undefined || !(await isRegularFile(file, entry.log.size))) {
      throw new TransferError('missing-file', 'a session log in the transfer is missing', { sessionId: entry.id })
    }
    const digest = await hashFile(file)
    if (digest.sha256 !== entry.log.sha256) {
      throw new TransferError('hash-mismatch', 'a session log in the transfer is corrupt', { sessionId: entry.id })
    }
  }
  for (const attachment of manifest.attachments) {
    const file = resolveInside(transferDir, attachment.archivePath)
    if (file === undefined || !(await isRegularFile(file, attachment.size))) {
      throw new TransferError('missing-file', 'an attachment in the transfer is missing')
    }
    const digest = await hashFile(file)
    if (digest.sha256 !== attachment.sha256) {
      throw new TransferError('hash-mismatch', 'an attachment in the transfer is corrupt')
    }
  }
}

async function validateForPrepare(transferDir, manifest, root, services, config) {
  const target = targetServices(services)
  const existing = await services.sessionPersistence.list()
  const existingIds = new Set(existing.map(snapshot => snapshot.header.id))
  const liveIds = new Set(services.sessions.list().map(session => session.id))

  for (const entry of manifest.sessions) {
    if (existingIds.has(entry.id) || liveIds.has(entry.id)) {
      throw new TransferError('conflict', `the target already has a session with id ${entry.id}`, { sessionId: entry.id })
    }
    if (!compressionMatches(entry.log.relPath, target.compression)) {
      throw new TransferError('format', 'the target Session storage uses a different compression', { sessionId: entry.id })
    }
    const targetLogPath = resolveInside(target.sessionsRoot, entry.log.relPath)
    if (targetLogPath === undefined) {
      throw new TransferError('invalid-manifest', 'a target session path escapes the Session store', { sessionId: entry.id })
    }
    if (await pathExists(path.dirname(targetLogPath))) {
      throw new TransferError('conflict', 'the target already has a session directory for this id', { sessionId: entry.id })
    }
  }

  const workspace = await services.workspaceRegistry.resolveByPath(root.header.cwd)
  if (workspace === undefined) {
    throw new TransferError('workspace-missing', `the target has no workspace for ${root.header.cwd}`, {
      cwd: root.header.cwd,
    })
  }

  for (const attachment of manifest.attachments) {
    const targetPath = resolveInside(target.attachmentsRoot, attachment.relPath)
    if (targetPath === undefined) {
      throw new TransferError('invalid-manifest', 'a target attachment path escapes the attachment store')
    }
    if (await pathExists(targetPath)) {
      if (!(await isRegularFile(targetPath, attachment.size))) {
        throw new TransferError('hash-mismatch', 'a target attachment path already holds different data')
      }
      const digest = await hashFile(targetPath)
      if (digest.sha256 !== attachment.sha256) {
        throw new TransferError('hash-mismatch', 'a target attachment path already holds different data')
      }
    }
  }
}

async function prepareTransfer(ctx, config, tx, transferDir, services) {
  const target = targetServices(services)
  const marker = preparedMarkerPath(transferDir)
  try {
    const { manifest, root } = await loadManifest(transferDir, tx)
    await verifyArchiveFiles(transferDir, manifest)
    await validateForPrepare(transferDir, manifest, root, services, config)
    await writeFileAtomic(marker, `${JSON.stringify({
      protocol: PROTOCOL,
      transferId: tx,
      preparedAt: Date.now(),
      sessionCount: manifest.sessions.length,
      attachmentCount: manifest.attachments.length,
    })}\n`, 0o600)
    await writeAck(config, tx, '.prepared.json', {
      ...ackMeta(tx),
      status: 'prepared',
      sessionCount: manifest.sessions.length,
      attachmentCount: manifest.attachments.length,
    })
    return true
  } catch (error) {
    const failure = await recordError(error)
    try {
      await writeAck(config, tx, '.prepared.json', { ...ackMeta(tx), status: 'failed', ...failure })
    } catch (ackError) {
      ctx.logger?.warn?.('[session-transfer] could not write prepared failure ack: %s', ackError instanceof Error ? ackError.message : String(ackError))
      return false
    }
    await removeTree(transferDir).catch(() => {})
    return false
  }
}

function summaryFrom(header, snapshot, summaryKeys) {
  const metadata = snapshot?.values?.sessionListMetadata
  const values = snapshot === undefined
    ? undefined
    : summaryKeys === undefined
      ? snapshot.values
      : Object.fromEntries([...summaryKeys]
        .filter(key => Object.hasOwn(snapshot.values, key))
        .map(key => [key, snapshot.values[key]]))
  return {
    sessionId: header.id,
    updatedAt: Math.max(header.createdAt, metadata?.lastPromptAt ?? 0),
    agentAvailable: false,
    formatStatus: 'current',
    running: false,
    blank: metadata?.blank ?? false,
    ...(header.cwd === undefined ? {} : { cwd: header.cwd }),
    ...(header.parentSession === undefined ? {} : { parentSessionId: header.parentSession }),
    ...(header.origin === undefined ? {} : { origin: header.origin }),
    ...(values === undefined || Object.keys(values).length === 0
      ? {}
      : { projections: { kind: 'cached', asOfSeq: snapshot.asOfSeq, values } }),
  }
}

async function rollbackSessions(manifest, services) {
  const target = targetServices(services)
  for (const entry of manifest.sessions) {
    if (services.sessions.get(entry.id) !== undefined) continue
    const targetPath = resolveInside(target.sessionsRoot, entry.log.relPath)
    if (targetPath === undefined) continue
    const sessionDirectory = path.dirname(targetPath)
    let matches = false
    try {
      const digest = await hashFile(targetPath)
      matches = digest.sha256 === entry.log.sha256
    } catch {
      // A missing current log still leaves a directory that this attempt may
      // have created for temporary files. Only remove directories identified
      // by this transfer's manifest when the target has no live session.
      matches = await pathExists(sessionDirectory)
    }
    if (matches) await removeTree(sessionDirectory).catch(() => {})
  }
}

async function installSession(entry, transferDir, target, services) {
  const targetPath = resolveInside(target.sessionsRoot, entry.log.relPath)
  if (targetPath === undefined) {
    throw new TransferError('invalid-manifest', 'the session target path escapes the Session store', { sessionId: entry.id })
  }
  if (services.sessions.get(entry.id) !== undefined) {
    throw new TransferError('conflict', `the target has a live session with id ${entry.id}`, { sessionId: entry.id })
  }
  const existing = await services.sessionPersistence.stat(entry.id)
  if (existing !== undefined) {
    if (existing.location?.path !== targetPath) {
      throw new TransferError('conflict', `the target already has a session with id ${entry.id}`, { sessionId: entry.id })
    }
    const digest = await hashFile(targetPath)
    if (digest.sha256 !== entry.log.sha256) {
      throw new TransferError('conflict', 'the target session has different contents', { sessionId: entry.id })
    }
    return false
  }

  const sessionDirectory = path.dirname(targetPath)
  if (await pathExists(targetPath)) {
    const digest = await hashFile(targetPath)
    if (digest.sha256 !== entry.log.sha256) {
      throw new TransferError('conflict', 'the target session path already holds different data', { sessionId: entry.id })
    }
    return false
  }
  if (await pathExists(sessionDirectory)) {
    const entries = await fs.readdir(sessionDirectory)
    const otherLog = entries.find(name => CANONICAL_LOG.test(name))
    if (otherLog !== undefined) {
      throw new TransferError('conflict', 'the target session directory already holds another log', { sessionId: entry.id })
    }
  }
  const staged = resolveInside(transferDir, entry.log.archivePath)
  if (staged === undefined) {
    throw new TransferError('invalid-manifest', 'the staged session log path escapes the transfer', { sessionId: entry.id })
  }
  await ensureDir(sessionDirectory)
  const temporary = path.join(sessionDirectory, `.session-transfer-${randomUUID()}.tmp`)
  try {
    await fs.copyFile(staged, temporary)
    await fs.chmod(temporary, 0o600).catch(() => {})
    await fs.rename(temporary, targetPath)
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => {})
    if (error?.code === 'EEXIST') {
      throw new TransferError('conflict', 'the target session log appeared during import', { sessionId: entry.id })
    }
    throw error
  }
  return true
}

async function installAttachment(attachment, transferDir, target) {
  const targetPath = resolveInside(target.attachmentsRoot, attachment.relPath)
  if (targetPath === undefined) {
    throw new TransferError('invalid-manifest', 'the attachment target path escapes the store')
  }
  if (await pathExists(targetPath)) {
    if (!(await isRegularFile(targetPath, attachment.size))) {
      throw new TransferError('hash-mismatch', 'the target already holds different attachment bytes')
    }
    const digest = await hashFile(targetPath)
    if (digest.sha256 !== attachment.sha256) {
      throw new TransferError('hash-mismatch', 'the target already holds different attachment bytes')
    }
    return
  }
  const staged = resolveInside(transferDir, attachment.archivePath)
  if (staged === undefined) throw new TransferError('invalid-manifest', 'the staged attachment path escapes the transfer')
  await ensureDir(path.dirname(targetPath))
  const temporary = path.join(path.dirname(targetPath), `.session-transfer-${randomUUID()}.tmp`)
  try {
    await fs.copyFile(staged, temporary)
    await fs.chmod(temporary, 0o600).catch(() => {})
    await fs.rename(temporary, targetPath)
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => {})
    throw error
  }
}

async function rawStoredSession(services, id) {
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

async function processCommitted(ctx, config, tx, transferDir, services) {
  const target = targetServices(services)
  let manifest
  let published = false
  try {
    const loaded = await loadManifest(transferDir, tx)
    manifest = loaded.manifest
    await verifyArchiveFiles(transferDir, manifest)
    const rootWorkspace = await services.workspaceRegistry.resolveByPath(loaded.root.header.cwd)
    if (rootWorkspace === undefined) {
      throw new TransferError('workspace-missing', `the target has no workspace for ${loaded.root.header.cwd}`)
    }

    for (const entry of manifest.sessions) await installSession(entry, transferDir, target, services)
    for (const attachment of manifest.attachments) await installAttachment(attachment, transferDir, target)

    const summaries = []
    const projectionCache = services.sessionProjectionCache ?? services.resolveService?.('sessionProjectionCache')
    const projectionRegistry = services.sessionProjections ?? services.resolveService?.('sessionProjections')
    const summaryKeys = projectionRegistry?.summaryKeys?.()
    for (const entry of manifest.sessions) {
      const validation = await services.sessionQuery.readSession(entry.id)
      if (validation.session.id !== entry.id || validation.session.version !== SUPPORTED_SESSION_FORMAT) {
        throw new TransferError('validation-failed', 'the imported session header failed validation', { sessionId: entry.id })
      }
      const raw = await rawStoredSession(services, entry.id)
      let projection
      try {
        projection = projectionCache?.coldSnapshot?.(
          raw.header,
          raw.inheritedEventCount,
          raw.events,
        )
      } catch (error) {
        // A missing projection must not roll back an otherwise valid import;
        // the first live read can recompute the summary.
        ctx.logger?.warn?.('[session-transfer] could not seed projections for %s: %s', entry.id, error instanceof Error ? error.message : String(error))
      }
      summaries.push(summaryFrom(validation.session, projection, summaryKeys))
    }

    for (const entry of manifest.sessions) {
      if (entry.header.cwd === undefined) {
        if (entry.id === manifest.rootSessionId) {
          throw new TransferError('workspace-missing', 'the imported root session has no working directory')
        }
        continue
      }
      const workspace = await services.workspaceRegistry.resolveByPath(entry.header.cwd)
      if (workspace === undefined) {
        if (entry.id === manifest.rootSessionId) {
          throw new TransferError('workspace-missing', `the target has no workspace for ${entry.header.cwd}`)
        }
        continue
      }
      try {
        await workspace.attachSession(entry.id)
      } catch (error) {
        if (entry.id === manifest.rootSessionId) {
          throw new TransferError('attach-failed', 'the imported session could not be attached to its workspace', {
            sessionId: entry.id,
            reason: error instanceof Error ? error.message : String(error),
          })
        }
        ctx.logger?.warn?.('[session-transfer] could not attach descendant %s to its workspace: %s', entry.id, error instanceof Error ? error.message : String(error))
      }
    }

    await writeAck(config, tx, '.result.json', {
      ...ackMeta(tx),
      status: 'committed',
      sessionCount: manifest.sessions.length,
      attachmentCount: manifest.attachments.length,
    })
    published = true
    for (const summary of summaries) {
      try {
        ctx.emit('api-session/added', summary)
      } catch (error) {
        ctx.logger?.warn?.('[session-transfer] could not publish session %s: %s', summary.sessionId, error instanceof Error ? error.message : String(error))
      }
    }
    ctx.logger?.info?.('[session-transfer] imported %d session(s) from %s', manifest.sessions.length, manifest.rootSessionId)
    await removeTree(transferDir).catch(() => {})
  } catch (error) {
    if (published) {
      ctx.logger?.warn?.('[session-transfer] transfer %s was committed but post-ack work failed: %s', tx, error instanceof Error ? error.message : String(error))
      return
    }
    const failure = await recordError(error)
    if (manifest !== undefined) await rollbackSessions(manifest, services)
    try {
      await writeAck(config, tx, '.result.json', { ...ackMeta(tx), status: 'failed', ...failure })
    } catch (ackError) {
      ctx.logger?.warn?.('[session-transfer] could not write result failure ack: %s', ackError instanceof Error ? ackError.message : String(ackError))
      return
    }
    ctx.logger?.warn?.('[session-transfer] import rejected (%s): %s', failure.code, failure.message)
    await removeTree(transferDir).catch(() => {})
  }
}

/**
 * Start the receiver watcher and heartbeat.
 * @param {object} ctx Host plugin context
 * @param {object} config normalized config
 * @param {object} services injected services
 * @returns {{ start: Function, stop: Function }}
 */
export function createReceiver(ctx, config, services) {
  let stopped = false
  let scanning = false
  let scanTimer
  let heartbeatTimer
  let currentTick
  let heartbeatWriting = false
  let dshVersion = null
  const inFlight = new Set()
  const root = config.transferRoot
  const dirs = {
    root,
    inbox: path.join(root, INBOX_DIR),
    staging: path.join(root, STAGING_DIR),
    processing: path.join(root, PROCESSING_DIR),
    acks: path.join(root, ACK_DIR),
    heartbeat: path.join(root, HEARTBEAT_FILE),
  }

  async function ensureTransferDirs() {
    await ensureDir(dirs.root)
    await ensureDir(dirs.inbox)
    await ensureDir(dirs.staging)
    await ensureDir(dirs.processing)
    await ensureDir(dirs.acks)
  }

  async function writeHeartbeat() {
    if (stopped || heartbeatWriting) return
    heartbeatWriting = true
    try {
      await ensureTransferDirs()
      await writeJsonAtomic(dirs.heartbeat, {
        protocol: PROTOCOL,
        time: Date.now(),
        pid: process.pid,
        hostname: os.hostname(),
        sessionFormat: SUPPORTED_SESSION_FORMAT,
        dshVersion,
        pluginVersion: PLUGIN_VERSION,
      })
    } catch (error) {
      ctx.logger?.warn?.('[session-transfer] heartbeat write failed: %s', error instanceof Error ? error.message : String(error))
    } finally {
      heartbeatWriting = false
    }
  }

  async function processProcessing(tx, transferDir) {
    if (inFlight.has(tx)) return
    inFlight.add(tx)
    try {
      await processCommitted(ctx, config, tx, transferDir, services)
    } finally {
      inFlight.delete(tx)
    }
  }

  async function processInbox(tx, transferDir) {
    if (inFlight.has(tx)) return
    const cancel = path.join(transferDir, CANCEL_MARKER)
    if (await pathExists(cancel)) {
      await removeTree(transferDir).catch(() => {})
      return
    }
    const commit = path.join(transferDir, COMMIT_MARKER)
    const prepared = preparedMarkerPath(transferDir)
    if (await pathExists(commit)) {
      if (!(await pathExists(prepared))) {
        await writeAck(config, tx, '.result.json', {
          ...ackMeta(tx),
          status: 'failed',
          code: 'not-prepared',
          message: 'the source committed a transfer that was never prepared',
        }).catch(() => {})
        await removeTree(transferDir).catch(() => {})
        return
      }
      inFlight.add(tx)
      try {
        if (await pathExists(path.join(dirs.processing, tx))) {
          throw new TransferError('conflict', 'a processing directory for this transfer already exists')
        }
        await fs.rename(transferDir, path.join(dirs.processing, tx))
        await processCommitted(ctx, config, tx, path.join(dirs.processing, tx), services)
      } catch (error) {
        ctx.logger?.warn?.('[session-transfer] could not start committed transfer %s: %s', tx, error instanceof Error ? error.message : String(error))
        await writeAck(config, tx, '.result.json', {
          ...ackMeta(tx),
          status: 'failed',
          code: error instanceof TransferError ? error.code : 'install-failed',
          message: error instanceof Error ? error.message : String(error),
        }).catch(() => {})
        await removeTree(transferDir).catch(() => {})
      } finally {
        inFlight.delete(tx)
      }
      return
    }
    if (await pathExists(prepared)) {
      const preparedStat = await fs.stat(prepared).catch(() => undefined)
      if (preparedStat !== undefined && Date.now() - preparedStat.mtimeMs > STALE_PREPARED_MS) {
        await removeTree(transferDir).catch(() => {})
        return
      }
      if (!(await pathExists(ackPath(config, tx, '.prepared.json')))) {
        // The previous process wrote the marker but stopped before publishing
        // the acknowledgement. The marker means validation already succeeded.
        await writeAck(config, tx, '.prepared.json', {
          ...ackMeta(tx),
          status: 'prepared',
        }).catch(() => {})
      }
      return
    }
    inFlight.add(tx)
    try {
      await prepareTransfer(ctx, config, tx, transferDir, services)
    } finally {
      inFlight.delete(tx)
    }
  }

  async function scanOnce() {
    await ensureTransferDirs()
    let entries
    try {
      entries = await fs.readdir(dirs.processing, { withFileTypes: true })
    } catch {
      entries = []
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      if (!/^[A-Za-z0-9_-]{8,80}$/.test(entry.name)) continue
      await processProcessing(entry.name, path.join(dirs.processing, entry.name))
    }
    try {
      entries = await fs.readdir(dirs.inbox, { withFileTypes: true })
    } catch {
      entries = []
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      if (!/^[A-Za-z0-9_-]{8,80}$/.test(entry.name)) continue
      await processInbox(entry.name, path.join(dirs.inbox, entry.name))
    }
  }

  function schedule() {
    if (stopped) return
    scanTimer = setTimeout(tick, config.watcher.pollMs)
  }

  async function tick() {
    if (stopped) return
    if (scanning) {
      schedule()
      return
    }
    scanning = true
    currentTick = (async () => {
      try {
        await scanOnce()
      } catch (error) {
        ctx.logger?.warn?.('[session-transfer] receiver scan failed: %s', error instanceof Error ? error.message : String(error))
      } finally {
        scanning = false
        currentTick = undefined
        schedule()
      }
    })()
    await currentTick
  }

  async function start() {
    if (!config.watcher.enabled) return
    dshVersion = await readDshVersion()
    await ensureTransferDirs()
    await writeHeartbeat()
    heartbeatTimer = setInterval(() => { void writeHeartbeat() }, HEARTBEAT_INTERVAL_MS)
    void tick()
  }

  async function stop() {
    stopped = true
    if (scanTimer !== undefined) clearTimeout(scanTimer)
    if (heartbeatTimer !== undefined) clearInterval(heartbeatTimer)
    if (currentTick !== undefined) {
      try { await currentTick } catch { /* tick contains its own failures */ }
    }
  }

  return { start, stop }
}
