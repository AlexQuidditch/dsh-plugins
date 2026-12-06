/**
 * vv pipeline state of a spec package, derived from its artifacts only (no git, no census):
 * statuses, approval digests, task progress from receipts, open addenda, amendments,
 * scenario runs and the program node. vv-handoff embeds it as <vv_state> so the next
 * session links the handoff to the package and can tell what changed since.
 *
 * Plan task <status> cannot carry progress (plan.xml is digest-pinned while approved),
 * so progress comes from receipts.jsonl (see taskState).
 */
import { parseXmlLite, type ReceiptLike, type XmlNode } from './lint.js'

/** Inputs the host reads from a package directory. */
export interface PackageStateInput {
  id: string
  path: string
  specText?: string
  planText?: string
  specSha256?: string
  planSha256?: string
  /** Live approvals.json digests per artifact (spec.xml / plan.xml). */
  approved?: { spec?: string; plan?: string }
  receipts: ReceiptLike[]
  addendumText?: string
  /** Program node status when the spec links a program. */
  programNodeStatus?: string
}

export interface TaskState {
  id: string
  wave: string
  state: 'pending' | 'failing' | 'verified'
}

export interface PackageState {
  id: string
  path: string
  specStatus: string
  planStatus: string
  specApproval: 'approved' | 'stale' | 'unverified' | 'none'
  planApproval: 'approved' | 'stale' | 'unverified' | 'none'
  tier: string
  verifyProfile: string
  program: string
  amendments: number
  tasks: TaskState[]
  currentWave: string
  openAddenda: string[]
  scenarios: Array<{ path: string; state: 'passed' | 'failed' | 'not-run' }>
  receipts: { count: number; last: string }
}

const ADDENDUM_TERMINAL = new Set(['resolved', 'resolved-deferred', 'resolved-spawned'])

function parse(text: string | undefined): XmlNode | undefined {
  if (text === undefined) return undefined
  try {
    return parseXmlLite(text)
  } catch {
    return undefined
  }
}

function child(node: XmlNode | undefined, name: string): XmlNode | undefined {
  return node?.children.find((entry) => entry.name === name)
}

function text(node: XmlNode | undefined, name: string): string {
  return (child(node, name)?.text ?? '').trim()
}

function statusOf(root: XmlNode | undefined): string {
  if (root === undefined) return 'missing'
  const attribute = root.attrs.status
  if (typeof attribute === 'string' && attribute.trim() !== '') return attribute.trim()
  return text(root, 'status') || 'draft'
}

function approvalOf(status: string, current: string | undefined, recorded: string | undefined): PackageState['specApproval'] {
  if (status !== 'approved' && status !== 'applied') return 'none'
  if (recorded === undefined || recorded === '') return 'unverified'
  if (status === 'applied') return 'approved'
  return current !== undefined && current.toLowerCase() === recorded.toLowerCase() ? 'approved' : 'stale'
}

/**
 * A task with no receipt is pending. A failed receipt is cleared by any later exit-0 receipt of
 * the same task (executors re-run a corrected command under a new AC label); an uncleared one makes
 * the task failing. This is progress for a handoff, not the closeout gate: spec_guard_lint's
 * receipt rules stay the authority at plan close.
 */
function taskState(receipts: ReceiptLike[]): TaskState['state'] {
  if (receipts.length === 0) return 'pending'
  let failing = false
  for (const receipt of receipts) {
    if (receipt.exit_code === 0) failing = false
    else failing = true
  }
  return failing ? 'failing' : 'verified'
}

export function computePackageState(input: PackageStateInput): PackageState {
  const spec = parse(input.specText)
  const plan = parse(input.planText)
  const specStatus = statusOf(spec)
  const planStatus = input.planText === undefined ? 'missing' : statusOf(plan)

  const tier = child(spec, 'tier')
  const level = text(tier, 'level') || (tier?.text ?? '').trim()

  const tasks: TaskState[] = []
  const waves = child(plan, 'tasks')?.children.filter((entry) => /^wave-\d+$/.test(entry.name)) ?? []
  for (const wave of waves) {
    for (const task of wave.children.filter((entry) => /^T-\d{3}$/.test(entry.name))) {
      tasks.push({ id: task.name, wave: wave.name, state: taskState(input.receipts.filter((receipt) => receipt.task_id === task.name)) })
    }
  }
  const open = tasks.find((task) => task.state !== 'verified')

  const scenarioPaths = new Map<string, string[]>()
  for (const wave of waves) {
    for (const task of wave.children.filter((entry) => /^T-\d{3}$/.test(entry.name))) {
      for (const scenario of child(task, 'verification')?.children.filter((entry) => entry.name === 'scenario') ?? []) {
        const path = (scenario.text ?? '').trim().replace(/^\.\//, '')
        if (path !== '') scenarioPaths.set(path, [...(scenarioPaths.get(path) ?? []), task.name])
      }
    }
  }
  const actor = input.receipts.filter((receipt) => ['e2e', 'probe'].includes((receipt.kind ?? '').toLowerCase()))
  const scenarios = [...scenarioPaths].map(([path, owners]) => {
    const runs = actor.filter((receipt) => (receipt.scenario ?? '').replace(/^\.\//, '') === path
      || (receipt.scenario === undefined && receipt.task_id !== undefined && owners.includes(receipt.task_id)))
    const last = runs[runs.length - 1]
    return { path, state: last === undefined ? 'not-run' as const : last.exit_code === 0 ? 'passed' as const : 'failed' as const }
  })

  const addendum = parse(input.addendumText)
  const openAddenda = (addendum?.children ?? [])
    .filter((entry) => /^ADD-/.test(entry.name))
    .filter((entry) => !ADDENDUM_TERMINAL.has(text(entry, 'status')))
    .map((entry) => `${entry.name} (${text(entry, 'status') || 'no status'})`)

  const programPath = text(spec, 'program')
  const packageId = text(spec, 'package-id')
  const program = programPath === '' ? 'none' : `${programPath} ${packageId || '?'} (node ${input.programNodeStatus ?? 'unread'})`

  return {
    id: input.id,
    path: input.path,
    specStatus,
    planStatus,
    specApproval: approvalOf(specStatus, input.specSha256, input.approved?.spec),
    planApproval: input.planText === undefined ? 'none' : approvalOf(planStatus, input.planSha256, input.approved?.plan),
    tier: level || 'none',
    verifyProfile: text(spec, 'verify-profile') || text(child(plan, 'meta'), 'verify_overlay_profile') || 'none',
    program,
    amendments: (child(spec, 'amendments')?.children ?? []).filter((entry) => /^AMD-\d{3}$/.test(entry.name)).length,
    tasks,
    currentWave: tasks.length === 0 ? 'none' : open === undefined ? 'all verified' : open.wave,
    openAddenda,
    scenarios,
    receipts: { count: input.receipts.length, last: input.receipts.length === 0 ? 'none' : input.receipts[input.receipts.length - 1].ts ?? 'unknown' },
  }
}

function escape(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Render package states as the <vv_state> block vv-handoff embeds (unique tags, no attributes). */
export function renderVvState(states: PackageState[], meta: { capturedAt: string; headOid?: string }): string {
  const lines = ['<vv_state>', `  <captured_at>${meta.capturedAt}</captured_at>`, `  <head_oid>${meta.headOid ?? 'unknown'}</head_oid>`]
  if (states.length === 0) lines.push('  <packages>none in flight</packages>')
  else lines.push('  <packages>')
  for (const state of states) {
    const count = (value: TaskState['state']): number => state.tasks.filter((task) => task.state === value).length
    const failing = state.tasks.filter((task) => task.state === 'failing').map((task) => task.id)
    const notRun = state.scenarios.filter((scenario) => scenario.state !== 'passed').map((scenario) => `${scenario.path} (${scenario.state})`)
    lines.push(
      `    <package-${state.id}>`,
      `      <path>${escape(state.path)}</path>`,
      `      <spec>${state.specStatus}, digest ${state.specApproval}, tier ${escape(state.tier)}, profile ${escape(state.verifyProfile)}, amendments ${state.amendments}</spec>`,
      `      <plan>${state.planStatus}, digest ${state.planApproval}</plan>`,
      `      <program>${escape(state.program)}</program>`,
      `      <tasks>${state.tasks.length} total: ${count('verified')} verified, ${count('failing')} failing, ${count('pending')} pending (from receipts)</tasks>`,
      `      <current_wave>${state.currentWave}</current_wave>`,
      `      <failing_tasks>${failing.length === 0 ? 'none' : failing.join(', ')}</failing_tasks>`,
      `      <open_addenda>${state.openAddenda.length === 0 ? 'none' : escape(state.openAddenda.join(', '))}</open_addenda>`,
      `      <scenarios>${state.scenarios.length} planned, ${state.scenarios.length - notRun.length} passed${notRun.length === 0 ? '' : `; not passed: ${escape(notRun.join(', '))}`}</scenarios>`,
      `      <receipts>${state.receipts.count}, last ${escape(state.receipts.last)}</receipts>`,
      `    </package-${state.id}>`,
    )
  }
  if (states.length > 0) lines.push('  </packages>')
  lines.push('</vv_state>')
  return lines.join('\n')
}
