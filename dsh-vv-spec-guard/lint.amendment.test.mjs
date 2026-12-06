// Spec amendment mode (amendment-record, amendment-unrecorded, the spec_guard_approve gate)
// and program package links (program-link, program-status-drift, program-sequence).
// Run after `pnpm run build`: node lint.amendment.test.mjs
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { lintSpec } from './lib/lint.js'

let pass = 0
let fail = 0
const check = (name, cond, detail) => {
  if (cond) {
    pass++
    console.log('OK  ', name)
  } else {
    fail++
    console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail))
  }
}
const has = (verdict, rule, kind = 'errors') => verdict[kind].some((finding) => finding.rule === rule)

const SHA_A = 'a'.repeat(64)
const SHA_B = 'b'.repeat(64)
const HEAD = '<tier><level>2</level><rationale>r</rationale><signals>none</signals></tier><verify-profile>domain-feature</verify-profile>'
const REQS = '<requirements><REQ-001><statement>s</statement><proof>command</proof><no-actor-because>x</no-actor-because><acceptance>a</acceptance></REQ-001></requirements>'
const amd = (id, before, omit = []) => `<${id}>${['date', 'trigger', 'reason', 'changes', 'spec-before', 'affects', 're-review']
  .filter((field) => !omit.includes(field)).map((field) => `<${field}>${field === 'spec-before' ? before : 'x'}</${field}>`).join('')}</${id}>`
const spec = ({ status = 'approved', amendments = '', link = '' } = {}) => `<spec><status>${status}</status>${HEAD}${link}<goal>g</goal>${REQS}${amendments === '' ? '' : `<amendments>${amendments}</amendments>`}</spec>`

// ── amendment-record ──────────────────────────────────────────────────────────
check('complete AMD → clean', !has(lintSpec(spec({ amendments: amd('AMD-001', SHA_A) })), 'amendment-record'))
check('sha256: prefix accepted', !has(lintSpec(spec({ amendments: amd('AMD-001', `sha256:${SHA_A}`) })), 'amendment-record'))
const missing = lintSpec(spec({ amendments: amd('AMD-001', SHA_A, ['reason', 're-review']) }))
check('missing fields → amendment-record naming them', missing.errors.some((e) => e.rule === 'amendment-record' && e.message.includes('<reason>') && e.message.includes('<re-review>')), missing.errors)
check('spec-before not a digest → amendment-record', lintSpec(spec({ amendments: amd('AMD-001', 'previous version') })).errors.some((e) => e.rule === 'amendment-record' && e.message.includes('64 hex')))
check('non-AMD child → amendment-record', has(lintSpec(spec({ amendments: '<change>x</change>' })), 'amendment-record'))
check('no <amendments> → silent', !has(lintSpec(spec()), 'amendment-record'))

// ── amendment-unrecorded ──────────────────────────────────────────────────────
check('superseded digest explained by an AMD → clean', !has(lintSpec(spec({ amendments: amd('AMD-001', SHA_A) }), { supersededSpecDigests: [SHA_A] }), 'amendment-unrecorded'))
const unrecorded = lintSpec(spec({ amendments: amd('AMD-001', SHA_A) }), { supersededSpecDigests: [SHA_A, SHA_B] })
check('second superseded digest without an AMD → error', unrecorded.errors.some((e) => e.rule === 'amendment-unrecorded' && e.message.includes(SHA_B.slice(0, 12))), unrecorded.errors)
check('applied spec → warning only', has(lintSpec(spec({ status: 'applied' }), { supersededSpecDigests: [SHA_B] }), 'amendment-unrecorded', 'warnings'))

// ── program-link / program-status-drift / program-sequence ────────────────────
const LINK = '<program>.vvoc/programs/p/program.xml</program><package-id>P-2</package-id>'
const node = (status, extra = {}) => ({ found: true, node: { status, specPathMatches: true, depends: [{ id: 'P-1', status: 'applied' }], ...extra } })
check('linked approved spec, node spec-approved → clean', ['program-link', 'program-status-drift', 'program-sequence'].every((rule) => !has(lintSpec(spec({ link: LINK }), { programLink: node('spec-approved') }), rule, 'errors') && !has(lintSpec(spec({ link: LINK }), { programLink: node('spec-approved') }), rule, 'warnings')))
check('<program> without <package-id> → program-link', has(lintSpec(spec({ link: '<program>x.xml</program>' })), 'program-link'))
check('malformed package id → program-link', has(lintSpec(spec({ link: '<program>x.xml</program><package-id>2</package-id>' })), 'program-link'))
check('program.xml unreadable → program-link', has(lintSpec(spec({ link: LINK }), { programLink: { found: false } }), 'program-link'))
check('no such package node → program-link', lintSpec(spec({ link: LINK }), { programLink: { found: true } }).errors.some((e) => e.rule === 'program-link' && e.message.includes('<P-2>')))
check('node points at another spec → program-link', has(lintSpec(spec({ link: LINK }), { programLink: node('spec-approved', { specPathMatches: false }) }), 'program-link'))
const drift = lintSpec(spec({ link: LINK }), { programLink: node('spec-draft') })
check('approved spec, node spec-draft → program-status-drift warning', has(drift, 'program-status-drift', 'warnings') && !has(drift, 'program-status-drift'), drift.warnings)
check('executing node is fine for an approved spec', !has(lintSpec(spec({ link: LINK }), { programLink: node('executing') }), 'program-status-drift', 'warnings'))
const sequence = lintSpec(spec({ link: LINK }), { programLink: node('spec-approved', { depends: [{ id: 'P-1', status: 'executing' }, { id: 'P-0', status: 'resolved-deferred' }] }) })
check('dependency not applied → program-sequence naming it (resolved-deferred ignored)', sequence.warnings.some((w) => w.rule === 'program-sequence' && w.message.includes('P-1 (executing)') && !w.message.includes('P-0')), sequence.warnings)
check('spec without a program link → silent', !has(lintSpec(spec()), 'program-link'))

// ── host: spec_guard_approve amendment gate + spec_guard_lint program link ────
const CORDIS = process.env.CORDIS_LIB ?? new URL('./node_modules/@deepseek-ai/cordis', import.meta.url).pathname
const { Context, Service } = await import(`file://${CORDIS}/lib/index.js`)
const plugin = await import(new URL('./lib/index.js', import.meta.url).href)
class RealFs extends Service {
  constructor(ctx) { super(ctx, 'fs') }
  async resolve(path, opts = {}) {
    const absolute = path.startsWith('/') ? path : join(typeof opts.cwd === 'string' ? opts.cwd : process.cwd(), path)
    return { targetKey: absolute, displayPath: absolute }
  }
  async readText(target) { return readFileSync(String(target.targetKey), 'utf8') }
}
class StubTools extends Service {
  constructor(ctx) { super(ctx, 'tools'); this.defs = [] }
  register(definition) { this.defs.push(definition); return () => {} }
}
const ctx = new Context()
await ctx.plugin(RealFs)
await ctx.plugin(StubTools)
await ctx.plugin(plugin, {})
const tool = (name) => ctx.tools.defs.find((d) => d.name === name)

const repo = mkdtempSync(join(tmpdir(), 'amendment-'))
try {
  execFileSync('git', ['-C', repo, 'init', '-q'])
  const write = (path, text) => { mkdirSync(join(repo, path, '..'), { recursive: true }); writeFileSync(join(repo, path), text) }
  const pkg = '.vvoc/specs/2026-12-05-amend'
  const exec = { agent: { session: { header: { cwd: repo } } }, signal: new AbortController().signal }
  const approve = () => tool('spec_guard_approve').execute({ path: `${repo}/${pkg}/spec.xml` }, exec)
  const lint = () => tool('spec_guard_lint').execute({ path: pkg }, exec)
  const sidecar = () => JSON.parse(readFileSync(join(repo, pkg, 'approvals.json'), 'utf8'))
  const program = (p2Spec, p2Status) => `<program><status>approved</status><goal>g</goal><packages><P-1><title>t</title><spec>x</spec><depends_on/><status>applied</status></P-1><P-2><title>t</title><spec>${p2Spec}</spec><depends_on><dep-P-1/></depends_on><status>${p2Status}</status></P-2></packages></program>`
  write('.vvoc/programs/p/program.xml', program(`${pkg}/spec.xml`, 'spec-draft'))

  write(`${pkg}/spec.xml`, spec({ link: LINK }))
  const first = await approve()
  check('first approval records the digest', first.includes('digest recorded'), first)
  const v1 = sidecar().approvals.find((entry) => entry.artifact === 'spec.xml').sha256

  const linked = await lint()
  check('lint: approved spec with node spec-draft → program-status-drift', linked.includes('[program-status-drift]'), linked)
  write('.vvoc/programs/p/program.xml', program(`${pkg}/spec.xml`, 'spec-approved'))
  check('lint: node spec-approved → no program finding', !/\[program-/.test(await lint()))
  write('.vvoc/programs/p/program.xml', program('.vvoc/specs/other/spec.xml', 'spec-approved'))
  check('lint: node names another spec → program-link', (await lint()).includes('[program-link]'))
  write('.vvoc/programs/p/program.xml', program(`${pkg}/spec.xml`, 'spec-approved'))

  write(`${pkg}/spec.xml`, spec({ link: LINK }).replace('<goal>g</goal>', '<goal>g2</goal>'))
  const refused = await approve()
  check('re-approval of changed bytes without an AMD → REFUSED', refused.includes('REFUSED') && refused.includes(v1), refused)
  check('refusal leaves approvals.json unchanged', sidecar().approvals.find((entry) => entry.artifact === 'spec.xml').sha256 === v1)

  write(`${pkg}/spec.xml`, spec({ link: LINK, amendments: amd('AMD-001', v1) }).replace('<goal>g</goal>', '<goal>g2</goal>'))
  const amended = await approve()
  check('re-approval with AMD spec-before = old digest → recorded', amended.includes('digest recorded'), amended)
  const after = sidecar()
  check('old digest moved to superseded', after.superseded?.some((entry) => entry.artifact === 'spec.xml' && entry.sha256 === v1) && after.approvals.find((entry) => entry.artifact === 'spec.xml').sha256 !== v1, after)
  check('lint after a recorded amendment → no amendment finding', !/\[amendment-/.test(await lint()))

  // someone strips the AMD and re-approves by hand-editing approvals.json: lint still sees the history
  write(`${pkg}/spec.xml`, spec({ link: LINK }).replace('<goal>g</goal>', '<goal>g2</goal>'))
  const sha = execFileSync('shasum', ['-a', '256', join(repo, pkg, 'spec.xml')], { encoding: 'utf8' }).split(' ')[0]
  writeFileSync(join(repo, pkg, 'approvals.json'), JSON.stringify({ ...after, approvals: after.approvals.map((entry) => (entry.artifact === 'spec.xml' ? { ...entry, sha256: sha } : entry)) }))
  check('lint: superseded digest with no AMD → amendment-unrecorded', (await lint()).includes('[amendment-unrecorded]'))

  const same = await approve()
  check('re-approval of identical bytes needs no AMD', same.includes('digest recorded'), same)
} finally {
  rmSync(repo, { recursive: true, force: true })
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
