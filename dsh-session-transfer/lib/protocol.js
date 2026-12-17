/** Shared names for the transfer wire protocol and on-disk layout. */

export const PROTOCOL = 'dsh-session-transfer/v1'
export const CHANNEL = '/dsh-session-transfer'
export const PACKAGE_NAME = 'dsh-session-transfer'
export const PLUGIN_VERSION = '0.1.0'

/** Session log generation this release knows how to move byte-for-byte. */
export const SUPPORTED_SESSION_FORMAT = 4

export const TRANSFER_DIR = 'session-transfer'
export const INBOX_DIR = 'inbox'
export const STAGING_DIR = 'staging'
export const PROCESSING_DIR = 'processing'
export const OUT_DIR = 'out'
export const TRASH_DIR = 'trash'
export const ACK_DIR = 'acks'
export const HEARTBEAT_FILE = 'heartbeat.json'
export const MANIFEST_FILE = 'manifest.json'
export const PREPARED_MARKER = 'prepared'
export const COMMIT_MARKER = 'commit'
export const CANCEL_MARKER = 'cancel'
export const LOG_DIR = 'sessions'
export const ATTACHMENT_DIR = 'attachments'

export const DEFAULT_POLL_MS = 1000
export const DEFAULT_TIMEOUT_MS = 180000
export const HEARTBEAT_INTERVAL_MS = 3000
export const HEARTBEAT_FRESH_MS = 30000
export const MAX_MANIFEST_BYTES = 8 * 1024 * 1024
export const MAX_REMOTE_OUTPUT_BYTES = 1024 * 1024
