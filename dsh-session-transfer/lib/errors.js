/** Typed errors carried from the Host to the browser through the RPC envelope. */

export class TransferError extends Error {
  /**
   * @param {string} code stable machine-readable error code
   * @param {string} message concise host-side diagnostic
   * @param {Record<string, unknown>} [details] JSON-safe extra detail
   */
  constructor(code, message, details) {
    super(message)
    this.name = 'TransferError'
    this.code = code
    this.details = details ?? {}
  }
}
