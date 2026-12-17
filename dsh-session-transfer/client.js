window.__ModuleLoader__.load({
  id: 'dsh-session-transfer',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState, useSyncExternalStore } = React

    const CHANNEL = '/dsh-session-transfer'
    const NS = 'session-transfer'
    const POLL_MS = 600

    const EN = {
      'button.transfer': 'Transfer to {target}',
      'button.tooltip': 'Move this session to {target} and remove it from this device',
      'button.starting': 'Starting…',
      'dialog.title': 'Transfer session',
      'dialog.target': 'Target: {target}',
      'target.fallback': 'target',
      'phase.checking': 'Checking the target…',
      'phase.preparing': 'Preparing session data…',
      'phase.uploading': 'Sending to {target}…',
      'phase.waitingPrepared': 'Waiting for {target} to accept the session…',
      'phase.committing': 'Importing on {target}…',
      'phase.cleaning': 'Removing the session from this device…',
      'phase.working': 'Working…',
      'phase.done': 'Done',
      'phase.error': 'Transfer failed',
      'dialog.keepOpen': 'Keep this page open until the transfer completes.',
      'dialog.done': 'The session is now on {target} and has been removed from this device.',
      'dialog.close': 'Close',
      'error.generic': 'The transfer could not be completed.',
      'error.notFound': 'The session was not found or has no saved log yet.',
      'error.noLog': 'A session in the transfer has no saved log yet.',
      'error.running': 'The session is busy. Wait for the current turn to finish.',
      'error.pendingInput': 'The session has queued input. Clear it before transferring.',
      'error.subagent': 'A subagent session cannot be transferred on its own.',
      'error.busy': 'Another session transfer is already running.',
      'error.disabled': 'This DSH host is not configured as a sender.',
      'error.badRequest': 'The transfer request is invalid.',
      'error.format': 'A session needs to update its storage format before it can be transferred.',
      'error.targetUnavailable': 'The target DSH is unavailable or its transfer plugin is not running.',
      'error.targetVersion': 'The target uses an incompatible DSH or Session format.',
      'error.conflict': 'The target already has a session with the same id.',
      'error.workspaceMissing': 'The target has no workspace for this session directory.',
      'error.sessionChanged': 'The session changed during the transfer, so it was not removed here. Try again.',
      'error.timeout': 'The target did not respond in time.',
      'error.cleanupFailed': 'The target confirmed the transfer, but removing the session from this device failed.',
      'error.transferredNotDeleted': 'The session is on {target}, but removing it from this device failed.',
      'error.attachmentMissing': 'An attachment in the session is missing or unreadable.',
      'error.targetRejected': 'The target rejected the transfer.',
      'error.targetFailed': 'The target could not finish the transfer.',
      'error.uploadFailed': 'The upload to the target failed.',
      'error.sshFailed': 'The SSH connection to the target failed.',
      'error.forbidden': 'Only the owner can transfer sessions.',
      'error.noCwd': 'The session has no recorded working directory.',
      'error.internal': 'Internal transfer error.',
    }

    const RU = {
      'button.transfer': 'Передать на {target}',
      'button.tooltip': 'Перенести сессию на {target} и удалить её с этого устройства',
      'button.starting': 'Запуск…',
      'dialog.title': 'Перенос сессии',
      'dialog.target': 'Целевая машина: {target}',
      'target.fallback': 'приёмник',
      'phase.checking': 'Проверка целевой машины…',
      'phase.preparing': 'Подготовка данных сессии…',
      'phase.uploading': 'Отправка на {target}…',
      'phase.waitingPrepared': 'Ожидание подтверждения от {target}…',
      'phase.committing': 'Импорт на {target}…',
      'phase.cleaning': 'Удаление сессии с этого устройства…',
      'phase.working': 'Выполняется…',
      'phase.done': 'Готово',
      'phase.error': 'Не удалось перенести сессию',
      'dialog.keepOpen': 'Не закрывайте страницу, пока идёт перенос.',
      'dialog.done': 'Сессия перенесена на {target} и удалена с этого устройства.',
      'dialog.close': 'Закрыть',
      'error.generic': 'Не удалось выполнить перенос.',
      'error.notFound': 'Сессия не найдена или у неё ещё нет сохранённого лога.',
      'error.noLog': 'У одной из переносимых сессий ещё нет сохранённого лога.',
      'error.running': 'В сессии идёт работа. Дождитесь завершения хода.',
      'error.pendingInput': 'В сессии есть сообщения в очереди. Очистите очередь перед переносом.',
      'error.subagent': 'Сессию субагента нельзя перенести отдельно.',
      'error.busy': 'Уже идёт другой перенос.',
      'error.disabled': 'Этот хост DSH не настроен как отправитель.',
      'error.badRequest': 'Некорректный запрос переноса.',
      'error.format': 'Сессиям нужно обновить формат хранения перед переносом.',
      'error.targetUnavailable': 'Целевой DSH недоступен или плагин переноса на нём не запущен.',
      'error.targetVersion': 'На приёмнике несовместимая версия DSH или формата сессий.',
      'error.conflict': 'На приёмнике уже есть сессия с таким id.',
      'error.workspaceMissing': 'На приёмнике нет рабочего пространства для каталога этой сессии.',
      'error.sessionChanged': 'Сессия изменилась во время переноса, поэтому здесь она не удалена. Повторите попытку.',
      'error.timeout': 'Целевая машина не ответила вовремя.',
      'error.cleanupFailed': 'Приёмник подтвердил перенос, но удалить сессию с этого устройства не удалось.',
      'error.transferredNotDeleted': 'Сессия уже на {target}, но удалить её с этого устройства не удалось.',
      'error.attachmentMissing': 'Вложение сессии отсутствует или недоступно.',
      'error.targetRejected': 'Приёмник отклонил перенос.',
      'error.targetFailed': 'Приёмнику не удалось завершить импорт.',
      'error.uploadFailed': 'Не удалось отправить данные на приёмник.',
      'error.sshFailed': 'Не удалось подключиться к приёмнику по SSH.',
      'error.forbidden': 'Переносить сессии может только владелец.',
      'error.noCwd': 'У сессии не записан рабочий каталог.',
      'error.internal': 'Внутренняя ошибка переноса.',
    }

    const PHASE_KEYS = {
      checking: 'phase.checking',
      preparing: 'phase.preparing',
      uploading: 'phase.uploading',
      'waiting-prepared': 'phase.waitingPrepared',
      committing: 'phase.committing',
      cleaning: 'phase.cleaning',
      done: 'phase.done',
      error: 'phase.error',
    }

    const ERROR_KEYS = {
      'session-transfer/not-found': 'error.notFound',
      'session-transfer/no-log': 'error.noLog',
      'session-transfer/running': 'error.running',
      'session-transfer/pending-input': 'error.pendingInput',
      'session-transfer/subagent': 'error.subagent',
      'session-transfer/busy': 'error.busy',
      'session-transfer/disabled': 'error.disabled',
      'session-transfer/bad-request': 'error.badRequest',
      'session-transfer/format-not-current': 'error.format',
      'session-transfer/target-unavailable': 'error.targetUnavailable',
      'session-transfer/target-version': 'error.targetVersion',
      'session-transfer/conflict': 'error.conflict',
      'session-transfer/workspace-missing': 'error.workspaceMissing',
      'session-transfer/session-changed': 'error.sessionChanged',
      'session-transfer/timeout': 'error.timeout',
      'session-transfer/cleanup-failed': 'error.cleanupFailed',
      'session-transfer/transferred-not-deleted': 'error.transferredNotDeleted',
      'session-transfer/attachment-missing': 'error.attachmentMissing',
      'session-transfer/target-rejected': 'error.targetRejected',
      'session-transfer/target-failed': 'error.targetFailed',
      'session-transfer/upload-failed': 'error.uploadFailed',
      'session-transfer/ssh-failed': 'error.sshFailed',
      'session-transfer/forbidden': 'error.forbidden',
      'session-transfer/no-cwd': 'error.noCwd',
      'session-transfer/internal': 'error.internal',
    }

    const REASON_CODES = new Set([
      'session-transfer/target-rejected',
      'session-transfer/target-failed',
      'session-transfer/target-unavailable',
      'session-transfer/transferred-not-deleted',
      'session-transfer/cleanup-failed',
      'session-transfer/internal',
    ])

    const CSS = `
.dst-btn{display:inline-flex;align-items:center;gap:6px;max-width:210px;border-radius:999px;padding:5px 11px;font-size:12px;line-height:1.5;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-1);cursor:pointer;transition:box-shadow .2s ease,color .2s ease,border-color .2s ease}
.dst-btn:hover:not(:disabled){color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l2);box-shadow:0 1px 6px color-mix(in srgb,var(--dsw-alias-bg-base) 55%,transparent)}
.dst-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.dst-btn:disabled{opacity:.65;cursor:default}
.dst-btn svg{flex:0 0 auto}
.dst-overlay{position:fixed;inset:0;z-index:10000;display:flex;align-items:center;justify-content:center;padding:24px;background:color-mix(in srgb,var(--dsw-alias-bg-base) 45%,transparent)}
.dst-card{width:min(440px,100%);box-sizing:border-box;border-radius:14px;padding:20px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-primary);box-shadow:0 18px 52px color-mix(in srgb,var(--dsw-alias-bg-base) 78%,transparent);outline:none}
.dst-title{margin:0 0 6px;font-size:15px;font-weight:600;line-height:1.35}
.dst-target{margin:0 0 14px;font-size:12px;line-height:1.4;color:var(--dsw-alias-label-secondary)}
.dst-phase{display:flex;align-items:center;gap:9px;font-size:13px;line-height:1.45}
.dst-note{margin:12px 0 0;font-size:12px;line-height:1.45;color:var(--dsw-alias-label-secondary)}
.dst-spinner{width:14px;height:14px;flex:0 0 auto;border-radius:50%;border:2px solid var(--dsw-alias-border-l2);border-top-color:var(--dsw-alias-brand-primary);animation:dst-spin .9s linear infinite}
.dst-done{font-size:13px;line-height:1.5}
.dst-error{font-size:13px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--dsw-alias-state-error-primary)}
.dst-actions{display:flex;justify-content:flex-end;margin-top:18px}
.dst-primary{font-size:13px;line-height:1.4;padding:7px 14px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);cursor:pointer}
.dst-primary:hover{background:var(--dsw-alias-bg-layer-2)}
.dst-primary:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
@keyframes dst-spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.dst-spinner{animation:none}}
`

    function fallbackDictionary() {
      const language = typeof navigator !== 'undefined' ? String(navigator.language ?? '').toLowerCase() : ''
      return language.startsWith('ru') ? RU : EN
    }

    function fallbackTranslate(key, params) {
      const template = fallbackDictionary()[key] ?? EN[key] ?? key
      if (!params) return template
      return template.replace(/\{(\w+)\}/g, (match, name) => name in params ? String(params[name]) : match)
    }

    function useT(localeService) {
      const subscribe = useCallback(listener => {
        if (!localeService || typeof localeService.subscribe !== 'function') return () => {}
        return localeService.subscribe(listener)
      }, [localeService])
      const getSnapshot = useCallback(() => {
        return localeService && typeof localeService.getSnapshot === 'function'
          ? localeService.getSnapshot()
          : null
      }, [localeService])
      useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
      return useCallback((key, params) => {
        if (localeService && typeof localeService.bind === 'function') {
          try {
            return localeService.bind(NS)(key, params)
          } catch {
            // fall back to the bundled dictionaries
          }
        }
        return fallbackTranslate(key, params)
      }, [localeService])
    }

    function createRpcCall(connection) {
      return function rpcCall(endpoint, payload) {
        if (!connection || !connection.rpc || typeof connection.rpc.call !== 'function') {
          return Promise.resolve({ ok: false, error: { code: 'transport', message: 'connection service unavailable', details: {} } })
        }
        let request
        try {
          request = connection.rpc.call(CHANNEL, endpoint, payload === undefined ? {} : payload)
        } catch (error) {
          return Promise.resolve({
            ok: false,
            error: { code: 'transport', message: error instanceof Error ? error.message : String(error), details: {} },
          })
        }
        return Promise.resolve(request).then(result => {
          if (result && result.ok === true) return { ok: true, value: result.value }
          const failure = result && result.error && typeof result.error === 'object' ? result.error : {}
          return {
            ok: false,
            error: {
              code: typeof failure.code === 'string' ? failure.code : 'transport',
              message: typeof failure.message === 'string' ? failure.message : 'empty response',
              details: failure.details && typeof failure.details === 'object' ? failure.details : {},
            },
          }
        }, error => ({
          ok: false,
          error: {
            code: 'transport',
            message: error instanceof Error ? error.message : String(error),
            details: {},
          },
        }))
      }
    }

    function createStore(initial) {
      let state = initial
      const listeners = new Set()
      const getSnapshot = () => state
      const subscribe = listener => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      }
      const set = next => {
        if (next === state) return
        state = next
        for (const listener of [...listeners]) listener()
      }
      const update = updater => {
        const next = updater(state)
        if (next !== state) set(next)
      }
      return { getSnapshot, subscribe, set, update }
    }

    function localizedError(t, transfer, target) {
      const code = transfer?.errorCode
      const key = code !== undefined && code !== null ? ERROR_KEYS[code] : undefined
      const base = key !== undefined ? t(key, { target }) : t('error.generic')
      const reason = typeof transfer?.errorMessage === 'string' ? transfer.errorMessage.trim() : ''
      if (reason !== '' && (REASON_CODES.has(code) || key === undefined)) {
        return `${base}\n${reason}`
      }
      return base
    }

    function phaseText(t, phase, target) {
      const key = PHASE_KEYS[phase] ?? 'phase.working'
      return t(key, { target })
    }

    function TransferIcon() {
      return h('svg', {
        viewBox: '0 0 16 16',
        width: 14,
        height: 14,
        fill: 'none',
        'aria-hidden': true,
      },
        h('path', {
          d: 'M2.2 4.8h6.4M2.2 8h4.4M2.2 11.2h6.4',
          stroke: 'currentColor',
          strokeWidth: 1.4,
          strokeLinecap: 'round',
        }),
        h('path', {
          d: 'M10.1 8h3.4m-1.4-1.3L13.6 8l-1.5 1.3',
          stroke: 'currentColor',
          strokeWidth: 1.4,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
      )
    }

    function TransferButton(props) {
      const t = useT(props.i18n)
      const state = useSyncExternalStore(props.store.subscribe, props.store.getSnapshot)
      const [busy, setBusy] = useState(false)
      const hidden = props.useSessions(snapshot => {
        const row = snapshot?.byId?.[props.sessionId]
        return row === undefined || row.origin === 'subagent' || row.blank === true || row.running === true
      })
      const infoLoaded = state.info !== null

      useEffect(() => {
        if (infoLoaded) return undefined
        let cancelled = false
        let timer
        const attempt = () => {
          if (cancelled) return
          Promise.resolve(props.loadInfo()).finally(() => {
            if (cancelled) return
            timer = setTimeout(attempt, 4000)
          })
        }
        attempt()
        return () => {
          cancelled = true
          if (timer !== undefined) clearTimeout(timer)
        }
      }, [infoLoaded, props.loadInfo])

      const onClick = useCallback(async event => {
        event?.stopPropagation?.()
        if (busy) return
        setBusy(true)
        const result = await props.rpcCall('start', { sessionId: props.sessionId })
        setBusy(false)
        if (result?.ok === true && typeof result.value?.transferId === 'string') {
          props.store.update(previous => ({
            ...previous,
            transfer: {
              transferId: result.value.transferId,
              sessionId: props.sessionId,
              state: 'running',
              phase: 'checking',
              targetLabel: previous.info?.peerLabel ?? '',
            },
          }))
        } else {
          const failure = result?.error ?? {}
          props.store.update(previous => ({
            ...previous,
            transfer: {
              sessionId: props.sessionId,
              state: 'error',
              phase: 'error',
              errorCode: failure.code ?? 'session-transfer/internal',
              errorMessage: failure.message ?? '',
              errorDetails: failure.details ?? {},
              targetLabel: previous.info?.peerLabel ?? '',
            },
          }))
        }
      }, [busy, props])

      if (!state.info?.enabled) return null
      if (hidden) return null
      if (state.transfer?.state === 'running') return null
      const target = state.info.peerLabel || t('target.fallback')
      return h(React.Fragment, null,
        h('style', { key: 'dst-style' }, CSS),
        h('button', {
          key: 'dst-button',
          type: 'button',
          className: 'dst-btn',
          disabled: busy,
          title: t('button.tooltip', { target }),
          'aria-label': t('button.transfer', { target }),
          'data-session-transfer': 'button',
          onClick,
        },
          h(TransferIcon, { key: 'icon' }),
          h('span', { key: 'label' }, busy ? t('button.starting') : t('button.transfer', { target })),
        ),
      )
    }

    function TransferOverlay(props) {
      const t = useT(props.i18n)
      const state = useSyncExternalStore(props.store.subscribe, props.store.getSnapshot)
      const transfer = state.transfer
      const running = transfer?.state === 'running'
      const transferId = transfer?.transferId
      const dialogRef = useRef(null)
      const closeRef = useRef(null)
      const stateKey = transfer === null || transfer === undefined
        ? 'none'
        : `${transfer.state}:${transfer.transferId ?? 'no-id'}`

      const close = useCallback(() => {
        const current = props.store.getSnapshot().transfer
        if (current !== null && current !== undefined && current.state === 'running') return
        props.store.update(previous => ({ ...previous, transfer: null }))
        try {
          props.onClose?.()
        } catch {
          // Session-list refresh is best effort.
        }
      }, [props])

      useEffect(() => {
        if (!transfer) return undefined
        if (transfer.state === 'running' && transferId) {
          let cancelled = false
          let inFlight = false
          const poll = async () => {
            if (cancelled || inFlight) return
            inFlight = true
            const result = await props.rpcCall('status', { transferId })
            inFlight = false
            if (cancelled) return
            if (result?.ok === true && result.value !== null && result.value !== undefined) {
              props.store.update(previous => {
                if (!previous.transfer || previous.transfer.transferId !== transferId) return previous
                return { ...previous, transfer: { ...previous.transfer, ...result.value } }
              })
            } else {
              const failure = result?.error ?? {}
              props.store.update(previous => {
                if (!previous.transfer || previous.transfer.transferId !== transferId) return previous
                return {
                  ...previous,
                  transfer: {
                    ...previous.transfer,
                    state: 'error',
                    phase: 'error',
                    errorCode: failure.code ?? 'session-transfer/internal',
                    errorMessage: failure.message ?? '',
                    errorDetails: failure.details ?? {},
                  },
                }
              })
            }
          }
          const timer = setInterval(() => { void poll() }, POLL_MS)
          void poll()
          return () => {
            cancelled = true
            clearInterval(timer)
          }
        }
        return undefined
      }, [transfer?.state, transferId, props.rpcCall, props.store])

      useEffect(() => {
        if (!transfer) return undefined
        if (transfer.state === 'running') {
          dialogRef.current?.focus?.()
        } else {
          closeRef.current?.focus?.()
        }
        return undefined
      }, [stateKey])

      useEffect(() => {
        if (!transfer || transfer.state === 'running') return undefined
        const onKeyDown = event => {
          if (event.key === 'Escape') {
            event.preventDefault()
            close()
          }
        }
        window.addEventListener('keydown', onKeyDown)
        return () => window.removeEventListener('keydown', onKeyDown)
      }, [transfer?.state, close])

      if (!transfer) return null
      const target = transfer.targetLabel || state.info?.peerLabel || t('target.fallback')
      const phase = phaseText(t, transfer.phase, target)
      return h(React.Fragment, null,
        h('style', { key: 'dst-style' }, CSS),
        h('div', {
          key: 'overlay',
          className: 'dst-overlay',
          role: running ? 'dialog' : 'alertdialog',
          'aria-modal': 'true',
          'aria-labelledby': 'dst-title',
          'data-session-transfer': 'overlay',
        },
          h('div', {
            className: 'dst-card',
            ref: dialogRef,
            tabIndex: -1,
          },
            h('div', { className: 'dst-title', id: 'dst-title' }, running ? t('dialog.title') : transfer.state === 'done' ? t('phase.done') : t('phase.error')),
            h('div', { className: 'dst-target' }, t('dialog.target', { target })),
            running
              ? h(React.Fragment, null,
                h('div', { className: 'dst-phase', 'aria-live': 'polite' },
                  h('span', { className: 'dst-spinner', 'aria-hidden': true }),
                  h('span', null, phase),
                ),
                h('div', { className: 'dst-note' }, t('dialog.keepOpen')),
              )
              : transfer.state === 'done'
                ? h('div', { className: 'dst-done' }, t('dialog.done', { target }))
                : h('div', { className: 'dst-error', 'aria-live': 'assertive' }, localizedError(t, transfer, target)),
            running
              ? null
              : h('div', { className: 'dst-actions' },
                h('button', {
                  type: 'button',
                  className: 'dst-primary',
                  ref: closeRef,
                  onClick: close,
                }, t('dialog.close')),
              ),
          ),
        ),
      )
    }

    function apply(ctx) {
      const connection = typeof ctx.get === 'function' ? ctx.get('connection') : undefined
      const rpcCall = createRpcCall(connection)
      const store = createStore({ info: null, infoError: '', transfer: null })
      let infoPromise = null

      function loadInfo() {
        const current = store.getSnapshot()
        if (current.info !== null) return Promise.resolve(current.info)
        if (infoPromise !== null) return infoPromise
        infoPromise = rpcCall('info', {}).then(result => {
          if (result?.ok === true && result.value !== null && typeof result.value === 'object') {
            store.update(previous => {
              const active = result.value.active?.state === 'running' ? result.value.active : null
              return {
                ...previous,
                info: result.value,
                infoError: '',
                transfer: active !== null ? active : previous.transfer,
              }
            })
            return result.value
          }
          const message = result?.error?.message ?? 'transfer host unavailable'
          store.update(previous => ({ ...previous, infoError: message }))
          return null
        }, error => {
          store.update(previous => ({
            ...previous,
            infoError: error instanceof Error ? error.message : String(error),
          }))
          return null
        }).finally(() => { infoPromise = null })
        return infoPromise
      }

      const localeService = typeof ctx.get === 'function' ? ctx.get('locale') : undefined
      if (localeService !== undefined && typeof localeService.register === 'function') {
        ctx.effect(() => localeService.register(NS, { en: EN, ru: RU }), 'session-transfer: dictionaries')
      }

      const sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : undefined
      const onClose = () => {
        if (sessions !== undefined && typeof sessions.refresh === 'function') {
          void Promise.resolve(sessions.refresh()).catch(() => {})
        }
      }

      const injected = () => ({
        rpcCall,
        store,
        loadInfo,
        onClose,
        i18n: localeService,
      })

      ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
        name: 'conversation.session.header.utilities',
        id: 'session-transfer-button',
        order: 20,
        inject: injected,
      }, TransferButton))

      ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay',
        id: 'session-transfer-overlay',
        inject: injected,
      }, TransferOverlay))

      void loadInfo()
    }

    return {
      inject: ['connection', 'slots', 'locale'],
      apply,
    }
  },
})
