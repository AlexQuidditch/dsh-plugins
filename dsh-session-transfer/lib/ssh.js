/** SSH transport for the one-way session transfer. */

import { spawn } from 'node:child_process'
import path from 'node:path'
import { MAX_REMOTE_OUTPUT_BYTES, TRANSFER_DIR } from './protocol.js'
import { TransferError } from './errors.js'
import { isTransferId } from './path-utils.js'

/** Quote one value for a remote POSIX shell. */
export function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`
}

function assertSshTarget(peer) {
  if (typeof peer.sshTarget !== 'string' || peer.sshTarget === ''
    || peer.sshTarget.startsWith('-') || /\s/.test(peer.sshTarget)) {
    throw new TransferError('session-transfer/ssh-failed', 'invalid SSH target in session-transfer peer config')
  }
}

function sshArguments(peer, command) {
  return [
    '-o', 'BatchMode=yes',
    '-o', 'ConnectTimeout=10',
    '-o', 'LogLevel=ERROR',
    '-o', 'ServerAliveInterval=15',
    peer.sshTarget,
    command,
  ]
}

/**
 * Run one local command and collect bounded output.
 * @param {string} command executable
 * @param {string[]} args arguments
 * @param {{ timeoutMs?: number, maxOutputBytes?: number }} [options]
 * @returns {Promise<{ stdout: string, stderr: string, code: number|null, timedOut: boolean, error?: Error }>}
 */
export function runProcess(command, args, options = {}) {
  return new Promise(resolve => {
    let child
    try {
      child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      resolve({ stdout: '', stderr: '', code: null, timedOut: false, error })
      return
    }
    const max = options.maxOutputBytes ?? MAX_REMOTE_OUTPUT_BYTES
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      resolve(value)
    }
    const append = (current, chunk) => current.length >= max
      ? current
      : current + chunk.toString('utf8').slice(0, max - current.length)
    child.stdout?.on('data', chunk => { stdout = append(stdout, chunk) })
    child.stderr?.on('data', chunk => { stderr = append(stderr, chunk) })
    const timer = options.timeoutMs === undefined
      ? undefined
      : setTimeout(() => {
        timedOut = true
        child.kill('SIGKILL')
      }, options.timeoutMs)
    child.on('error', error => finish({ stdout, stderr, code: null, timedOut, error }))
    child.on('close', code => finish({ stdout, stderr, code, timedOut }))
  })
}

/** Run one SSH command and return bounded stdout without throwing on exit code. */
export async function runSshRaw(peer, command, options = {}) {
  assertSshTarget(peer)
  const result = await runProcess('ssh', sshArguments(peer, command), options)
  if (result.error !== undefined) {
    throw new TransferError('session-transfer/ssh-failed', `SSH failed: ${result.error.message}`)
  }
  return result
}

/** Run one SSH command; a non-zero exit or timeout rejects. */
export async function runSsh(peer, command, options = {}) {
  const result = await runSshRaw(peer, command, options)
  if (result.timedOut) {
    throw new TransferError('session-transfer/timeout', 'SSH command timed out')
  }
  if (result.code !== 0) {
    const message = result.stderr.trim() || result.stdout.trim() || `SSH exited with ${String(result.code)}`
    throw new TransferError('session-transfer/ssh-failed', message)
  }
  return result.stdout
}

/** Absolute POSIX directory on the peer, or undefined when unusable. */
function absoluteRemotePath(value) {
  if (typeof value !== 'string' || !value.startsWith('/')
    || value.includes('\0') || value.includes('\n') || value.includes('\r')) {
    return undefined
  }
  const trimmed = value.replace(/\/+$/, '')
  return path.posix.normalize(trimmed) || '/'
}

/**
 * Resolve the DSH home on the peer. An explicit absolute config path wins;
 * otherwise ask the peer for its home directory and use `<home>/.dsh`.
 */
export async function resolveRemoteDshHome(peer, timeoutMs = 15000) {
  if (typeof peer.remoteDshHome === 'string' && peer.remoteDshHome !== '') {
    const explicit = absoluteRemotePath(peer.remoteDshHome)
    if (explicit === undefined) {
      throw new TransferError('session-transfer/ssh-failed', 'peer.remoteDshHome must be an absolute POSIX path')
    }
    return explicit
  }
  const home = (await runSsh(peer, 'printf %s "$HOME"', { timeoutMs })).trim()
  const absoluteHome = absoluteRemotePath(home)
  if (absoluteHome === undefined) {
    throw new TransferError('session-transfer/ssh-failed', 'could not resolve the target home directory')
  }
  return path.posix.join(absoluteHome, '.dsh')
}

/** Transfer directories on the peer for one configured DSH home. */
export function remoteTransferPaths(remoteDshHome) {
  const root = path.posix.join(remoteDshHome, TRANSFER_DIR)
  return {
    root,
    inbox: path.posix.join(root, 'inbox'),
    staging: path.posix.join(root, 'staging'),
    processing: path.posix.join(root, 'processing'),
    acks: path.posix.join(root, 'acks'),
    heartbeat: path.posix.join(root, 'heartbeat.json'),
  }
}

/** Read a small JSON file from the peer, keeping `runSsh` failure semantics. */
export async function readRemoteJson(peer, remotePath, timeoutMs = 15000) {
  const raw = await runSsh(peer, `cat ${shellQuote(remotePath)}`, { timeoutMs })
  try {
    return JSON.parse(raw)
  } catch (error) {
    throw new TransferError('session-transfer/ssh-failed', `invalid remote JSON at ${remotePath}`, {
      cause: error instanceof Error ? error.message : String(error),
    })
  }
}

/**
 * Wait for a remote file to appear, then return its contents.
 */
export async function waitRemoteFile(peer, remotePath, timeoutMs) {
  const seconds = Math.max(1, Math.ceil(timeoutMs / 1000))
  const quoted = shellQuote(remotePath)
  const command = `i=0; while [ ! -f ${quoted} ] && [ "$i" -lt ${String(seconds)} ]; do i=$((i + 1)); sleep 1; done; [ -f ${quoted} ] || exit 3; cat ${quoted}`
  const result = await runSshRaw(peer, command, { timeoutMs: timeoutMs + 10_000 })
  if (result.timedOut || result.code === 3) {
    throw new TransferError('session-transfer/timeout', 'the target did not respond in time')
  }
  if (result.code !== 0) {
    const message = result.stderr.trim() || result.stdout.trim() || `SSH exited with ${String(result.code)}`
    throw new TransferError('session-transfer/ssh-failed', message)
  }
  return result.stdout
}

/** Create one empty marker inside a transfer directory on the peer. */
export async function writeRemoteMarker(peer, remotePath, timeoutMs = 15000) {
  await runSsh(peer, `mkdir -p ${shellQuote(path.posix.dirname(remotePath))} && : > ${shellQuote(remotePath)}`, { timeoutMs })
}

function collectChild(child, limit = 64 * 1024) {
  return new Promise(resolve => {
    let stderr = ''
    let settled = false
    const finish = (code, error) => {
      if (settled) return
      settled = true
      resolve({ code, error, stderr })
    }
    child.stderr?.on('data', chunk => {
      if (stderr.length < limit) stderr += chunk.toString('utf8').slice(0, limit - stderr.length)
    })
    // Drain stdout so a verbose remote side cannot block the pipe.
    child.stdout?.on('data', () => {})
    child.on('error', error => finish(null, error))
    child.on('close', code => finish(code))
  })
}

/**
 * Stream a local directory to the peer as a tar archive, then atomically move
 * it from staging into the peer's inbox. The target watcher ignores staging.
 */
export async function uploadDirectory(peer, localDir, remoteRoot, transferId, options = {}) {
  assertSshTarget(peer)
  if (!isTransferId(transferId)) {
    throw new TransferError('session-transfer/internal', 'invalid transfer id')
  }
  const timeoutMs = options.timeoutMs ?? 180000
  const remoteInbox = path.posix.join(remoteRoot, 'inbox')
  const remoteStagingRoot = path.posix.join(remoteRoot, 'staging')
  const remoteFinal = path.posix.join(remoteInbox, transferId)
  const remoteStaging = path.posix.join(remoteStagingRoot, transferId)
  const remoteCommand = [
    'set -e',
    `mkdir -p ${shellQuote(remoteInbox)} ${shellQuote(remoteStagingRoot)}`,
    `rm -rf ${shellQuote(remoteStaging)}`,
    `mkdir -p ${shellQuote(remoteStaging)}`,
    `if [ -e ${shellQuote(remoteFinal)} ]; then echo "transfer destination already exists" >&2; exit 5; fi`,
    `tar -C ${shellQuote(remoteStaging)} -xf -`,
    `mv ${shellQuote(remoteStaging)} ${shellQuote(remoteFinal)}`,
  ].join('\n')

  let tar
  let ssh
  try {
    tar = spawn('tar', ['-C', localDir, '-cf', '-', '.'], { stdio: ['ignore', 'pipe', 'pipe'] })
    ssh = spawn('ssh', sshArguments(peer, remoteCommand), { stdio: ['pipe', 'pipe', 'pipe'] })
  } catch (error) {
    throw new TransferError('session-transfer/ssh-failed', `could not start upload: ${error.message}`)
  }

  const tarDone = collectChild(tar)
  const sshDone = collectChild(ssh)
  tar.stdout.on('error', () => {})
  ssh.stdin.on('error', () => {})
  tar.stdout.pipe(ssh.stdin)

  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    tar.kill('SIGKILL')
    ssh.kill('SIGKILL')
  }, timeoutMs)
  let results
  try {
    results = await Promise.all([tarDone, sshDone])
  } finally {
    clearTimeout(timer)
  }
  const [tarResult, sshResult] = results
  if (timedOut) {
    throw new TransferError('session-transfer/timeout', 'the upload took too long')
  }
  if (tarResult.error !== undefined || tarResult.code !== 0) {
    throw new TransferError('session-transfer/upload-failed', tarResult.stderr.trim()
      || tarResult.error?.message || `tar exited with ${String(tarResult.code)}`)
  }
  if (sshResult.error !== undefined || sshResult.code !== 0) {
    throw new TransferError('session-transfer/upload-failed', sshResult.stderr.trim()
      || sshResult.error?.message || `SSH exited with ${String(sshResult.code)}`)
  }
}
