/** Path safety helpers for manifest-provided relative paths. */

import path from 'node:path'

/**
 * Normalize one manifest relative path, rejecting traversal and non-POSIX
 * separators. The returned spelling uses forward slashes.
 * @param {unknown} value candidate relative path
 * @returns {string|undefined} normalized relative path, or undefined when unsafe
 */
export function safeRelativePath(value) {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0') || value.includes('\\')) {
    return undefined
  }
  if (path.posix.isAbsolute(value)) return undefined
  const normalized = path.posix.normalize(value)
  if (normalized === '' || normalized === '.' || normalized === '..' || normalized.startsWith('../')) {
    return undefined
  }
  return normalized
}

/**
 * Resolve a relative path below a root directory, refusing escape.
 * @param {string} root absolute root
 * @param {unknown} relative relative path
 * @returns {string|undefined} absolute target, or undefined when unsafe
 */
export function resolveInside(root, relative) {
  const safe = safeRelativePath(relative)
  if (safe === undefined) return undefined
  const base = path.resolve(root)
  const target = path.resolve(base, ...safe.split('/'))
  if (target !== base && !target.startsWith(base + path.sep)) return undefined
  return target
}

/**
 * Compute a forward-slash relative path when the target is strictly inside root.
 * @param {string} root absolute root
 * @param {string} absolute absolute candidate
 * @returns {string|undefined} relative path, or undefined when outside
 */
export function relativeInside(root, absolute) {
  const base = path.resolve(root)
  const target = path.resolve(absolute)
  const relative = path.relative(base, target)
  if (relative === '' || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    return undefined
  }
  return relative.split(path.sep).join('/')
}

/** Validate a transfer id used as one directory component. */
export function isTransferId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(value)
}
