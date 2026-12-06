// Follow-up #4 — v2 census capabilities (weighted / transitive / submodule). Run: node lint.v2census.test.mjs
import { runCensus } from './lib/census.js'
const F = '/Users/alex_quidditch/projects/foundation'
const base = { repoRoot: F, baselineRef: 'af92a878^', scopeDir: 'packages/domains/education-platform', ownerScope: 'schools', deletedSymbols: ['SchoolAuthorizationService'], deletedPaths: [] }
let pass = 0, fail = 0
const check = (n, c) => { if (c) { pass++; console.log('OK  ', n) } else { fail++; console.log('FAIL', n) } }

const direct = await runCensus(base)
check('weightedFanout >= direct scope count', direct.ok && direct.output.weightedFanout >= direct.output.perScope.length)
check('default transitive empty (opt-in)', direct.ok && direct.output.transitive.length === 0)
check('submodules detected by default', direct.ok && direct.output.submodules.some(p => p.startsWith('projects/')))
const noSub = await runCensus({ ...base, includeSubmodules: false })
check('includeSubmodules=false lists no gitlinks', noSub.ok && noSub.output.submodules.length === 0)
const trans = await runCensus({ ...base, transitiveDepth: 1 })
check('transitiveDepth=1 finds importers of consumers', trans.ok && trans.output.transitive.length > 0)
// ADD-010 regression: at this baseline the only product consumer of parseEducationPlatformEnv
// lives in the toprep submodule (app/backend/src/env.ts:5). The TS census cannot see it; the probe must.
const sub = await runCensus({ ...base, ownerScope: undefined, deletedSymbols: ['parseEducationPlatformEnv'] })
const toprep = sub.ok ? sub.output.submoduleScan.find(e => e.path === 'projects/toprep') : undefined
check('submodule probe finds the toprep consumer at the pinned OID', toprep?.status === 'scanned' && toprep.hits.some(h => h.file === 'app/backend/src/env.ts' && h.line === 5))
check('opt-out does not change core digest', direct.ok && noSub.ok && direct.output.outputDigest === noSub.output.outputDigest)
check('opt-in supplements do not change core digest', direct.ok && trans.ok && direct.output.outputDigest === trans.output.outputDigest)

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)