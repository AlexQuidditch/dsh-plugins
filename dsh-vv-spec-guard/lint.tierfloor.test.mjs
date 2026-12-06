// tier-floor + verify-profile: the repo overlay's <tier-signals> / <verify-profiles> drive the
// minimum tier and the pinned closeout profile. Run after `pnpm run build`: node lint.tierfloor.test.mjs
import { existsSync, readFileSync } from 'node:fs'
import { globToRegExp, lintPlan, lintSpec, parseRepoTierPolicy } from './lib/lint.js'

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

// ── glob semantics ────────────────────────────────────────────────────────────
const g = (glob, path) => globToRegExp(glob).test(path)
check('**/ matches zero directories', g('**/db/schemas/**', 'db/schemas/a.ts'))
check('**/ matches nested directories', g('**/db/schemas/**', 'packages/platform/db/src/db/schemas/x/a.ts'))
check('* stays inside one segment', !g('packages/*/a.ts', 'packages/x/y/a.ts') && g('packages/*/a.ts', 'packages/x/a.ts'))
check('{a,b} alternation', g('packages/platform/core/src/{ability,rbac}.ts', 'packages/platform/core/src/rbac.ts') && !g('packages/platform/core/src/{ability,rbac}.ts', 'packages/platform/core/src/rbacx.ts'))
check('dots are literal', !g('**/*.sql', 'migrations/0001xsql'))

// ── overlay parsing ───────────────────────────────────────────────────────────
const OVERLAY = `<repo-runtime>
# overlay
<tier-signals>
## Tier signals
prose, with a \`{a,b}\` example.
<exclude>
**/*.test.ts
**/__tests__/**
</exclude>
<signal-schema>
<floor>3</floor>
<label>schema</label>
<profile>migration</profile>
<globs>
**/db/schemas/**
**/migrations/**
**/*.sql
</globs>
</signal-schema>
<signal-identity>
<floor>3</floor>
<label>identity</label>
<globs>
packages/platform/core/src/{ability,rbac,guards}.ts
**/src/backend/{auth,sessions}/**
</globs>
</signal-identity>
<signal-platform>
<floor>2</floor>
<label>platform</label>
<globs>
packages/platform/**
</globs>
</signal-platform>
<judgement-signals>free text</judgement-signals>
</tier-signals>
<verify-profiles>
<allowed-profiles>baseline, domain-feature, platform-extension, migration, app-assembly</allowed-profiles>
</verify-profiles>
</repo-runtime>`
const policy = parseRepoTierPolicy(OVERLAY)
check('overlay parses three signals', policy?.signals.length === 3, policy?.signals.map((s) => s.id))
check('signal-schema carries profile migration', policy?.signals.find((s) => s.id === 'signal-schema')?.profile === 'migration')
check('allowed profiles parsed', policy?.allowedProfiles.length === 5 && policy.allowedProfiles.includes('app-assembly'), policy?.allowedProfiles)
check('overlay without <tier-signals> → no policy', parseRepoTierPolicy('<repo-runtime>nothing</repo-runtime>') === undefined)

// ── tier-floor ────────────────────────────────────────────────────────────────
const tier = (level, rationale = 'why') => `<tier><level>${level}</level><rationale>${rationale}</rationale><signals>s</signals></tier>`
const REQS = '<requirements><REQ-001><statement>s</statement><acceptance>a</acceptance></REQ-001></requirements>'
const FORMAL = '<invariants><INV-001><statement>s</statement><checked-by>t</checked-by></INV-001></invariants><rollback>r</rollback>'
  + '<failure-modes><FM-001><failure>f</failure><detection>d</detection><mitigation>m</mitigation></FM-001></failure-modes><migration>m</migration>'
const paths = (...list) => `<paths>${list.map((path, index) => `<P-00${index + 1}><path>${path}</path><role>modify</role></P-00${index + 1}>`).join('')}</paths>`
const spec = (body, status = 'draft', profile = 'domain-feature') => `<spec><status>${status}</status><goal>g</goal><verify-profile>${profile}</verify-profile>${REQS}${body}</spec>`
const lint = (text) => lintSpec(text, { tierPolicy: policy })

const t1Platform = lint(spec(`${tier(1)}${paths('packages/platform/core/src/x.ts')}`))
check('tier 1 touching packages/platform → tier-floor error', has(t1Platform, 'tier-floor') && t1Platform.errors.some((e) => e.message.includes('signal-platform')), t1Platform.errors)
check('tier 2 touching packages/platform → no tier-floor', !has(lint(spec(`${tier(2)}${paths('packages/platform/core/src/x.ts')}`)), 'tier-floor'))
const t2Rbac = lint(spec(`${tier(2)}${paths('packages/platform/core/src/rbac.ts')}`))
check('tier 2 touching rbac.ts (floor 3) → error with override hint', t2Rbac.errors.some((e) => e.rule === 'tier-floor' && e.message.includes('override:')), t2Rbac.errors)
const t2Override = lint(spec(`${tier(2, 'override: rename only, no logic change')}${paths('packages/platform/core/src/rbac.ts')}`))
check('tier 2 below floor 3 with override → warning, no error', !has(t2Override, 'tier-floor') && has(t2Override, 'tier-floor-override', 'warnings'), t2Override)
const t1Override = lint(spec(`${tier(1, 'override: trivial')}${paths('packages/platform/core/src/x.ts')}`))
check('override never lowers below floor 2', has(t1Override, 'tier-floor'), t1Override.errors)
check('tier 3 under floor 3 → no tier-floor', !has(lint(spec(`${tier(3)}${FORMAL}${paths('packages/domains/education-platform/src/backend/sessions/a.ts')}`, 'draft', 'domain-feature')), 'tier-floor'))
check('domain sessions path fires identity (floor 3)', lint(spec(`${tier(2)}${paths('packages/domains/education-platform/src/backend/sessions/a.ts')}`)).errors.some((e) => e.rule === 'tier-floor' && e.message.includes('signal-identity')))
check('excluded test path fires nothing', !has(lint(spec(`${tier(1)}${paths('packages/platform/core/src/x.test.ts')}`)), 'tier-floor'))
check('local product path at tier 1 → fine', !has(lint(spec(`${tier(1)}${paths('projects/toprep/app/frontend/src/pages/a.vue')}`)), 'tier-floor'))
check('no policy → tier-floor silent', !has(lintSpec(spec(`${tier(1)}${paths('packages/platform/core/src/x.ts')}`)), 'tier-floor'))
const legacy = lint(`<spec><status>approved</status><goal>g</goal><tier>standard</tier>${paths('packages/platform/core/src/rbac.ts')}</spec>`)
check('pre-v2 approved spec below floor → warning only', !has(legacy, 'tier-floor') && has(legacy, 'tier-floor', 'warnings'), legacy)

// ── verify-profile (spec) ─────────────────────────────────────────────────────
const noProfile = lint(`<spec><status>draft</status><goal>g</goal>${REQS}${tier(2)}${paths('src/a.ts')}</spec>`)
check('v2 draft without <verify-profile> → error', has(noProfile, 'verify-profile'), noProfile.errors)
check('pre-v2 approved spec without <verify-profile> → no error', !has(lint('<spec><status>approved</status><goal>g</goal><tier>standard</tier></spec>'), 'verify-profile'))
check('disallowed profile → error', lint(spec(`${tier(2)}${paths('src/a.ts')}`, 'draft', 'full')).errors.some((e) => e.rule === 'verify-profile' && e.message.includes('full')))
const wrongMigration = lint(spec(`${tier(3)}${FORMAL}${paths('packages/domains/education-platform/src/db/schemas/a.ts')}`, 'draft', 'domain-feature'))
check('migration-signal path with domain-feature → verify-profile error', wrongMigration.errors.some((e) => e.rule === 'verify-profile' && e.message.includes('migration')), wrongMigration.errors)
check('migration-signal path with migration → fine', !has(lint(spec(`${tier(3)}${FORMAL}${paths('packages/domains/education-platform/src/db/schemas/a.ts')}`, 'draft', 'migration')), 'verify-profile'))
check('default profile list without policy', !has(lintSpec(spec(`${tier(2)}${paths('src/a.ts')}`, 'draft', 'app-assembly')), 'verify-profile'))

// ── verify-profile (plan copies the spec) ─────────────────────────────────────
const approvedSpec = spec(`${tier(2)}${paths('src/a.ts')}`, 'approved', 'platform-extension')
const plan = (profile) => `<plan><status>draft</status><meta>${profile === undefined ? '' : `<verify_overlay_profile>${profile}</verify_overlay_profile>`}</meta><tasks><wave-1><T-001><title>t</title><acceptance><AC-001>c</AC-001></acceptance></T-001></wave-1></tasks><requirement-coverage><REQ-001><covered-by><dep-T-001/></covered-by></REQ-001></requirement-coverage></plan>`
check('plan profile equals spec → no verify-profile', !has(lintPlan(plan('platform-extension'), { specText: approvedSpec }), 'verify-profile'))
const drift = lintPlan(plan('baseline'), { specText: approvedSpec })
check('plan profile differs → verify-profile error', drift.errors.some((e) => e.rule === 'verify-profile' && e.message.includes('platform-extension')), drift.errors)
check('plan without profile defaults to baseline → error', has(lintPlan(plan(undefined), { specText: approvedSpec }), 'verify-profile'))
check('spec without <verify-profile> → plan check silent', !has(lintPlan(plan('baseline'), { specText: '<spec><status>approved</status><goal>g</goal></spec>' }), 'verify-profile'))

// ── the live foundation overlay (skipped when the checkout is absent) ─────────
const LIVE = '/Users/alex_quidditch/projects/foundation/.dsh/overlays/repo-runtime.md'
if (existsSync(LIVE)) {
  const live = parseRepoTierPolicy(readFileSync(LIVE, 'utf8'))
  check('foundation overlay: tier policy parses', live !== undefined && live.signals.length >= 5, live?.signals.map((s) => s.id))
  check('foundation overlay: schema signal pins migration', live?.signals.some((s) => s.floor === 3 && s.profile === 'migration'))
  check('foundation overlay: billing module is floor 3', lintSpec(spec(`${tier(2)}${paths('packages/platform/backend/src/modules/billing/x.ts')}`), { tierPolicy: live }).errors.some((e) => e.rule === 'tier-floor'))
} else {
  console.log('SKIP foundation overlay checks (no checkout)')
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
