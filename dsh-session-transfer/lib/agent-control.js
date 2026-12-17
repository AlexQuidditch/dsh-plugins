/**
 * Source-side teardown for a live session.
 *
 * DSH has no public per-session delete/unload API. The agent factory owns the
 * lifecycle effect on the agents-service fiber, and its cleanup is what closes
 * the persistence writer and removes both registries. We locate that exact
 * labelled effect through the Fiber's diagnostic disposer list and invoke it.
 * If a future DSH changes that internal shape, the fallback detaches the
 * registries and stops the agent; the caller then reports a partial cleanup.
 */

import { TransferError } from './errors.js'

const EFFECT_META = Symbol.for('cordis.effect')

function addFiber(set, fiber) {
  if (fiber !== null && typeof fiber === 'object') set.add(fiber)
}

function candidateFibers(ctx) {
  const fibers = new Set()
  const agents = typeof ctx.get === 'function' ? ctx.get('agents') : undefined
  addFiber(fibers, agents?.ctx?.fiber)
  addFiber(fibers, agents?.fiber)
  if (typeof ctx.reflect?._getImpl === 'function') {
    const impl = ctx.reflect._getImpl('agents')
    addFiber(fibers, impl?.ctx?.fiber)
    addFiber(fibers, impl?.value?.ctx?.fiber)
    const loop = ctx.reflect._getImpl('agentLoop')
    addFiber(fibers, loop?.ctx?.fiber)
    addFiber(fibers, loop?.value?.ctx?.fiber)
  }
  return [...fibers]
}

/**
 * Find the exact agent lifecycle effect disposer for one session.
 * @param {object} ctx Host context
 * @param {string} sessionId session to locate
 * @returns {Function|undefined} disposer, when the internal shape is present
 */
export function findAgentLifecycleDisposer(ctx, sessionId) {
  const label = `agentLoop.lifecycle(${sessionId})`
  for (const fiber of candidateFibers(ctx)) {
    const disposables = fiber?._disposables
    if (disposables === undefined || disposables === null || typeof disposables[Symbol.iterator] !== 'function') continue
    for (const dispose of disposables) {
      const meta = typeof dispose === 'function' ? dispose[EFFECT_META] : undefined
      if (meta?.label === label && typeof dispose === 'function') return dispose
    }
  }
  return undefined
}

/**
 * Detach one session from the in-memory SessionStore by its private entry.
 * @param {object} ctx Host context
 * @param {string} sessionId session to detach
 * @returns {boolean} whether an entry was found and detached
 */
export function detachLiveSession(ctx, sessionId) {
  const sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : undefined
  const store = sessions?.store
  if (store === undefined || store === null || typeof store.get !== 'function') return false
  const entry = store.get(sessionId)
  if (entry === undefined || entry === null || typeof entry.detach !== 'function') return false
  try {
    entry.detach()
    return true
  } catch {
    return false
  }
}

/**
 * Stop and unload one live agent and detach its session from the store.
 * @param {object} ctx Host context
 * @param {string} sessionId session to unload
 * @returns {Promise<{agentPresent: boolean, sessionPresent: boolean}>} residual registry state
 */
export async function disposeLiveAgent(ctx, sessionId) {
  const agents = typeof ctx.get === 'function' ? ctx.get('agents') : undefined
  const sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : undefined
  const agent = agents?.get?.(sessionId)
  let effectError
  if (agent !== undefined) {
    const lifecycle = findAgentLifecycleDisposer(ctx, sessionId)
    if (lifecycle !== undefined) {
      try {
        await lifecycle()
      } catch (error) {
        effectError = error
      }
    }
    if (agents?.get?.(sessionId) !== undefined) {
      try { agent.cancel?.({ kind: 'disposed' }, { keepInbox: false }) } catch { /* best effort */ }
      try { await agent.whenIdle?.() } catch { /* best effort */ }
      if (agents?.store !== undefined && typeof agents.store.delete === 'function') {
        try { agents.store.delete(sessionId) } catch { /* best effort */ }
      }
    }
  }
  if (sessions?.get?.(sessionId) !== undefined) detachLiveSession(ctx, sessionId)
  const agentPresent = agents?.get?.(sessionId) !== undefined
  const sessionPresent = sessions?.get?.(sessionId) !== undefined
  if (agentPresent || sessionPresent) {
    throw new TransferError('session-transfer/cleanup-failed', 'could not unload the live session from the source host', {
      sessionId,
      agentPresent,
      sessionPresent,
      ...(effectError instanceof Error ? { reason: effectError.message } : {}),
    })
  }
  return { agentPresent, sessionPresent }
}
