/** Plugin configuration normalization and sender-role detection. */

import os from 'node:os'
import path from 'node:path'
import {
  DEFAULT_POLL_MS, DEFAULT_TIMEOUT_MS, TRANSFER_DIR,
} from './protocol.js'

function text(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function boundedInt(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isSafeInteger(number) || number < min || number > max) return fallback
  return number
}

/** Normalized hostname part used only for local-vs-peer comparison. */
export function normalizeHostName(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/\.$/, '')
    .replace(/\.(local|lan)$/, '')
    .split('.')[0]
}

/**
 * Whether this machine is the configured target itself. The sender should not
 * offer to move a session to the same machine.
 * @param {object} peer normalized peer
 * @param {string} hostname hostname to compare
 * @returns {boolean} true when the local host matches the peer id or SSH target
 */
export function isPeerHost(peer, hostname = os.hostname()) {
  const local = normalizeHostName(hostname)
  if (local === '') return false
  return [peer.id, peer.sshTarget].map(normalizeHostName).some(candidate => candidate !== '' && candidate === local)
}

function validSshTarget(value) {
  return typeof value === 'string' && value !== '' && !value.startsWith('-') && !/\s/.test(value)
}

/**
 * Resolve the row's loosely typed config into a stable object.
 * @param {unknown} input plugin row config
 * @returns normalized configuration
 */
export function normalizeConfig(input) {
  const raw = input !== null && typeof input === 'object' && !Array.isArray(input) ? input : {}
  const peerInput = raw.peer !== null && typeof raw.peer === 'object' && !Array.isArray(raw.peer) ? raw.peer : {}
  const sshTarget = text(peerInput.sshTarget) ?? ''
  const id = text(peerInput.id) ?? (sshTarget || 'peer')
  const peer = {
    id,
    label: text(peerInput.label) ?? id,
    sshTarget,
    remoteDshHome: text(peerInput.remoteDshHome) ?? '',
  }

  let senderEnabled
  if (raw.sender === false) senderEnabled = false
  else if (raw.sender === true) senderEnabled = validSshTarget(sshTarget)
  else senderEnabled = validSshTarget(sshTarget) && !isPeerHost(peer)

  const watcherInput = raw.watcher !== null && typeof raw.watcher === 'object' && !Array.isArray(raw.watcher) ? raw.watcher : {}
  const dshHome = path.resolve(text(raw.dshHome) ?? process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh'))

  return {
    peer,
    includeSubagents: raw.includeSubagents !== false,
    senderEnabled,
    timeoutMs: boundedInt(raw.timeoutMs, DEFAULT_TIMEOUT_MS, 1000, 60 * 60 * 1000),
    watcher: {
      enabled: watcherInput.enabled !== false,
      pollMs: boundedInt(watcherInput.pollMs, DEFAULT_POLL_MS, 200, 60_000),
    },
    dshHome,
    transferRoot: path.join(dshHome, TRANSFER_DIR),
  }
}
