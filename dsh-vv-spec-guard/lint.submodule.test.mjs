// Census submodule probe — hermetic. Run: node lint.submodule.test.mjs
//
// The census materializes a fresh worktree at the baseline, where a submodule is a gitlink
// with no files. Before the probe, a product consumer inside a submodule read as "0
// consumers" — indistinguishable from "no consumer". This test builds a superproject whose
// only consumer of the deleted symbol lives in a submodule and checks that:
//   1. a populated submodule is scanned at its PINNED OID (later submodule commits ignored);
//   2. an unpopulated gitlink is reported NOT SCANNED in coverage;
//   3. includeSubmodules=false says the gitlinks went unscanned;
//   4. the probe never moves outputDigest or perScope.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runCensus } from './lib/census.js'

let pass = 0
let fail = 0
const check = (name, condition, detail) => {
  if (condition) {
    pass++
    console.log('OK  ', name)
  } else {
    fail++
    console.log('FAIL', name, detail === undefined ? '' : JSON.stringify(detail, null, 2))
  }
}

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-census-submodule-'))
const git = (cwd, ...args) => {
  const result = spawnSync('git', ['-c', 'protocol.file.allow=always', '-C', cwd, ...args], { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed in ${cwd}: ${result.stderr}`)
  return result.stdout.trim()
}
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}
const initRepo = (dir) => {
  fs.mkdirSync(dir, { recursive: true })
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'config', 'user.email', 'census@test.invalid')
  git(dir, 'config', 'user.name', 'census test')
  git(dir, 'config', 'commit.gpgsign', 'false')
}

try {
  // Product repo: one production consumer and one test consumer of `retireMe`.
  const product = path.join(ROOT, 'product')
  initRepo(product)
  write(path.join(product, 'src/entry.ts'), "import { retireMe } from '@domains/core'\n\nexport const run = () => retireMe()\n")
  write(path.join(product, 'src/entry.test.ts'), "import { retireMe } from '@domains/core'\nretireMe()\n")
  write(path.join(product, 'src/unrelated.ts'), "export const retireMeNot = 1\n")
  git(product, 'add', '-A')
  git(product, 'commit', '-q', '-m', 'product')
  const pinned = git(product, 'rev-parse', 'HEAD')

  // Superproject: the owner package declares `retireMe`; nothing in it consumes it.
  const superRepo = path.join(ROOT, 'super')
  initRepo(superRepo)
  write(path.join(superRepo, 'packages/core/tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, module: 'esnext', target: 'es2022', moduleResolution: 'bundler' }, include: ['src/**/*.ts'] }))
  write(path.join(superRepo, 'packages/core/src/retire.ts'), 'export function retireMe(): number {\n  return 1\n}\n')
  git(superRepo, 'add', '-A')
  git(superRepo, 'commit', '-q', '-m', 'core')
  git(superRepo, 'submodule', '-q', 'add', product, 'projects/product')
  git(superRepo, 'commit', '-q', '-m', 'add product submodule')
  const baseline = git(superRepo, 'rev-parse', 'HEAD')

  // A later product commit that the superproject does NOT pin must not be scanned.
  const checkout = path.join(superRepo, 'projects/product')
  git(checkout, 'config', 'user.email', 'census@test.invalid')
  git(checkout, 'config', 'user.name', 'census test')
  write(path.join(checkout, 'src/later.ts'), "import { retireMe } from '@domains/core'\nretireMe()\n")
  git(checkout, 'add', '-A')
  git(checkout, 'commit', '-q', '-m', 'unpinned later work')

  const input = { repoRoot: superRepo, baselineRef: baseline, scopeDir: 'packages/core', ownerScope: 'S-PKG-SRC', deletedSymbols: ['retireMe'], deletedPaths: [] }

  // 1. Populated submodule, scanned at the pinned OID.
  const scanned = await runCensus(input)
  check('census ok', scanned.ok, scanned)
  if (scanned.ok) {
    const out = scanned.output
    check('gitlink listed by default', out.submodules.length === 1 && out.submodules[0] === 'projects/product', out.submodules)
    const entry = out.submoduleScan[0]
    check('gitlink carries the pinned OID', entry?.oid === pinned, entry)
    check('populated submodule is scanned', entry?.status === 'scanned', entry)
    const files = (entry?.hits ?? []).map((hit) => `${hit.file}:${hit.line}:${hit.advisory}`).sort()
    check('hits = production + test consumer, word-bounded, pinned OID only', JSON.stringify(files) === JSON.stringify(['src/entry.test.ts:1:true', 'src/entry.test.ts:2:true', 'src/entry.ts:1:false', 'src/entry.ts:3:false']), files)
    check('probe stays out of perScope', out.perScope.length === 0, out.perScope)
    check('coverage names the submodule hits', out.coverage.some((line) => line.includes('projects/product@') && line.includes('text hit(s)')), out.coverage)

    // 3 + 4. Opt-out: same digest, explicit unscanned caveat.
    const optedOut = await runCensus({ ...input, includeSubmodules: false })
    check('opt-out census ok', optedOut.ok, optedOut)
    if (optedOut.ok) {
      check('probe never moves outputDigest', optedOut.output.outputDigest === out.outputDigest)
      check('opt-out lists no gitlinks', optedOut.output.submodules.length === 0 && optedOut.output.submoduleScan.length === 0)
      check('opt-out says gitlinks were NOT scanned', optedOut.output.coverage.some((line) => line.includes('includeSubmodules=false') && line.includes('NOT scanned')), optedOut.output.coverage)
    }
  }

  // 2. Unpopulated gitlink: a clone without --recurse-submodules.
  const bare = path.join(ROOT, 'clone')
  const cloned = spawnSync('git', ['clone', '-q', superRepo, bare], { encoding: 'utf8' })
  check('clone ok', cloned.status === 0, cloned.stderr)
  const unpopulated = await runCensus({ ...input, repoRoot: bare })
  check('unpopulated census ok', unpopulated.ok, unpopulated)
  if (unpopulated.ok) {
    const entry = unpopulated.output.submoduleScan[0]
    check('unpopulated gitlink is reported unpopulated', entry?.status === 'unpopulated' && entry.hits.length === 0, entry)
    check('coverage says NOT SCANNED for the unpopulated gitlink', unpopulated.output.coverage.some((line) => line.includes('projects/product@') && line.includes('NOT SCANNED')), unpopulated.output.coverage)
  }
} finally {
  fs.rmSync(ROOT, { recursive: true, force: true })
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
