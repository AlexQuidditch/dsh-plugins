/** Small filesystem and hashing helpers kept dependency-free. */

import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'

/**
 * SHA-256 and exact byte size of one file.
 * @param {string} filePath file to read
 * @returns {Promise<{ sha256: string, size: number }>} digest and size
 */
export async function hashFile(filePath) {
  const hash = createHash('sha256')
  let size = 0
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk)
    size += chunk.byteLength
  }
  return { sha256: hash.digest('hex'), size }
}

/** SHA-256 hex digest of a Buffer or string. */
export function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex')
}

export async function ensureDir(directory, mode = 0o700) {
  await fs.mkdir(directory, { recursive: true, mode })
}

export async function pathExists(filePath) {
  try {
    await fs.access(filePath)
    return true
  } catch {
    return false
  }
}

/**
 * Write bytes through a same-directory temporary file and rename, so a reader
 * never sees a partially written manifest or acknowledgement.
 * @param {string} filePath final path
 * @param {string|Uint8Array} data bytes
 * @param {number} mode file mode
 */
export async function writeFileAtomic(filePath, data, mode = 0o600) {
  const directory = path.dirname(filePath)
  await ensureDir(directory)
  const temporary = path.join(directory, `.${path.basename(filePath)}.${randomUUID()}.tmp`)
  await fs.writeFile(temporary, data, { mode })
  try {
    await fs.rename(temporary, filePath)
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => {})
    throw error
  }
}

export async function writeJsonAtomic(filePath, value, mode = 0o600) {
  await writeFileAtomic(filePath, `${JSON.stringify(value, null, 2)}\n`, mode)
}

export async function readJson(filePath) {
  return JSON.parse(await fs.readFile(filePath, 'utf8'))
}

export async function removeTree(target) {
  await fs.rm(target, { recursive: true, force: true })
}

/**
 * Check that a path is a regular (non-symlink) file with the expected size.
 * @param {string} filePath path to inspect
 * @param {number} [expectedSize] optional exact byte size
 * @returns {Promise<boolean>} whether it is a regular file of that size
 */
export async function isRegularFile(filePath, expectedSize) {
  try {
    const info = await fs.lstat(filePath)
    if (!info.isFile() || info.isSymbolicLink()) return false
    return expectedSize === undefined || info.size === expectedSize
  } catch {
    return false
  }
}
