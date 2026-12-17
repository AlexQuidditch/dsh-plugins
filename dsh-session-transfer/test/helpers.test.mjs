import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { isPeerHost, normalizeConfig, normalizeHostName } from '../lib/config.js'
import { resolveInside, relativeInside, safeRelativePath, isTransferId } from '../lib/path-utils.js'
import { collectAttachmentRefs } from '../lib/attachments.js'
import { shellQuote } from '../lib/ssh.js'
import { findAgentLifecycleDisposer } from '../lib/agent-control.js'
import { createSource } from '../lib/source.js'

test('normalizeHostName strips common local suffixes', () => {
  assert.equal(normalizeHostName('mac-mini.local'), 'mac-mini')
  assert.equal(normalizeHostName('MacBook-Pro.lan.'), 'macbook-pro')
})

test('auto sender role hides itself on the peer host', () => {
  const peer = { id: 'mac-mini', sshTarget: 'mac-mini' }
  assert.equal(isPeerHost(peer, 'mac-mini.local'), true)
  assert.equal(isPeerHost(peer, 'MacBook-Pro.local'), false)
})

test('normalizeConfig resolves peer and local defaults', () => {
  const config = normalizeConfig({ peer: { sshTarget: 'mac-mini' }, dshHome: '/tmp/dsh-test' })
  assert.equal(config.peer.id, 'mac-mini')
  assert.equal(config.peer.label, 'mac-mini')
  assert.equal(config.peer.remoteDshHome, '')
  assert.equal(config.includeSubagents, true)
  assert.equal(config.watcher.enabled, true)
  assert.equal(config.transferRoot, '/tmp/dsh-test/session-transfer')
  assert.equal(config.senderEnabled, !isPeerHost({ id: 'mac-mini', sshTarget: 'mac-mini' }, os.hostname()))
})

test('relative path safety rejects escapes', () => {
  assert.equal(safeRelativePath('a/b/c'), 'a/b/c')
  assert.equal(safeRelativePath('a/./b'), 'a/b')
  for (const bad of ['../a', 'a/../../b', '/etc/passwd', 'a\\b', '..', '.', '', 'a\0b']) {
    assert.equal(safeRelativePath(bad), undefined, bad)
  }
  assert.equal(resolveInside('/tmp/root', 'a/b'), path.resolve('/tmp/root/a/b'))
  assert.equal(resolveInside('/tmp/root', '../outside'), undefined)
  assert.equal(relativeInside('/tmp/root', '/tmp/root/a/b'), 'a/b')
  assert.equal(relativeInside('/tmp/root', '/tmp/other'), undefined)
  assert.equal(isTransferId('session-transfer-123'), true)
  assert.equal(isTransferId('short'), false)
  assert.equal(isTransferId('../bad-transfer-id'), false)
})

test('attachment scanning sees declared message and stream references', () => {
  const image = { attachmentId: 'sha256:' + 'a'.repeat(64), mediaType: 'image/png', bytes: 1, width: 1, height: 1 }
  const file = { attachmentId: 'sha256:' + 'b'.repeat(64), name: 'x.txt', bytes: 2 }
  const events = [
    { type: 'user/message', data: { content: [{ type: 'text', text: 'hi' }, { type: 'image', attachment: image }, { type: 'file', attachment: file }] } },
    { type: 'assistant/message', data: { message: { content: [] }, stream: [{ type: 'chunk', chunk: { type: 'block-end', block: { type: 'image', attachment: image } } }] } },
    { type: 'agent/inbox/spliced', data: { inserted: [{ content: [{ type: 'file', attachment: file }] }] } },
    { type: 'agent/inbox/spliced', data: { inserted: [{ content: [{ type: 'image', attachment: { attachmentId: image.attachmentId } }] }] } },
  ]
  const refs = collectAttachmentRefs(events)
  assert.equal(refs.images.size, 1)
  assert.equal(refs.files.size, 1)
})

test('shellQuote contains spaces and single quotes', () => {
  assert.equal(shellQuote('mac-mini'), "'mac-mini'")
  assert.equal(shellQuote("a'b"), "'a'\\''b'")
})

test('lifecycle disposer can be found through the agents fiber', async () => {
  const label = 'agentLoop.lifecycle(session-1)'
  let disposed = false
  const disposer = () => { disposed = true }
  disposer[Symbol.for('cordis.effect')] = { label, children: [] }
  const fiber = { _disposables: [disposer] }
  const agents = { ctx: { fiber } }
  const ctx = {
    get(name) { return name === 'agents' ? agents : undefined },
    reflect: { _getImpl() { return { ctx: { fiber } } } },
  }
  const found = findAgentLifecycleDisposer(ctx, 'session-1')
  assert.equal(found, disposer)
  await found()
  assert.equal(disposed, true)
})

test('source records background failures instead of staying in the running state', async () => {
  const id = 'session-source-test'
  const stat = {
    header: {
      type: 'session',
      version: 4,
      id,
      createdAt: Date.now(),
      cwd: '/tmp/project',
      isSeeded: false,
      delegationDepth: 0,
    },
    formatStatus: 'current',
    location: { kind: 'jsonl', path: `/tmp/dsh-source-test/sessions/project/${id}/session.v4.jsonl.zstd` },
  }
  const services = {
    sessionPersistence: { stat: async () => stat },
    sessionQuery: { traceSession: async () => { throw new Error('synthetic trace failure') } },
    sessions: { get: () => undefined, list: () => [] },
    attachments: {},
    agents: { get: () => undefined },
    workspaceRegistry: { resolveByPath: async () => undefined },
  }
  const ctx = {
    get(name) { return services[name] },
    logger: { warn() {} },
    emit() {},
  }
  const config = normalizeConfig({
    sender: true,
    peer: { sshTarget: 'mac-mini' },
    dshHome: '/tmp/dsh-source-test',
  })
  const source = createSource(ctx, config)
  const started = await source.start(id)
  assert.equal(typeof started.transferId, 'string')
  let status
  for (let attempt = 0; attempt < 20; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 5))
    status = await source.status(started.transferId)
    if (status.state !== 'running') break
  }
  assert.equal(status.state, 'error')
  assert.equal(status.errorCode, 'session-transfer/internal')
  assert.match(status.errorMessage, /synthetic trace failure/)
})

test('client module loads and applies with mocked host services', async () => {
  const modulePath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../client.js')
  let factory
  globalThis.window = {
    __ModuleLoader__: {
      load(definition) {
        assert.equal(definition.id, 'dsh-session-transfer')
        factory = definition.factory
      },
    },
  }
  await import(pathToFileURL(modulePath).href + '?test=' + Date.now())
  assert.equal(typeof factory, 'function')
  const React = {
    createElement: () => null,
    Fragment: Symbol('Fragment'),
    useCallback: fn => fn,
    useEffect: () => {},
    useRef: () => ({ current: null }),
    useState: initial => [initial, () => {}],
    useSyncExternalStore: () => null,
  }
  const exported = factory(name => {
    assert.equal(name, 'react')
    return React
  })
  assert.equal(typeof exported.apply, 'function')
  assert.deepEqual([...exported.inject].sort(), ['connection', 'locale', 'slots'])
  let infoCalled = 0
  const locales = []
  const ctx = {
    get(name) {
      if (name === 'connection') {
        return {
          rpc: {
            call: () => {
              infoCalled += 1
              return Promise.resolve({ ok: true, value: { enabled: true, peerId: 'mac-mini', peerLabel: 'mac-mini', includeSubagents: true, active: null } })
            },
          },
        }
      }
      if (name === 'locale') {
        return {
          register: (...args) => { locales.push(args); return () => {} },
          subscribe: () => () => {},
          getSnapshot: () => ({}),
          bind: () => (key) => key,
        }
      }
      if (name === 'sessions') return { refresh: () => Promise.resolve() }
      return undefined
    },
    effect: callback => {
      const cleanup = callback()
      return typeof cleanup === 'function' ? cleanup : () => {}
    },
    slots: { inject: () => () => {} },
  }
  exported.apply(ctx)
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(infoCalled, 1)
  assert.equal(locales.length, 1)
  assert.equal(locales[0][0], 'session-transfer')
})
