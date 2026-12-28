/**
 * dsh-managed-sessions, host half.
 *
 * Four model-facing tools over the host `sessionController` — the same service
 * the Web GUI calls for its "New session" button:
 *
 *   session_spawn   create an ordinary Session (optionally attached to a
 *                   Workspace) and admit its first prompt
 *   session_send    admit a follow-up prompt (queue | steer); resumes cold
 *   session_status  list sessions, or report one session's live / turn / tail
 *   session_cancel  cancel the active turn without dropping the inbox
 *
 * A spawned Session is an ordinary root Session: no `parentSession`, no
 * `origin: 'subagent'`, no runtime owner. So it appears in the workspace
 * sidebar, survives this session's turns and teardown, resumes from disk, and
 * the session API keeps accepting operations on it. That is the deliberate
 * difference from a subagent child, which is drained with its parent and
 * rejected by `sessionController`.
 *
 * Mechanics (see @deepseek-ai/dsh-api-session-controller):
 *   create({ workspaceId | cwd, agentPreset? }) -> { sessionId }
 *     `agents.ensureSession` creates the Session; with a workspaceId it also
 *     runs `workspace.attachSession`, which is what puts the row in the GUI
 *     workspace group. The preset is the caller's own unless the tool argument
 *     overrides it, so a child works under the same policy as its parent.
 *   prompt({ requestId, sessionId, mode, content }, signal) -> { accepted }
 *     resumes a cold Session and admits the message, so the root agent runs
 *     its own turn. `requestId` is idempotent: the same id never delivers
 *     twice, so every delivery mints a fresh one.
 *
 * A per-Session model choice rides the Session's own durable `model/selection`
 * event — the same event `selectModel` appends, minus that entry point's
 * settings write. The controller's installed selection reads it back as
 * `pending`, and `installModelSelection` applies it through the `agent/request`
 * waterfall, which is also why creation-time `agentOptions` cannot pin a
 * child's model on its own.
 *
 * The row also ships the delegation policy as a skill: `skills/managed-sessions/
 * SKILL.md` is registered into the runtime skill layer, so the routing rules
 * travel with the tools they describe instead of living in a deployment note.
 * A project skill of the same name (`.dsh/skills/managed-sessions/`) outranks
 * this runtime entry, which is the intended override seam.
 *
 * The row publishes no service; it consumes host services only. `tools` is a
 * hard dependency (registration), everything else is read lazily with
 * `ctx.get()` and degrades into a readable tool error.
 */
import { readFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'dsh-managed-sessions'

/** Row-level defaults; the composition row's `config` overrides them. */
const DEFAULTS = {
  /** Workspace roots a spawn may target. Empty array = no restriction. */
  allowedRoots: [],
  /** Inherit the calling session's explicit sandbox override into the child. */
  inheritSandbox: true,
  /** Inherit the calling session's agent preset into the child. */
  inheritPreset: true,
  /** Register the shipped delegation-policy skill into the runtime layer. */
  registerSkill: true,
}

/** The delegation policy shipped beside this package, as a skill document. */
const SKILL_DOCUMENT_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'skills', 'managed-sessions', 'SKILL.md')

/** Turn one thrown value into a single-line message for the model. */
function describe(error) {
  if (error && typeof error.message === 'string' && error.message.length > 0) return error.message
  return String(error)
}

/** Bound one model-facing text field. */
function clip(value, limit) {
  const text = typeof value === 'string' ? value : ''
  return text.length <= limit ? text : `${text.slice(0, limit)}\n…[обрезано]`
}

/**
 * Membership test for the `allowedRoots` fence. Path-prefix comparison on
 * resolved paths, so `/a/bc` never passes for the root `/a/b`.
 * @param cwd - candidate workspace directory.
 * @param roots - configured roots; empty means unrestricted.
 * @returns whether a spawn/delivery into `cwd` is allowed.
 */
function withinRoots(cwd, roots) {
  if (!Array.isArray(roots) || roots.length === 0) return true
  if (typeof cwd !== 'string' || cwd.length === 0) return false
  const target = resolve(cwd)
  for (const root of roots) {
    if (typeof root !== 'string' || root.trim().length === 0) continue
    const base = resolve(root.trim())
    if (target === base) return true
    const rel = relative(base, target)
    if (rel.length > 0 && !rel.startsWith('..') && !isAbsolute(rel)) return true
  }
  return false
}

/** Concatenate the text blocks of one assistant message. */
function textOfMessage(message) {
  if (!message || typeof message !== 'object') return ''
  const content = message.content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n')
}

/**
 * Parse one SKILL.md into the registry's registration fields. Deliberately
 * minimal: the shipped document uses only single-line `name`, `description`,
 * and `whenToUse` frontmatter keys, so a full YAML parser would be dead weight
 * (and a dependency this bundle does not have).
 * @param text - raw document text.
 * @param fallbackName - name used when the frontmatter carries none.
 * @returns registration fields; `content` is the Markdown body without frontmatter.
 */
function parseSkillDocument(text, fallbackName) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text)
  if (match === null) return { name: fallbackName, description: '', content: text }
  const meta = {}
  for (const line of match[1].split(/\r?\n/)) {
    const separator = line.indexOf(':')
    if (separator <= 0) continue
    const key = line.slice(0, separator).trim()
    let value = line.slice(separator + 1).trim()
    if (value.length > 1 && (value.startsWith('"') || value.startsWith("'")) && value.endsWith(value[0])) value = value.slice(1, -1)
    if (key.length > 0 && value.length > 0) meta[key] = value
  }
  return {
    name: typeof meta.name === 'string' && meta.name.length > 0 ? meta.name : fallbackName,
    description: typeof meta.description === 'string' ? meta.description : '',
    ...(typeof meta.whenToUse === 'string' && meta.whenToUse.length > 0 ? { whenToUse: meta.whenToUse } : {}),
    content: text.slice(match[0].length),
  }
}

/**
 * Child session id -> the session that spawned it. Module-level on purpose: an
 * agent preset may mount this plugin separately for parent and child, and both
 * instances must see the link. Process-local: after a host restart the mode
 * falls back to what the child passes, and its routing block names `steer`.
 */
const parentOf = new Map()

export function apply(ctx, input = {}) {
  const config = { ...DEFAULTS, ...(input !== null && typeof input === 'object' ? input : {}) }
  if (!Array.isArray(config.allowedRoots)) config.allowedRoots = []
  let counter = 0

  /** Fresh idempotency key: the same id never delivers a second time. */
  function newRequestId() {
    counter += 1
    return `managed-session-${Date.now().toString(36)}-${counter}`
  }

  /** The host service that owns Session commands. */
  function controller() {
    return ctx.get('sessionController')
  }

  /** cwd of the session that called this tool, read as one leaf field. */
  function callerSession(exec) {
    try {
      const agent = exec && exec.agent
      if (!agent || typeof agent.id !== 'string') return undefined
      const sessions = ctx.get('sessions')
      if (sessions === undefined) return undefined
      return sessions.get(agent.id)
    } catch (error) {
      console.error('[managed-sessions] caller session lookup failed:', describe(error))
      return undefined
    }
  }

  function callerCwd(exec) {
    try {
      const session = callerSession(exec)
      const header = session ? session.header : undefined
      const cwd = header ? header.cwd : undefined
      return typeof cwd === 'string' && cwd.length > 0 ? cwd : undefined
    } catch {
      return undefined
    }
  }

  /** The Workspace that owns this directory, when one is registered. */
  async function workspaceIdFor(cwd) {
    const registry = ctx.get('workspaceRegistry')
    if (registry === undefined || typeof cwd !== 'string' || cwd.length === 0) return undefined
    try {
      const workspace = await registry.resolveByPath(cwd)
      return workspace && typeof workspace.id === 'string' ? workspace.id : undefined
    } catch {
      return undefined
    }
  }

  /**
   * Agent preset of the calling session. The `agentPreset` projection comes
   * first — it tracks a pre-first-turn switch (`agent-presets/selected`) — and
   * the durable Session header second, since the header is written once at
   * creation.
   * @param exec - the executing tool's context, carrying the calling agent.
   * @returns the preset id, or undefined when the caller names none.
   */
  function callerPreset(exec) {
    try {
      const session = callerSession(exec)
      if (!session) return undefined
      const projections = ctx.get('sessionProjections')
      if (projections !== undefined && typeof projections.stateOf === 'function') {
        const projected = projections.stateOf(session, 'agentPreset')
        if (typeof projected === 'string' && projected.length > 0) return projected
      }
      const header = session.header
      const declared = header ? header.agentPreset : undefined
      return typeof declared === 'string' && declared.length > 0 ? declared : undefined
    } catch (error) {
      console.error('[managed-sessions] caller preset lookup failed:', describe(error))
      return undefined
    }
  }

  /**
   * Decide which preset the new Session joins: an explicit argument wins, then
   * the calling session's own preset — so a child keeps working under the same
   * policy as its parent — then the deployment default by omission. A missing
   * explicit preset fails the spawn before anything is created; an inherited
   * one that no longer resolves is dropped with a warning instead, because
   * inheritance must never be the reason a spawn dies.
   * @param args - tool arguments that may carry `agentPreset`.
   * @param exec - the executing tool's context.
   * @returns `{ id, inherited }`, `{}` for the deployment default, `{ error }`, or `{ warning }`.
   */
  async function resolvePreset(args, exec) {
    const explicit = args && typeof args.agentPreset === 'string' ? args.agentPreset.trim() : ''
    const presets = ctx.get('agentPresets')
    const resolvable = presets !== undefined && typeof presets.resolve === 'function'
    if (explicit.length > 0) {
      if (!resolvable) return { id: explicit, inherited: false }
      try {
        const resolved = await presets.resolve(explicit)
        const id = resolved && typeof resolved.id === 'string' && resolved.id.length > 0 ? resolved.id : explicit
        return { id, inherited: false }
      } catch (error) {
        return { error: `пресет «${explicit}» не найден: ${describe(error)}` }
      }
    }
    if (config.inheritPreset !== true) return {}
    const inherited = callerPreset(exec)
    if (inherited === undefined) return {}
    if (!resolvable) return { id: inherited, inherited: true }
    try {
      const resolved = await presets.resolve(inherited)
      const id = resolved && typeof resolved.id === 'string' && resolved.id.length > 0 ? resolved.id : inherited
      return { id, inherited: true }
    } catch (error) {
      console.error(`[managed-sessions] inherited preset "${inherited}" does not resolve:`, describe(error))
      return { warning: `пресет родителя «${inherited}» не резолвится (${describe(error)}); сессия создана на дефолтном пресете` }
    }
  }

  /**
   * Copy the caller's explicit sandbox override into the new Session, exactly
   * as dsh-task-scheduler does for its driver agents: only an explicit
   * override travels, so a default-policy caller leaves the child on the
   * deployment default.
   */
  function inheritSandbox(exec, sessionId) {
    if (config.inheritSandbox !== true) return
    try {
      const policies = ctx.get('sandboxPolicy')
      const sessions = ctx.get('sessions')
      if (policies === undefined || sessions === undefined) return
      if (typeof policies.overrideOf !== 'function') return
      const donor = callerSession(exec)
      if (!donor) return
      const override = policies.overrideOf(donor)
      if (override === undefined || override === null) return
      const created = sessions.get(sessionId)
      if (!created || typeof created.append !== 'function') return
      created.append('sandbox/mode', { mode: override, source: 'delegation' })
    } catch (error) {
      console.error('[managed-sessions] sandbox inheritance failed:', describe(error))
    }
  }

  /**
   * cwd of an existing session, or undefined when it cannot be read.
   *
   * 0.2.2 removed `sessionController.inspect`; the durable header now comes
   * from `sessionPersistence.stat`, with the live sessions store as a
   * fallback for sessions this process already holds.
   */
  async function cwdOf(_sc, sessionId) {
    try {
      const persistence = ctx.get('sessionPersistence')
      if (persistence !== undefined && typeof persistence.stat === 'function') {
        const snapshot = await persistence.stat(sessionId)
        const cwd = snapshot && snapshot.header && typeof snapshot.header.cwd === 'string' ? snapshot.header.cwd : undefined
        if (cwd !== undefined) return cwd
      }
    } catch {
      /* fall through to the live store */
    }
    try {
      const sessions = ctx.get('sessions')
      const session = sessions === undefined ? undefined : sessions.get(sessionId)
      const header = session && session.header
      return header && typeof header.cwd === 'string' ? header.cwd : undefined
    } catch {
      return undefined
    }
  }

  /**
   * Record one model choice on the Session itself. This is the durable event
   * `selectModel` appends, minus its settings write: the controller's installed
   * selection reads it back as `pending`, and `installModelSelection` applies
   * it through the `agent/request` waterfall — which is exactly why creation
   * `agentOptions` alone cannot pin a child's model.
   * @param sessionId - the freshly created Session, live by construction.
   * @param selection - validated provider/model/reasoningEffort choice.
   * @returns an error message, or undefined once the event is appended.
   */
  function recordSelection(sessionId, selection) {
    const sessions = ctx.get('sessions')
    const session = sessions === undefined ? undefined : sessions.get(sessionId)
    if (session === undefined || typeof session.append !== 'function') return 'сессия не опубликована в live-сторе'
    try {
      session.append('model/selection', selection)
    } catch (error) {
      return describe(error)
    }
    return undefined
  }

  /**
   * Resolve one explicit per-session model choice against the live catalog.
   * Omitted parameters mean "ride the deployment default". A bare model id is
   * matched across providers, so the caller does not have to know its route.
   * The result is recorded on the Session itself (`model/selection`), never
   * through `selectModel` — that entry point also rewrites the deployment
   * default, which a spawn has no business doing.
   * @param sc - the session controller, for the model catalog.
   * @param args - tool arguments carrying provider / model / reasoningEffort.
   * @param signal - caller cancellation for catalog and adapter lookups.
   * @returns `{ selection }`, `{}` for the deployment default, or `{ error }`.
   */
  async function resolveSelection(sc, args, signal) {
    const providerArg = args && typeof args.provider === 'string' ? args.provider.trim() : ''
    const modelArg = args && typeof args.model === 'string' ? args.model.trim() : ''
    const effortArg = args && typeof args.reasoningEffort === 'string' ? args.reasoningEffort.trim() : ''
    if (providerArg.length === 0 && modelArg.length === 0 && effortArg.length === 0) return {}
    if (providerArg.length === 0 && modelArg.length === 0) return { error: 'reasoningEffort указан без provider/model' }

    let catalog
    try {
      catalog = await sc.modelCatalog()
    } catch (error) {
      return { error: `каталог моделей недоступен: ${describe(error)}` }
    }
    const groups = catalog && Array.isArray(catalog.groups) ? catalog.groups : []

    let provider = providerArg
    let model = modelArg
    if (provider.length === 0 && model.includes('/')) {
      // A model id may itself contain a slash (OpenRouter ids are
      // `<vendor>/<model>`), so an EXACT catalog id wins over the
      // "provider/model" shorthand. Only an unmatched id is split by its
      // first slash. Otherwise `openai/gpt-6-luna` under an `openai` provider
      // would silently become provider `openai`, model `gpt-6-luna`.
      const exactOwners = []
      for (const group of groups) {
        const candidates = group && Array.isArray(group.models) ? group.models : []
        if (candidates.some((candidate) => candidate && candidate.id === modelArg) && typeof group.id === 'string') exactOwners.push(group.id)
      }
      if (exactOwners.length === 1) {
        provider = exactOwners[0]
      } else if (exactOwners.length > 1) {
        return { error: `модель "${modelArg}" есть у нескольких провайдеров (${exactOwners.join(', ')}) — укажите provider явно` }
      } else {
        const cut = modelArg.indexOf('/')
        const prefix = modelArg.slice(0, cut)
        for (const group of groups) {
          if (group && group.id === prefix) {
            provider = prefix
            model = modelArg.slice(cut + 1)
            break
          }
        }
      }
    }
    if (provider.length === 0) {
      const owners = []
      for (const group of groups) {
        const models = group && Array.isArray(group.models) ? group.models : []
        for (const candidate of models) {
          if (candidate && candidate.id === model && typeof group.id === 'string') owners.push(group.id)
        }
      }
      if (owners.length === 0) return { error: `модель "${model}" не найдена в каталоге деплоймента` }
      if (owners.length > 1) return { error: `модель "${model}" есть у нескольких провайдеров (${owners.join(', ')}) — укажите provider явно` }
      provider = owners[0]
    }
    if (model.length === 0) return { error: `provider "${provider}" указан без model` }

    const requested = { provider, model, ...(effortArg.length === 0 ? {} : { reasoningEffort: effortArg }) }
    const llm = ctx.get('llm')
    if (llm === undefined || typeof llm.resolveCallConfig !== 'function') return { selection: requested }
    try {
      const resolved = await llm.resolveCallConfig(requested, signal)
      return {
        selection: {
          provider: String(resolved.provider),
          model: String(resolved.model),
          ...(resolved.reasoningEffort === undefined || resolved.reasoningEffort === null ? {} : { reasoningEffort: String(resolved.reasoningEffort) }),
        },
      }
    } catch (error) {
      return { error: `модель отклонена адаптером: ${describe(error)}` }
    }
  }

  /**
   * Prompt suffix teaching a spawned session to push its report back into the
   * caller's session. Generic: any caller that wants a pushed report instead of
   * polling passes `reportToParent: true`.
   */
  function reportRoutingBlock(parentSessionId) {
    return [
      '[managed-session report routing]',
      `You were spawned from parent session "${parentSessionId}". When your task is complete, push the full report into that parent session with the session_send tool:`,
      `session_send { sessionId: "${parentSessionId}", text: "<the complete report>", mode: "steer" }`,
      'Start the text with a header line that names the task, e.g. "[managed-session report] adversarial review: <short title>"; then put the complete report in text — status envelope, anchored findings, coverage ledger, or whatever your task requires — not just a summary.',
      'After the push succeeds, write a one-paragraph summary as your own final answer. If session_send is unavailable or fails, still finish normally: the parent can read your result with session_status.',
    ].join('\n')
  }

  const spawnTool = {
    name: 'session_spawn',
    description: 'Создать НОВУЮ управляемую сессию (managed session) в workspace и сразу дать ей задачу. Это самостоятельная сессия верхнего уровня, а не субагент: она видна пользователю в сайдбаре workspace, живёт независимо от текущей сессии, её можно открыть, дополнить и продолжить вручную. Возвращает sessionId. Результат работы НЕ приходит автоматически: либо передайте reportToParent: true — тогда новая сессия сама запушит итоговый отчёт в вашу сессию через session_send, — либо следите через session_status. По умолчанию новая сессия наследует агент-пресет текущей сессии; модель — деплоймент-дефолт, если не указаны provider/model/reasoningEffort.',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Задача для новой сессии: самодостаточный полный текст.' },
        cwd: { type: 'string', description: 'Каталог workspace. По умолчанию — каталог текущей сессии.' },
        title: { type: 'string', description: 'Заголовок сессии в сайдбаре (опционально).' },
        agentPreset: { type: 'string', description: 'ID агент-пресета для новой сессии (опционально). По умолчанию наследуется пресет текущей сессии, а если его нет — дефолтный пресет деплоймента.' },
        provider: { type: 'string', description: 'Провайдер модели для новой сессии (опционально). Можно не указывать, если model однозначно находится в каталоге.' },
        model: { type: 'string', description: 'ID модели для новой сессии (опционально). Принимается и форма "provider/model".' },
        reasoningEffort: { type: 'string', description: 'Усилие рассуждения для выбранной модели (опционально; иначе — дефолт самой модели).' },
        reportToParent: { type: 'boolean', description: 'Когда true, к первому prompt добавляется маршрутизация отчёта: новая сессия знает id вызывающей сессии и пушит итоговый отчёт в неё через session_send (mode=queue). В ответе приходит parentSessionId.' },
      },
      required: ['prompt'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          sessionId: { type: 'string' },
          cwd: { type: 'string' },
          workspaceId: { type: 'string' },
          title: { type: 'string' },
          agentPreset: { type: 'string' },
          presetInherited: { type: 'boolean' },
          provider: { type: 'string' },
          model: { type: 'string' },
          reasoningEffort: { type: 'string' },
          parentSessionId: { type: 'string' },
          warning: { type: 'string' },
          error: { type: 'string' },
        },
      },
      render(_args, value) {
        const result = value || {}
        if (result.ok === true) {
          const where = result.workspaceId !== undefined ? `workspace ${result.workspaceId}` : `cwd ${result.cwd}`
          const route = result.model === undefined ? 'деплоймент-дефолт' : `${result.provider}/${result.model}${result.reasoningEffort === undefined ? '' : ` (${result.reasoningEffort})`}`
          const preset = result.agentPreset === undefined ? '' : `, пресет: ${result.agentPreset}${result.presetInherited === true ? ' (унаследован)' : ''}`
          const warning = result.warning === undefined ? '' : ` Внимание: ${result.warning}.`
          const report = result.parentSessionId === undefined
            ? ''
            : ` Отчёт придёт в ${result.parentSessionId} через session_send.`
          return [{ type: 'text', text: `Сессия ${result.sessionId} создана (${where}, модель: ${route}${preset}) и задача доставлена.${warning}${report} Следить: session_status { sessionId: "${result.sessionId}" }.` }]
        }
        return [{ type: 'text', text: `Не удалось создать сессию: ${result.error || 'unknown error'}` }]
      },
    },
    async execute(args, exec) {
      const sc = controller()
      if (sc === undefined) return { ok: false, error: 'сервис sessionController недоступен в этом рантайме' }
      const promptText = args && typeof args.prompt === 'string' ? args.prompt.trim() : ''
      if (promptText.length === 0) return { ok: false, error: 'prompt обязателен и не может быть пустым' }
      const reportToParent = args !== null && typeof args === 'object' && args.reportToParent === true
      const callerAgent = exec !== undefined && exec !== null ? exec.agent : undefined
      const parentSessionId = reportToParent
        ? (callerAgent !== undefined && callerAgent !== null && typeof callerAgent.id === 'string' ? callerAgent.id : undefined)
        : undefined
      if (reportToParent && parentSessionId === undefined) {
        return { ok: false, error: 'reportToParent требует вызывающего агента (exec.agent); отчёт некуда пушить' }
      }
      // A pushed-report session gets one extra, self-contained routing block.
      const childPrompt = parentSessionId === undefined ? promptText : `${promptText}\n\n${reportRoutingBlock(parentSessionId)}`
      const explicitCwd = args && typeof args.cwd === 'string' && args.cwd.trim().length > 0 ? args.cwd.trim() : undefined
      const cwd = explicitCwd !== undefined ? explicitCwd : callerCwd(exec)
      if (cwd === undefined) return { ok: false, error: 'не удалось определить каталог workspace: передайте cwd явно' }
      if (!withinRoots(cwd, config.allowedRoots)) {
        return { ok: false, cwd, error: `каталог ${cwd} вне allowedRoots (${config.allowedRoots.join(', ')})` }
      }
      // Resolve the model and the preset before creating anything: a rejected
      // route or an unknown explicit preset must not leave a half-created
      // session behind.
      const requested = await resolveSelection(sc, args, exec.signal)
      if (requested.error !== undefined) return { ok: false, cwd, error: requested.error }
      const selection = requested.selection
      const preset = await resolvePreset(args, exec)
      if (preset.error !== undefined) return { ok: false, cwd, error: preset.error }
      const workspaceId = await workspaceIdFor(cwd)
      let created
      try {
        const request = workspaceId !== undefined ? { workspaceId } : { cwd }
        if (preset.id !== undefined) request.agentPreset = preset.id
        created = await sc.create(request)
      } catch (error) {
        return { ok: false, cwd, error: `create: ${describe(error)}` }
      }
      const sessionId = created && typeof created.sessionId === 'string' ? created.sessionId : undefined
      if (sessionId === undefined) return { ok: false, cwd, error: 'create не вернул sessionId' }
      inheritSandbox(exec, sessionId)
      // Linked before the first prompt, so even an instant reply is steered.
      if (callerAgent !== undefined && callerAgent !== null && typeof callerAgent.id === 'string') parentOf.set(sessionId, callerAgent.id)
      if (selection !== undefined) {
        const recorded = recordSelection(sessionId, selection)
        if (recorded !== undefined) {
          return { ok: false, sessionId, cwd, error: `сессия создана, но выбранную модель записать не удалось (${recorded}); продолжите через session_send или удалите сессию` }
        }
      }
      let title
      if (args && typeof args.title === 'string' && args.title.trim().length > 0) {
        const wantedTitle = args.title.trim()
        try {
          await sc.rename({ sessionId, title: wantedTitle })
          title = wantedTitle
        } catch (error) {
          console.error('[managed-sessions] rename failed:', describe(error))
        }
      }
      try {
        await sc.prompt({ requestId: newRequestId(), sessionId, mode: 'queue', content: [{ type: 'text', text: childPrompt }] }, exec.signal)
      } catch (error) {
        const result = { ok: false, sessionId, cwd, error: `сессия создана, но prompt не доставлен (${describe(error)}); повторите через session_send` }
        if (title !== undefined) result.title = title
        return result
      }
      const result = { ok: true, sessionId, cwd }
      if (workspaceId !== undefined) result.workspaceId = workspaceId
      if (title !== undefined) result.title = title
      if (preset.id !== undefined) result.agentPreset = preset.id
      if (preset.inherited === true) result.presetInherited = true
      if (preset.warning !== undefined) result.warning = preset.warning
      if (selection !== undefined) {
        result.provider = selection.provider
        result.model = selection.model
        if (selection.reasoningEffort !== undefined) result.reasoningEffort = selection.reasoningEffort
      }
      if (parentSessionId !== undefined) result.parentSessionId = parentSessionId
      return result
    },
  }

  const sendTool = {
    name: 'session_send',
    description: 'Отправить сообщение в существующую сессию (в том числе в сессию, созданную session_spawn, и обратно в parent-сессию из managed-сессии). Холодная сессия будет поднята с диска. mode=queue — в очередь следующего хода, mode=steer — в текущий ход, а если сессия простаивает, сразу запускает новый. Сообщение из managed-сессии в её parent-сессию всегда уходит как steer.',
    parameters: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'ID целевой сессии.' },
        text: { type: 'string', description: 'Текст сообщения.' },
        mode: { type: 'string', enum: ['queue', 'steer'], description: 'queue (по умолчанию) или steer. Для parent-сессии всегда steer.' },
      },
      required: ['sessionId', 'text'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          sessionId: { type: 'string' },
          mode: { type: 'string' },
          error: { type: 'string' },
        },
      },
      render(_args, value) {
        const result = value || {}
        if (result.ok === true) return [{ type: 'text', text: `Сообщение доставлено в ${result.sessionId} (mode: ${result.mode}).` }]
        return [{ type: 'text', text: `Сообщение не доставлено: ${result.error || 'unknown error'}` }]
      },
    },
    async execute(args, exec) {
      const sc = controller()
      if (sc === undefined) return { ok: false, error: 'сервис sessionController недоступен в этом рантайме' }
      const sessionId = args && typeof args.sessionId === 'string' ? args.sessionId.trim() : ''
      const text = args && typeof args.text === 'string' ? args.text.trim() : ''
      if (sessionId.length === 0) return { ok: false, error: 'sessionId обязателен' }
      if (text.length === 0) return { ok: false, error: 'text обязателен и не может быть пустым' }
      // A child reaching its parent must be acted on at once: `steer` joins the
      // parent's running turn at the next step and starts a turn when it is
      // idle, while `queue` would wait for the running turn to end.
      const senderId = exec && exec.agent ? exec.agent.id : undefined
      const toParent = senderId !== undefined && parentOf.get(senderId) === sessionId
      const mode = toParent || (args && args.mode === 'steer') ? 'steer' : 'queue'
      if (config.allowedRoots.length > 0) {
        const targetCwd = await cwdOf(sc, sessionId, exec.signal)
        if (targetCwd !== undefined && !withinRoots(targetCwd, config.allowedRoots)) {
          return { ok: false, sessionId, mode, error: `сессия вне allowedRoots (${targetCwd})` }
        }
      }
      try {
        await sc.prompt({ requestId: newRequestId(), sessionId, mode, content: [{ type: 'text', text }] }, exec.signal)
      } catch (error) {
        return { ok: false, sessionId, mode, error: describe(error) }
      }
      return { ok: true, sessionId, mode }
    },
  }

  const statusTool = {
    name: 'session_status',
    description: 'Без аргументов — список всех сессий рантайма с флагами (running / blank / subagent), их cwd и статусом. С sessionId — состояние одной сессии: живой ли агент, идёт ли ход, сколько событий в логе, чем закончился последний ход и текст последних ответов ассистента. Читает только, ничего не запускает.',
    parameters: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'ID сессии для детального отчёта (опционально).' },
        messages: { type: 'number', description: 'Сколько последних ответов ассистента показать (1–10, по умолчанию 1).' },
      },
      required: [],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          text: { type: 'string' },
          error: { type: 'string' },
        },
      },
      render(_args, value) {
        const result = value || {}
        if (result.ok === true) return [{ type: 'text', text: typeof result.text === 'string' ? result.text : '(пусто)' }]
        return [{ type: 'text', text: `Не удалось прочитать состояние: ${result.error || 'unknown error'}` }]
      },
    },
    async execute(args, exec) {
      const sc = controller()
      if (sc === undefined) return { ok: false, error: 'сервис sessionController недоступен в этом рантайме' }
      const requested = args && typeof args.sessionId === 'string' && args.sessionId.trim().length > 0 ? args.sessionId.trim() : undefined
      let wanted = 1
      if (args && typeof args.messages === 'number' && Number.isFinite(args.messages) && args.messages >= 1) wanted = Math.min(10, Math.floor(args.messages))

      if (requested === undefined) {
        let listed
        try {
          listed = await sc.list({}, exec.signal)
        } catch (error) {
          return { ok: false, error: `list: ${describe(error)}` }
        }
        const items = listed && Array.isArray(listed.items) ? listed.items : []
        const lines = []
        for (const item of items) {
          if (!item || typeof item !== 'object') continue
          const id = typeof item.sessionId === 'string' ? item.sessionId : '?'
          const flags = []
          if (item.running === true) flags.push('running')
          if (item.blank === true) flags.push('blank')
          if (item.origin === 'subagent') flags.push('subagent')
          if (typeof item.parentSessionId === 'string' && item.origin !== 'subagent') flags.push('child')
          const where = typeof item.cwd === 'string' ? item.cwd : ''
          lines.push(`${id}  [${flags.length > 0 ? flags.join(',') : 'idle'}]  ${where}`)
        }
        return { ok: true, text: lines.length > 0 ? lines.join('\n') : '(сессий нет)' }
      }

      // 0.2.2: `sessionController.inspect` is gone. The summary (running /
      // cwd) comes from the list read, the durable tail from the paged
      // `events` read (`page` is its deprecated alias), and the logical event
      // count from the persistence snapshot when the backend reports one.
      let summary
      try {
        const listed = await sc.list({}, exec.signal)
        const items = listed && Array.isArray(listed.items) ? listed.items : []
        for (const item of items) {
          if (item && item.sessionId === requested) {
            summary = item
            break
          }
        }
      } catch {
        summary = undefined
      }

      const readEvents = typeof sc.events === 'function'
        ? sc.events.bind(sc)
        : (typeof sc.page === 'function' ? sc.page.bind(sc) : undefined)
      if (readEvents === undefined) {
        return { ok: false, error: 'сервис sessionController не отдаёт журнал (нет метода events/page)' }
      }
      let page
      try {
        page = await readEvents(
          { address: { kind: 'session', sessionId: requested }, maxMessages: wanted },
          exec.signal,
        )
      } catch (error) {
        return { ok: false, error: `events: ${describe(error)}` }
      }
      const records = page && Array.isArray(page.records) ? page.records : []

      let eventCount
      try {
        const persistence = ctx.get('sessionPersistence')
        if (persistence !== undefined && typeof persistence.stat === 'function') {
          const snapshot = await persistence.stat(requested)
          if (snapshot !== undefined && typeof snapshot.eventCount === 'number') eventCount = snapshot.eventCount
        }
      } catch {
        eventCount = undefined
      }

      let live = false
      try {
        const agents = ctx.get('agents')
        live = agents !== undefined && agents.get(requested) !== undefined
      } catch {
        live = false
      }

      const collected = []
      let turnEnd
      for (let index = records.length - 1; index >= 0; index -= 1) {
        const record = records[index]
        const event = record && record.type === 'event' && record.event && typeof record.event === 'object' ? record.event : record
        if (!event || typeof event.type !== 'string') continue
        if (event.type === 'assistant/message' && collected.length < wanted) {
          const text = textOfMessage(event.data ? event.data.message : undefined)
          if (text.length > 0) collected.push(text)
        }
        if (turnEnd === undefined && event.type === 'turn/end') {
          const reason = event.data ? event.data.reason : undefined
          turnEnd = reason && typeof reason.kind === 'string' ? reason.kind : 'unknown'
        }
        if (collected.length >= wanted && turnEnd !== undefined) break
      }
      let cwd = summary && typeof summary.cwd === 'string' ? summary.cwd : undefined
      if (cwd === undefined) cwd = await cwdOf(sc, requested, exec.signal)
      const head = [
        `session: ${requested}`,
        `live agent: ${live ? 'yes' : 'no'}`,
        `running: ${summary && summary.running === true ? 'yes' : 'no'}`,
        `events: ${eventCount === undefined ? `≥${String(records.length)} (последняя страница)` : String(eventCount)}`,
        `last turn end: ${turnEnd === undefined ? '?' : turnEnd}`,
        `cwd: ${cwd === undefined ? '?' : cwd}`,
      ]
      const body = []
      for (let index = collected.length - 1; index >= 0; index -= 1) {
        body.push(`--- ответ ассистента ---\n${clip(collected[index], 4000)}`)
      }
      return { ok: true, text: head.join('\n') + (body.length > 0 ? `\n\n${body.join('\n\n')}` : '') }
    },
  }

  const cancelTool = {
    name: 'session_cancel',
    description: 'Отменить активный ход агента в указанной сессии, не выбрасывая её очередь сообщений. Для сессий, созданных session_spawn, и любых других управляемых сессий.',
    parameters: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'ID сессии, чей активный ход нужно отменить.' },
      },
      required: ['sessionId'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          sessionId: { type: 'string' },
          accepted: { type: 'boolean' },
          error: { type: 'string' },
        },
      },
      render(_args, value) {
        const result = value || {}
        if (result.ok === true) return [{ type: 'text', text: `Отмена запрошена для ${result.sessionId} (accepted: ${String(result.accepted)}).` }]
        return [{ type: 'text', text: `Отменить не удалось: ${result.error || 'unknown error'}` }]
      },
    },
    async execute(args) {
      const sc = controller()
      if (sc === undefined) return { ok: false, error: 'сервис sessionController недоступен в этом рантайме' }
      const sessionId = args && typeof args.sessionId === 'string' ? args.sessionId.trim() : ''
      if (sessionId.length === 0) return { ok: false, error: 'sessionId обязателен' }
      let cancelled
      try {
        cancelled = await sc.cancel({ sessionId })
      } catch (error) {
        return { ok: false, sessionId, error: describe(error) }
      }
      return { ok: true, sessionId, accepted: !!(cancelled && cancelled.accepted === true) }
    },
  }

  /** Register all four tools as one fiber effect, so stop/unload removes them. */
  function registerTools(tools) {
    if (tools === undefined) return
    ctx.effect(() => {
      const disposers = []
      for (const definition of [spawnTool, sendTool, statusTool, cancelTool]) {
        try {
          disposers.push(tools.register(definition))
        } catch (error) {
          console.error(`[managed-sessions] tool ${definition.name} registration failed:`, describe(error))
        }
      }
      return () => {
        for (const dispose of disposers) {
          try {
            dispose()
          } catch {
            /* one stubborn disposer never blocks the rest */
          }
        }
      }
    }, 'dsh-managed-sessions: tools')
  }

  /**
   * Ship the delegation policy as a runtime skill. Registration is a fiber
   * effect, so stop/unload withdraws the skill together with the tools it
   * describes. Called with the registry the caller resolved: a deployment
   * without a skills registry leaves the tools untouched.
   * @param skills - the `skills` registry service, when available.
   */
  function registerSkill(skills) {
    if (config.registerSkill !== true) {
      console.log('[managed-sessions] skill registration disabled by config')
      return
    }
    if (skills === undefined || typeof skills.register !== 'function') {
      console.error('[managed-sessions] skill not registered: this deployment mounts no skills registry')
      return
    }
    let document
    try {
      document = parseSkillDocument(readFileSync(SKILL_DOCUMENT_PATH, 'utf8'), 'managed-sessions')
    } catch (error) {
      console.error('[managed-sessions] skill document unreadable:', describe(error))
      return
    }
    if (typeof document.description !== 'string' || document.description.length === 0) {
      console.error('[managed-sessions] skill document carries no description; skill not registered')
      return
    }
    try {
      ctx.effect(() => skills.register({
        name: document.name,
        description: document.description,
        ...(document.whenToUse === undefined ? {} : { whenToUse: document.whenToUse }),
        content: document.content,
        // `source` is NOT defaulted the way `invocation` and `provider` are.
        // Registration accepts its absence, but loading the skill (`/name` or
        // the `skill` tool) runs validateDefinition, which demands a string —
        // so the catalog lists the skill while every invocation fails with
        // 'loaded skill "…" source must be a string'.
        source: 'runtime',
      }), 'dsh-managed-sessions: skill')
    } catch (error) {
      console.error('[managed-sessions] skill registration failed:', describe(error))
      return
    }
    console.log(`[managed-sessions] skill "${document.name}" registered (${document.content.length} chars)`)
  }

  const toolsNow = ctx.get('tools')
  if (toolsNow !== undefined) {
    registerTools(toolsNow)
  } else {
    ctx.inject(['tools'], (toolCtx) => registerTools(toolCtx.get('tools')))
  }

  // Rows are applied concurrently, so the skills registry may not exist yet at
  // this point. `ctx.inject` parks this callback until it does — the same
  // reason dsh-task-scheduler resolves `tools` this way instead of trusting a
  // one-shot `ctx.get`.
  const skillsNow = ctx.get('skills')
  if (skillsNow !== undefined) {
    registerSkill(skillsNow)
  } else {
    ctx.inject(['skills'], (skillCtx) => registerSkill(skillCtx.get('skills')))
  }

  const fence = config.allowedRoots.length > 0 ? `fence: ${config.allowedRoots.join(', ')}` : 'fence: off (any cwd)'
  console.log(`[managed-sessions] host row ready — session_spawn/send/status/cancel, ${fence}, sandbox inheritance: ${config.inheritSandbox === true ? 'on' : 'off'}`)
}
