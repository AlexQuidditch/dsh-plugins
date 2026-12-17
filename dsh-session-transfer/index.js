/** Host half of the one-way SSH session-transfer bundle. */

import { CHANNEL, PACKAGE_NAME } from './lib/protocol.js'
import { normalizeConfig } from './lib/config.js'
import { TransferError } from './lib/errors.js'
import { createSource } from './lib/source.js'
import { createReceiver } from './lib/receiver.js'

export const name = 'session-transfer'

function success(value) {
  return { ok: true, value }
}

function failure(code, message, details = {}) {
  return { ok: false, error: { code, message, details } }
}

export function apply(ctx, input) {
  const config = normalizeConfig(input)
  const source = createSource(ctx, config)

  async function handle(endpoint, payload, signal, peer) {
    if (peer?.principal?.kind !== 'owner') {
      return failure('session-transfer/forbidden', 'session transfer is available only to the owner')
    }
    const request = payload !== null && typeof payload === 'object' && !Array.isArray(payload) ? payload : {}
    try {
      switch (endpoint) {
        case 'info':
          return success(await source.info())
        case 'start':
          return success(await source.start(request.sessionId))
        case 'status':
          return success(await source.status(
            typeof request.transferId === 'string' && request.transferId !== '' ? request.transferId : undefined,
          ))
        default:
          return failure('session-transfer/bad-request', 'unknown transfer endpoint')
      }
    } catch (error) {
      if (error instanceof TransferError) {
        return failure(error.code, error.message, error.details)
      }
      ctx.logger?.warn?.('[session-transfer] RPC %s failed: %s', endpoint, error instanceof Error ? error.message : String(error))
      return failure('session-transfer/internal', error instanceof Error ? error.message : String(error))
    }
  }

  // The receiver is independent of the browser carrier, so it also works in a
  // profile without Connection. The button/RPC side mounts once both services
  // that own the authenticated Web channel are active.
  if (config.watcher.enabled) {
    ctx.inject(
      [
        'sessionPersistence', 'sessionQuery', 'sessions', 'attachments', 'workspaceRegistry',
        'sessionProjectionCache', 'sessionProjections',
      ],
      (scopeCtx) => {
        const services = {
          sessionPersistence: scopeCtx.get('sessionPersistence'),
          sessionQuery: scopeCtx.get('sessionQuery'),
          sessions: scopeCtx.get('sessions'),
          attachments: scopeCtx.get('attachments'),
          workspaceRegistry: scopeCtx.get('workspaceRegistry'),
          sessionProjectionCache: scopeCtx.get('sessionProjectionCache'),
          sessionProjections: scopeCtx.get('sessionProjections'),
          // Some services can activate after the receiver's own fiber; resolve
          // them at import time as well so title/summary projections are seeded.
          resolveService: name => scopeCtx.get(name),
        }
        const receiver = createReceiver(scopeCtx, config, services)
        scopeCtx.effect(() => () => receiver.stop(), 'session-transfer: receiver lifecycle')
        void receiver.start().catch(error => {
          scopeCtx.logger?.warn?.('[session-transfer] receiver failed to start: %s', error instanceof Error ? error.message : String(error))
        })
      },
    )
  }

  ctx.inject(['webServer', 'connection'], (scopeCtx) => {
    const connection = scopeCtx.get('connection') ?? scopeCtx.root?.get?.('connection')
    const rpc = connection?.rpc
    if (rpc === undefined || typeof rpc.handle !== 'function') return
    const dispose = rpc.handle(CHANNEL, handle)
    scopeCtx.effect(() => dispose, 'session-transfer: rpc channel')
  })
}

export { PACKAGE_NAME }
