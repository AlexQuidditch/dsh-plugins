/**
 * spec_guard_census — host-side consumer census for vv SpecGuard (P1).
 *
 * Contract: schemas/census-contract.json + hive-research/vv-cross-scope-impact-rd.md
 * §14.1/§14.3/§14.5/§20. This file is a HOST tool (git + filesystem + typescript
 * compiler API); the zero-dependency lint.ts verdict engine never calls it. The
 * host computes the census/digest and lint only compares host-supplied values.
 *
 * Pipeline:
 *   1. `git rev-parse --verify <baselineRef>^{commit}` → immutable OID.
 *   2. Materialize a temp git worktree at that OID (`git worktree add --detach`).
 *      The worktree has tracked files only (no node_modules). If the repository's
 *      git dir is not writable (sandboxed/read-only checkout), fall back to an
 *      equivalent ref-pinned materialization via `git archive | tar -x`. Both are
 *      read from the pinned commit; the live working tree is NEVER the source.
 *      `@foundation/*` (and any other pnpm workspace package) resolves through an
 *      INJECTED ts.CompilerHost.resolveModuleNames resolver derived from
 *      pnpm-workspace.yaml globs + each package's package.json exports map. The
 *      live node_modules is never symlinked (it would break ref-pinning).
 *   3. `ts.createProgram` over the worktree package (tsconfig honored,
 *      moduleResolution: bundler). Test/generated files are appended to the root
 *      list so their edges can be reported as advisory (contract round-6 F8).
 *   4. Named import bindings of the deleted/renamed symbols are classified with
 *      the type checker + AST: `import type`/elided type-only refs are
 *      type-import; non-elided value refs are runtime; a parameter/property type
 *      of a DECORATED class with emitDecoratorMetadata is RUNTIME (Nest DI
 *      injects constructor-param type tokens — round-6 F2). Barrel kinds take
 *      precedence over runtime-import by the deleted symbol's declaring-module
 *      path origin (db/schemas → schema-barrel, contracts → contract-barrel).
 *   5. Partition consumers: first segment under src/backend, src/db → S-DB,
 *      src/contracts → S-CONTRACTS, other src/<seg> → S-PKG-<SEG>; the owner
 *      scope is excluded from fan-out; test/generated edges go to `advisory`.
 *   6. Canonical digest = sha256 over canonical JSON (§14.3): code-point sorts,
 *      lexicographic keys, no insignificant whitespace. Ids/display lines are
 *      NOT digested.
 *
 * v1 simplifications (documented, deliberately conservative):
 *   - Namespace imports (`import * as ns`) and `export * from` re-exports are not
 *     census edges; named import/export bindings are. `export *` does not break
 *     when a symbol is removed, and namespace-usage analysis is deferred.
 *   - Target matching is by imported symbol NAME plus (for deletedPaths) the
 *     host-extracted export names. Barrel `export *`/named re-exports are covered
 *     by name matching; a barrel that RENAMES the symbol (`export { X as Y }`) is
 *     not followed, and same-named symbols from unrelated modules are not
 *     disambiguated in v1.
 *   - No cross-process output cache or per-repo lock: each run is hermetic, uses
 *     a unique temp dir, and materializes/compiles from the pinned OID. This
 *     keeps determinism testable (two runs genuinely recompute) and avoids
 *     second-program work (currentRef/stale-impact) that belongs to P4.
 *   - currentRef is accepted but ignored (stale-impact needs a baseline+current
 *     program pair, owned by the execute pre-flight).
 *   - `files`/edges are restricted to the requested scopeDir; cross-package
 *     consumers outside it are not scanned (scopeDir is the package root per
 *     contract so schema/contract barrel consumers ARE visible). scopeDir must
 *     be a package/project directory, not the repo root: the per-scope partition
 *     is defined relative to the package (`src/backend`, `src/db`, ...).
 */
import { spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import ts from 'typescript'

/* -------------------------------------------------------------------------- */
/* Public contract (index.ts imports this exactly)                            */
/* -------------------------------------------------------------------------- */

export interface CensusInput {
  repoRoot: string
  baselineRef: string
  currentRef?: string
  scopeDir: string
  ownerScope?: string
  deletedSymbols: string[]
  deletedPaths: string[]
  renamedSymbols?: { from: string; to: string }[]
  renamedPaths?: { from: string; to: string }[]
  /** Follow-up #4 (v2): opt-in transitive consumer depth (0 = direct-only, default). */
  transitiveDepth?: number
  /**
   * Gitlink (submodule) handling. Default ON: every gitlink at the baseline is listed and,
   * when the submodule is populated in `repoRoot`, text-probed at its pinned OID (see
   * CensusSubmodule). `false` opts out, and the output then says the gitlinks went unscanned.
   */
  includeSubmodules?: boolean
}

export type EdgeKind = 'runtime-import' | 'type-import' | 'schema-barrel' | 'contract-barrel'

export interface CensusEdge {
  id: string
  kind: EdgeKind
  source: string
  target: string
  displayLine?: number
}

export interface CensusScope {
  scope: string
  files: string[]
  edges: CensusEdge[]
  hardCount: number
}

export interface CensusOutput {
  resolvedOid: string
  analyzer: { name: 'typescript'; version: string }
  resolutionStrategy: string
  perScope: CensusScope[]
  advisory: CensusEdge[]
  outputDigest: string
  /**
   * Non-fatal coverage caveats the caller MUST surface rather than swallow. Today: an SFC
   * whose <script> block could not be masked into a TS program still counts as an unscanned
   * file, so a zero-fanout answer is not silently treated as proof of no consumers.
   */
  coverage: string[]
  /** Follow-up #4: edge-weighted fan-out (shared barrels weigh more). Supplementary, not digested. */
  weightedFanout: number
  /** Follow-up #4: opt-in transitive consumer edges (importers of direct consumers). */
  transitive: CensusEdge[]
  /** Gitlink (submodule) paths at the baseline; empty only when includeSubmodules is false. */
  submodules: string[]
  /** Per-gitlink probe result (see CensusSubmodule). Supplementary, not digested. */
  submoduleScan: CensusSubmodule[]
}

/** One fixed-string occurrence of a probed symbol inside a submodule at its pinned OID. */
export interface CensusSubmoduleHit {
  /** Path relative to the submodule root. */
  file: string
  line: number
  symbol: string
  /** Test or generated file (same rule as the TS census advisory partition). */
  advisory: boolean
}

/**
 * A gitlink at the census baseline. The census worktree never populates submodules, so the
 * TS program cannot see their files: without this probe a product consumer reads as "0
 * consumers" when it was simply not scanned. The probe is a word-bounded fixed-string
 * `git grep` at the pinned OID — text evidence, not a typed edge. It is reported next to
 * perScope, never merged into it, and never digested.
 *
 *   scanned      grep ran at `oid` (hits may be empty)
 *   unpopulated  the submodule has no checkout under repoRoot — NOT scanned
 *   oid-missing  the checkout exists but lacks the pinned commit (fetch it) — NOT scanned
 *   not-probed   no symbol to probe (e.g. deletedPaths with no resolvable exports)
 *   grep-failed  git grep exited with an error — NOT scanned
 */
export interface CensusSubmodule {
  path: string
  oid: string
  status: 'scanned' | 'unpopulated' | 'oid-missing' | 'not-probed' | 'grep-failed'
  hits: CensusSubmoduleHit[]
  /** Hits were capped at SUBMODULE_HIT_CAP. */
  truncated: boolean
}

export type CensusResult = { ok: true; output: CensusOutput } | { ok: false; rule: string; message: string }

/* -------------------------------------------------------------------------- */
/* Constants                                                                  */
/* -------------------------------------------------------------------------- */

const SCHEMA_VERSION = 2
/**
 * Version 2: Vue SFC consumers are census-visible. `single-file-component` records that the
 * program includes .vue files whose <script> block was masked into TS positions, and that
 * src/frontend partitions into area+feature scopes. It is part of the digest, so a v1 census
 * and a v2 census of the same OID can never be mistaken for each other.
 */
const RESOLUTION_STRATEGY = 'injected-resolver+single-file-component'
const TEMP_PREFIX = 'dsh-spec-census-'
/** Upper bound on reported probe hits per submodule; the rest is flagged `truncated`. */
const SUBMODULE_HIT_CAP = 200
/** Source files the census compiles: TS family plus Vue SFCs (masked to their <script>). */
const SOURCE_FILE_RE = /\.(?:ts|tsx|vue)$/
const HARD_EDGE_KINDS: ReadonlySet<EdgeKind> = new Set([
  'runtime-import',
  'type-import',
  'schema-barrel',
  'contract-barrel',
])

/** Follow-up #4 (v2): shared-surface barrels weigh more than local imports for fan-out. */
const EDGE_WEIGHTS: Record<EdgeKind, number> = {
  'runtime-import': 1,
  'type-import': 1,
  'schema-barrel': 2,
  'contract-barrel': 2,
}

/** Typed failure carrying a lint-facing rule name (census-ref-unreachable, ...). */
class CensusFailure extends Error {
  constructor(
    readonly rule: string,
    message: string,
  ) {
    super(message)
    this.name = 'CensusFailure'
  }
}

/* -------------------------------------------------------------------------- */
/* Entry point                                                                */
/* -------------------------------------------------------------------------- */

export async function runCensus(input: CensusInput): Promise<CensusResult> {
  let cleanup: (() => Promise<void>) | undefined
  try {
    if (!input || typeof input.repoRoot !== 'string' || input.repoRoot.trim() === '') {
      throw new CensusFailure('census-invalid-input', 'repoRoot is required and must be a non-empty string')
    }
    if (typeof input.baselineRef !== 'string' || input.baselineRef.trim() === '') {
      throw new CensusFailure('census-invalid-input', 'baselineRef is required and must be a non-empty string')
    }
    const repoRoot = path.resolve(input.repoRoot)
    if (!isDirectory(repoRoot)) {
      throw new CensusFailure('census-repo-not-found', `repoRoot does not exist or is not a directory: ${repoRoot}`)
    }
    const normalizedInput = normalizeInput(input)
    const scopeDir = normalizeRepoRelative(repoRoot, normalizedInput.scopeDir, 'scopeDir')
    const materialized = await materializeBaseline(repoRoot, normalizedInput.baselineRef)
    cleanup = materialized.cleanup
    const output = runCensusAnalysis(materialized.root, scopeDir, materialized.oid, normalizedInput)
    return { ok: true, output }
  } catch (error) {
    if (error instanceof CensusFailure) return { ok: false, rule: error.rule, message: error.message }
    return {
      ok: false,
      rule: 'census-internal-error',
      message: error instanceof Error ? (error.stack ?? error.message) : String(error),
    }
  } finally {
    if (cleanup) {
      try {
        await cleanup()
      } catch (error) {
        // Cleanup is best-effort by definition; never mask the census result.
        process.stderr.write(`[spec_guard_census] worktree cleanup failed: ${errorText(error)}\n`)
      }
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Input normalization                                                        */
/* -------------------------------------------------------------------------- */

function normalizeInput(input: CensusInput): CensusInput {
  return {
    ...input,
    repoRoot: path.resolve(input.repoRoot),
    baselineRef: input.baselineRef.trim(),
    scopeDir: input.scopeDir.trim(),
    ownerScope: typeof input.ownerScope === 'string' ? input.ownerScope.trim() : undefined,
    deletedSymbols: uniqueSorted((input.deletedSymbols ?? []).map((symbol) => symbol.trim()).filter(Boolean)),
    deletedPaths: uniqueSorted((input.deletedPaths ?? []).map((entry) => entry.trim()).filter(Boolean)),
    renamedSymbols: (input.renamedSymbols ?? [])
      .map((pair) => ({ from: pair.from?.trim() ?? '', to: pair.to?.trim() ?? '' }))
      .filter((pair) => pair.from !== ''),
    renamedPaths: (input.renamedPaths ?? []).map((pair) => ({ from: pair.from?.trim() ?? '', to: pair.to?.trim() ?? '' })).filter((pair) => pair.from !== ''),
  }
}

/* -------------------------------------------------------------------------- */
/* Git + worktree lifecycle (contract §14.5 F10, round-6 F1)                  */
/* -------------------------------------------------------------------------- */

interface MaterializedBaseline {
  oid: string
  root: string
  cleanup: () => Promise<void>
}

async function materializeBaseline(repoRoot: string, baselineRef: string): Promise<MaterializedBaseline> {
  // Resolve relative revs (af92a878^) to an immutable commit OID FIRST.
  const revParse = execGit(repoRoot, ['rev-parse', '--verify', `${baselineRef.trim()}^{commit}`])
  const oid = revParse.status === 0 ? revParse.stdout.trim() : ''
  if (!/^[0-9a-f]{40}$/i.test(oid)) {
    throw new CensusFailure(
      'census-ref-unreachable',
      `git rev-parse ${baselineRef} did not yield a commit OID: ${revParse.stderr.trim() || 'unknown revision'}`,
    )
  }

  const parent = fs.mkdtempSync(path.join(os.tmpdir(), TEMP_PREFIX))
  const root = path.join(parent, 'tree')
  let worktreeRegistered = false

  const cleanup = async (): Promise<void> => {
    const warnings: string[] = []
    if (worktreeRegistered) {
      const removed = execGit(repoRoot, ['worktree', 'remove', '--force', root])
      if (removed.status !== 0) warnings.push(`worktree remove: ${removed.stderr.trim() || removed.status}`)
    }
    // Always prune: a partially-registered worktree must never be left behind.
    const pruned = execGit(repoRoot, ['worktree', 'prune'])
    if (worktreeRegistered && pruned.status !== 0) warnings.push(`worktree prune: ${pruned.stderr.trim() || pruned.status}`)
    try {
      fs.rmSync(parent, { recursive: true, force: true })
    } catch (error) {
      warnings.push(`temp dir remove: ${errorText(error)}`)
    }
    if (warnings.length > 0) process.stderr.write(`[spec_guard_census] worktree cleanup warnings: ${warnings.join(' | ')}\n`)
  }

  // Preferred path: a real detached worktree at the pinned OID.
  const added = execGit(repoRoot, ['worktree', 'add', '--detach', root, oid])
  if (added.status === 0) {
    worktreeRegistered = true
    return { oid, root, cleanup }
  }

  // Fallback for read-only/sandboxed checkouts whose .git dir cannot be written.
  // `git archive` reads the SAME pinned commit and materializes tracked files
  // only — still ref-pinned, never the live working tree.
  try {
    await archiveInto(repoRoot, oid, root)
  } catch (archiveError) {
    await cleanup()
    throw new CensusFailure(
      'census-materialization-failed',
      `git worktree add failed (${added.stderr.trim() || `exit ${added.status}`}); git archive fallback failed: ${errorText(archiveError)}`,
    )
  }
  return { oid, root, cleanup }
}

function execGit(cwd: string, args: string[]): { status: number; stdout: string; stderr: string } {
  const result = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
  if (result.error) return { status: 1, stdout: '', stderr: result.error.message }
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

function archiveInto(repoRoot: string, oid: string, destination: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    fs.mkdirSync(destination, { recursive: true })
    const gitProcess = spawn('git', ['-C', repoRoot, 'archive', '--format=tar', oid], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const tarProcess = spawn('tar', ['-x', '-C', destination], { stdio: ['pipe', 'ignore', 'pipe'] })
    let stderr = ''
    gitProcess.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    tarProcess.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    const gitExit = new Promise<number>((res, rej) => {
      gitProcess.on('error', rej)
      gitProcess.on('close', (code) => res(code ?? 1))
    })
    const tarExit = new Promise<number>((res, rej) => {
      tarProcess.on('error', rej)
      tarProcess.on('close', (code) => res(code ?? 1))
    })
    const stream = pipeline(gitProcess.stdout, tarProcess.stdin).catch(() => {
      // Exit codes below carry the actionable error; the stream error is expected
      // when git archive fails before writing.
    })
    void stream.then(async () => {
      try {
        const [gitCode, tarCode] = await Promise.all([gitExit, tarExit])
        if (gitCode !== 0 || tarCode !== 0) {
          reject(new Error(`git archive/tar exited ${gitCode}/${tarCode}: ${stderr.trim().slice(0, 1000)}`))
          return
        }
        resolve()
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  })
}

/* -------------------------------------------------------------------------- */
/* Analysis                                                                   */
/* -------------------------------------------------------------------------- */

interface TargetInfo {
  name: string
  /** Repo-relative file that declared (or, for deletedPaths, exported) the symbol. */
  originFile?: string
}

interface RawEdge {
  source: string
  target: string
  kind: EdgeKind
  displayLine: number
}

function runCensusAnalysis(worktreeRoot: string, scopeDir: string, oid: string, input: CensusInput): CensusOutput {
  const scopeDirAbs = path.join(worktreeRoot, scopeDir)
  if (!isDirectory(scopeDirAbs)) {
    throw new CensusFailure('census-scope-unresolvable', `scopeDir does not resolve at ${oid}: ${scopeDir}`)
  }

  const deletedPaths = resolveDeclaredPaths(worktreeRoot, input.deletedPaths, 'deletedPaths')
  const renamedFromPaths = resolveDeclaredPaths(worktreeRoot, (input.renamedPaths ?? []).map((pair) => pair.from), 'renamedPaths.from')

  const context = loadProgramContext(worktreeRoot, scopeDir)
  // Deleted/renamed-from paths must be part of the program even when the local
  // tsconfig excludes them (contract: host extracts path exports via TS API).
  const rootNames = new Set<string>(context.rootNames)
  for (const relPath of [...deletedPaths, ...renamedFromPaths]) {
    const absolute = path.join(worktreeRoot, relPath)
    if (SOURCE_FILE_RE.test(absolute)) rootNames.add(absolute)
  }

  const packages = collectWorkspacePackages(worktreeRoot)
  const resolver = createInjectedResolver(worktreeRoot, packages)
  const host = createInjectedHost(context.options, resolver)
  // allowNonTsExtensions is not in the public CompilerOptions typings, but it is the only
  // supported switch that keeps a `.vue` root in the program (without it TS drops the file
  // silently and the census under-reports consumers).
  const options = { ...context.options, allowNonTsExtensions: true } as ts.CompilerOptions
  const program = ts.createProgram({ rootNames: [...rootNames].sort(codePointCompare), options, host })
  const checker = program.getTypeChecker()

  const targets = collectTargets(program, checker, worktreeRoot, scopeDir, input, deletedPaths, renamedFromPaths)
  const emitDecoratorMetadata = context.options.emitDecoratorMetadata === true
  const rawEdges = collectConsumerEdges(program, checker, worktreeRoot, scopeDir, targets, emitDecoratorMetadata)

  const ownerScopes = resolveOwnerScopes(input, targets, scopeDir)
  const ownerKeys = new Set(ownerScopes.map(normalizeScopeKey))
  const effectiveOwnerScope = input.ownerScope ?? ownerScopes.join(',')

  const perScopeGroups = new Map<string, Map<string, RawEdge>>()
  const advisory = new Map<string, RawEdge>()
  for (const edge of rawEdges) {
    if (isTestOrGeneratedFile(edge.source)) {
      recordEdge(advisory, edge)
      continue
    }
    const scope = scopeForFile(edge.source, scopeDir)
    if (!scope) continue
    if (ownerKeys.has(normalizeScopeKey(scope))) continue // owner scope excluded from fan-out
    let group = perScopeGroups.get(scope)
    if (!group) {
      group = new Map<string, RawEdge>()
      perScopeGroups.set(scope, group)
    }
    recordEdge(group, edge)
  }

  let counter = 0
  const nextId = (): string => `E-${String(++counter).padStart(3, '0')}`

  const perScope: CensusScope[] = [...perScopeGroups.keys()].sort(codePointCompare).map((scope) => {
    const group = perScopeGroups.get(scope) as Map<string, RawEdge>
    const sorted = [...group.values()].sort(compareRawEdges)
    const edges: CensusEdge[] = sorted.map((edge) => ({
      id: nextId(),
      kind: edge.kind,
      source: edge.source,
      target: edge.target,
      displayLine: edge.displayLine,
    }))
    const files = uniqueSorted(edges.map((edge) => edge.source))
    return { scope, files, edges, hardCount: edges.filter((edge) => HARD_EDGE_KINDS.has(edge.kind)).length }
  })

  const advisoryEdges: CensusEdge[] = [...advisory.values()].sort(compareRawEdges).map((edge) => ({
    id: nextId(),
    kind: edge.kind,
    source: edge.source,
    target: edge.target,
    displayLine: edge.displayLine,
  }))

  const digestPayload = {
    schemaVersion: SCHEMA_VERSION,
    analyzer: { name: 'typescript' as const, version: ts.version },
    resolutionStrategy: RESOLUTION_STRATEGY,
    resolvedOid: oid,
    scopeDir,
    ownerScope: effectiveOwnerScope,
    sortedDeletedSymbols: uniqueSorted(input.deletedSymbols),
    sortedDeletedPaths: uniqueSorted(input.deletedPaths),
    sortedRenamedPairs: sortRenamedPairs([...(input.renamedSymbols ?? []), ...(input.renamedPaths ?? [])]),
    perScope: perScope.map((scope) => ({
      scope: scope.scope,
      files: scope.files,
      // id/displayLine are display-only and NEVER digested (line shifts are not drift).
      edges: scope.edges
        .map((edge) => ({ kind: edge.kind, source: edge.source, target: edge.target }))
        .sort(compareDigestEdges),
    })),
  }

  // Follow-up #4 (v2): supplementary analyses (not digested; core direct-edge digest unchanged).
  const weightedFanout = perScope.reduce(
    (sum, scope) => sum + scope.edges.reduce((s, edge) => s + (EDGE_WEIGHTS[edge.kind] ?? 1), 0),
    0,
  )
  const consumerFiles = uniqueSorted(perScope.flatMap((scope) => scope.files))
  const transitive = (input.transitiveDepth ?? 0) > 0
    ? collectTransitiveEdges(program, worktreeRoot, scopeDir, consumerFiles, input.transitiveDepth ?? 1)
    : []
  const gitlinks = input.includeSubmodules === false ? [] : detectSubmodules(input.repoRoot, oid)
  const probeSymbols = uniqueSorted([...targets.keys()])
  const submoduleScan = gitlinks.map((gitlink) => scanSubmodule(input.repoRoot, gitlink, probeSymbols))

  return {
    resolvedOid: oid,
    analyzer: { name: 'typescript', version: ts.version },
    resolutionStrategy: RESOLUTION_STRATEGY,
    perScope,
    advisory: advisoryEdges,
    outputDigest: sha256Hex(canonicalJson(digestPayload)),
    coverage: [
      ...describeCoverage(program, [...rootNames]),
      ...describeSubmoduleCoverage(submoduleScan, probeSymbols, input.includeSubmodules === false),
    ],
    weightedFanout,
    transitive,
    submodules: gitlinks.map((gitlink) => gitlink.path),
    submoduleScan,
  }
}

/**
 * Report what the program did NOT cover, so a zero consumer count is never mistaken for
 * proof. Only SFC roots can silently drop out (a `<script>`-less or unterminated file); TS
 * files are either in the program or reported as a resolve failure the caller already sees.
 */
function describeCoverage(program: ts.Program, declaredRoots: string[]): string[] {
  const loaded = new Set(program.getSourceFiles().map((file) => path.resolve(file.fileName)))
  const sfcRoots = declaredRoots.filter((root) => root.endsWith('.vue'))
  if (sfcRoots.length === 0) return []
  const unloaded = sfcRoots.filter((root) => !loaded.has(path.resolve(root)))
  if (unloaded.length === 0) return [`single-file-component: ${sfcRoots.length} .vue roots compiled (script block masked, template ignored)`]
  return [
    `single-file-component: ${sfcRoots.length - unloaded.length}/${sfcRoots.length} .vue roots compiled`,
    `unscanned .vue roots (no usable <script> block): ${unloaded.length} — a zero count for these files is NOT evidence of no consumer`,
  ]
}

/** Follow-up #4: bounded transitive pass — files that import a direct consumer file. */
function collectTransitiveEdges(
  program: ts.Program,
  worktreeRoot: string,
  scopeDir: string,
  consumerFiles: string[],
  depth: number,
): CensusEdge[] {
  const seen = new Set<string>(consumerFiles)
  let frontier = new Set<string>(consumerFiles)
  const edges: CensusEdge[] = []
  let counter = 0
  const toRel = (absolute: string): string => path.relative(worktreeRoot, absolute).replace(/\\/g, '/')
  for (let level = 0; level < depth; level += 1) {
    const nextFrontier = new Set<string>()
    for (const sourceFile of program.getSourceFiles()) {
      const sourceRel = toRel(sourceFile.fileName)
      if (!sourceRel.startsWith(scopeDir) || isTestOrGeneratedFile(sourceRel)) continue
      if (seen.has(sourceRel)) continue
      let importsConsumer = false
      const visit = (node: ts.Node): void => {
        if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
          const resolved = resolveModuleFile(worktreeRoot, scopeDir, sourceFile.fileName, node.moduleSpecifier.text)
          if (resolved !== undefined && frontier.has(toRel(resolved))) importsConsumer = true
        }
        ts.forEachChild(node, visit)
      }
      visit(sourceFile)
      if (importsConsumer) {
        counter += 1
        edges.push({ id: `TR-${String(counter).padStart(3, '0')}`, kind: 'runtime-import', source: sourceRel, target: 'transitive-consumer' })
        nextFrontier.add(sourceRel)
        seen.add(sourceRel)
      }
    }
    if (nextFrontier.size === 0) break
    frontier = nextFrontier
  }
  return edges
}

/** Resolve a relative import specifier to a file under the worktree (best-effort). */
function resolveModuleFile(worktreeRoot: string, scopeDir: string, fromFile: string, specifier: string): string | undefined {
  if (!specifier.startsWith('.')) return undefined
  const base = path.resolve(path.dirname(fromFile), specifier)
  const candidates = [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]
  for (const candidate of candidates) {
    if (candidate.startsWith(path.join(worktreeRoot, scopeDir)) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate
    }
  }
  return undefined
}

interface Gitlink {
  path: string
  oid: string
}

/** Detect gitlink (submodule) entries at the ref via git ls-tree: mode 160000, the pinned OID. */
function detectSubmodules(repoRoot: string, oid: string): Gitlink[] {
  const result = spawnSync('git', ['-C', repoRoot, 'ls-tree', '-r', oid], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (result.status !== 0 || typeof result.stdout !== 'string') return []
  const gitlinks: Gitlink[] = []
  for (const line of result.stdout.split('\n')) {
    // format: <mode> <type> <sha>\t<path>
    if (!line.startsWith('160000 ')) continue
    const tab = line.indexOf('\t')
    if (tab < 0) continue
    const [, , sha] = line.slice(0, tab).split(' ')
    gitlinks.push({ path: line.slice(tab + 1).trim(), oid: sha ?? '' })
  }
  return gitlinks.sort((a, b) => codePointCompare(a.path, b.path))
}

/**
 * Probe one gitlink: is the submodule checked out under repoRoot, does its clone hold the
 * pinned OID, and where do the probe symbols occur at that OID. The grep runs against the
 * pinned commit, not the submodule's working tree, so the answer is baseline-true and
 * independent of whatever branch or WIP the checkout currently carries.
 */
function scanSubmodule(repoRoot: string, gitlink: Gitlink, symbols: string[]): CensusSubmodule {
  const empty = (status: CensusSubmodule['status']): CensusSubmodule => ({ ...gitlink, status, hits: [], truncated: false })
  const absolute = path.join(repoRoot, gitlink.path)
  if (!isPopulatedSubmodule(absolute)) return empty('unpopulated')
  if (execGit(absolute, ['cat-file', '-e', `${gitlink.oid}^{commit}`]).status !== 0) return empty('oid-missing')
  if (symbols.length === 0) return empty('not-probed')

  const patterns = symbols.flatMap((symbol) => ['-e', symbol])
  const grep = execGit(absolute, ['grep', '-n', '-I', '-w', '-F', ...patterns, gitlink.oid, '--'])
  // git grep: 0 = matches, 1 = no match, anything else = error.
  if (grep.status === 1) return empty('scanned')
  if (grep.status !== 0) return empty('grep-failed')

  const matchers = symbols.map((symbol) => ({ symbol, re: new RegExp(`(?<![\\w$])${escapeRegExp(symbol)}(?![\\w$])`) }))
  const prefix = `${gitlink.oid}:`
  const hits: CensusSubmoduleHit[] = []
  let truncated = false
  for (const line of grep.stdout.split('\n')) {
    if (!line.startsWith(prefix)) continue
    const match = /^(.+?):(\d+):(.*)$/.exec(line.slice(prefix.length))
    if (!match) continue
    const [, file, lineNumber, text] = match
    for (const { symbol, re } of matchers) {
      if (!re.test(text)) continue
      if (hits.length >= SUBMODULE_HIT_CAP) {
        truncated = true
        break
      }
      hits.push({ file, line: Number(lineNumber), symbol, advisory: isTestOrGeneratedFile(file) })
    }
    if (truncated) break
  }
  return { ...gitlink, status: 'scanned', hits, truncated }
}

/**
 * A submodule is populated when its directory is the top level of its own git checkout. An
 * unpopulated gitlink is an empty directory (or missing), and `git -C` there resolves to the
 * superproject instead.
 */
function isPopulatedSubmodule(absolute: string): boolean {
  if (!fs.existsSync(absolute) || !fs.statSync(absolute).isDirectory()) return false
  const top = execGit(absolute, ['rev-parse', '--show-toplevel'])
  if (top.status !== 0) return false
  try {
    return fs.realpathSync(top.stdout.trim()) === fs.realpathSync(absolute)
  } catch {
    return false
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Coverage lines for gitlinks. The census edge set (perScope) never includes submodule files,
 * so every gitlink gets a line that says either what the text probe found or that it was NOT
 * scanned — a zero for an unscanned submodule must never read as "no consumer".
 */
function describeSubmoduleCoverage(scan: CensusSubmodule[], symbols: string[], optedOut: boolean): string[] {
  if (optedOut) return ['submodules: detection disabled (includeSubmodules=false) — gitlinks were NOT scanned; a zero count is NOT evidence of no consumer in a submodule']
  if (scan.length === 0) return []
  const lines = [
    `submodules: ${scan.length} gitlink(s); perScope and outputDigest exclude them. Probe = word-bounded fixed-string git grep for ${symbols.length} symbol(s) at each pinned OID (deleted-path import specifiers are not probed)`,
  ]
  for (const entry of scan) {
    const at = `${entry.path}@${entry.oid.slice(0, 12)}`
    switch (entry.status) {
      case 'scanned': {
        if (entry.hits.length === 0) {
          lines.push(`submodule ${at}: scanned, no occurrence of the probed symbols`)
          break
        }
        const files = new Set(entry.hits.map((hit) => hit.file)).size
        const production = entry.hits.filter((hit) => !hit.advisory).length
        lines.push(
          `submodule ${at}: ${entry.hits.length}${entry.truncated ? '+' : ''} text hit(s) in ${files} file(s) (${production} production) — product consumers OUTSIDE perScope; record them as grep-verified (submodule) edges`,
        )
        break
      }
      case 'unpopulated':
        lines.push(`submodule ${at}: NOT SCANNED (not checked out under the repo root; run git submodule update --init ${entry.path}) — a zero count is NOT evidence of no consumer`)
        break
      case 'oid-missing':
        lines.push(`submodule ${at}: NOT SCANNED (pinned commit absent from the submodule clone; fetch it) — a zero count is NOT evidence of no consumer`)
        break
      case 'not-probed':
        lines.push(`submodule ${at}: NOT PROBED (no symbol to search for) — grep the deleted-path specifiers by hand`)
        break
      case 'grep-failed':
        lines.push(`submodule ${at}: NOT SCANNED (git grep failed) — a zero count is NOT evidence of no consumer`)
        break
    }
  }
  return lines
}

function resolveDeclaredPaths(worktreeRoot: string, declared: string[], label: string): string[] {
  const resolved: string[] = []
  for (const entry of declared) {
    const normalized = entry.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
    if (normalized === '' || normalized.split('/').includes('..') || path.isAbsolute(normalized)) {
      throw new CensusFailure('census-path-unresolvable', `${label} entry does not resolve under the repo root: ${entry}`)
    }
    const absolute = path.join(worktreeRoot, normalized)
    if (!fs.existsSync(absolute)) {
      throw new CensusFailure('census-path-unresolvable', `${label} entry does not exist at the pinned baseline: ${normalized}`)
    }
    resolved.push(normalized)
  }
  return uniqueSorted(resolved)
}

/* -------------------------------------------------------------------------- */
/* Program construction + injected workspace resolver (round-6 F1)            */
/* -------------------------------------------------------------------------- */

interface ProgramContext {
  rootNames: string[]
  options: ts.CompilerOptions
}

/**
 * Vue SFC support (foundation has 342 .vue files, 281 under src/frontend). A tsconfig may
 * list `src/**\/*.vue` in `include`, but `ts.createProgram` drops those roots silently —
 * the extension is unknown to TS. So the census used to report "no consumer" for a symbol
 * that a component import-gated, and the executor had to patch the gap by hand-grepping.
 *
 * These declarations teach the config parser about `.vue` (so `include`/`exclude` are
 * honored, including the generated-directory exclusions) and then mask each SFC down to
 * its `<script>` block, preserving line numbers, so the AST positions the checker sees are
 * the real file lines.
 */
const VUE_FILE_EXTENSIONS: readonly ts.FileExtensionInfo[] = [
  { extension: '.vue', isMixedContent: true, scriptKind: ts.ScriptKind.Deferred },
]

const SCRIPT_OPEN_RE = /^[ \t]*<script\b/
const SCRIPT_CLOSE_RE = /^[ \t]*<\/script>/

/**
 * Blank everything outside the `<script>` block(s), keeping the line count identical so
 * every position stays a true file position. Template markup is not TS; masking it rather
 * than deleting it is what keeps the import line numbers trustworthy in diagnostics and
 * edge records.
 */
function maskSingleFileComponent(text: string): { masked: string; hasScript: boolean } {
  const lines = text.split('\n')
  let inScript = false
  let hasScript = false
  let sawClose = false
  const out = lines.map((line) => {
    if (!inScript && SCRIPT_OPEN_RE.test(line)) {
      inScript = true
      hasScript = true
      sawClose = false
      return ''
    }
    if (inScript && SCRIPT_CLOSE_RE.test(line)) {
      inScript = false
      sawClose = true
      return ''
    }
    return inScript ? line : ''
  })
  // An unterminated <script> would swallow the rest of the file and silently attribute
  // template text as code, so it is treated as "no usable script" instead.
  if (inScript && !sawClose) return { masked: '', hasScript: false }
  return { masked: out.join('\n'), hasScript }
}

function loadProgramContext(worktreeRoot: string, scopeDir: string): ProgramContext {
  const scopeAbs = path.join(worktreeRoot, scopeDir)
  const configPath = path.join(scopeAbs, 'tsconfig.json')
  let rootNames: string[] = []
  let options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2023,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    skipLibCheck: true,
    esModuleInterop: true,
    noEmit: true,
  }

  if (isFile(configPath)) {
    const read = ts.readConfigFile(configPath, ts.sys.readFile)
    if (!read.error) {
      const parsed = ts.parseJsonConfigFileContent(
        read.config,
        ts.sys,
        path.dirname(configPath),
        undefined,
        configPath,
        undefined,
        VUE_FILE_EXTENSIONS,
      )
      if (parsed.fileNames.length > 0) {
        rootNames = parsed.fileNames.map((file) => path.resolve(file))
        options = { ...parsed.options, noEmit: true }
      }
    }
  }
  if (rootNames.length === 0) rootNames = discoverSourceFiles(scopeAbs)
  options.noEmit = true
  if (options.moduleResolution === undefined) options.moduleResolution = ts.ModuleResolutionKind.Bundler

  // Contract round-6 F8: tests are excluded from the domain tsconfig, so append
  // them to the root list explicitly to report advisory edges.
  const roots = new Set(rootNames)
  for (const file of discoverAdvisoryFiles(scopeAbs)) roots.add(file)
  return { rootNames: [...roots].sort(codePointCompare), options }
}

function discoverSourceFiles(root: string): string[] {
  const files: string[] = []
  const walk = (directory: string): void => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') continue
      const absolute = path.join(directory, entry.name)
      if (entry.isDirectory()) walk(absolute)
      else if (SOURCE_FILE_RE.test(entry.name)) files.push(absolute)
    }
  }
  walk(root)
  return files.sort(codePointCompare)
}

function discoverAdvisoryFiles(root: string): string[] {
  const files: string[] = []
  const walk = (directory: string): void => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') continue
      const absolute = path.join(directory, entry.name)
      if (entry.isDirectory()) walk(absolute)
      else if (SOURCE_FILE_RE.test(entry.name)) {
        const relative = toPosixPath(path.relative(root, absolute))
        if (isTestOrGeneratedFile(relative)) files.push(absolute)
      }
    }
  }
  walk(root)
  return files.sort(codePointCompare)
}

interface WorkspacePackageInfo {
  name: string
  /** Repo-relative package directory (posix separators). */
  dir: string
  exportsField: unknown
  types?: string
  main?: string
}

/** pnpm-workspace.yaml globs + package.json exports do the @foundation/* mapping. */
function collectWorkspacePackages(worktreeRoot: string): Map<string, WorkspacePackageInfo> {
  const packages = new Map<string, WorkspacePackageInfo>()
  let globs: string[] = []
  const workspaceFile = path.join(worktreeRoot, 'pnpm-workspace.yaml')
  if (isFile(workspaceFile)) {
    try {
      globs = parseWorkspaceGlobs(fs.readFileSync(workspaceFile, 'utf8'))
    } catch {
      globs = []
    }
  }
  if (globs.length === 0) globs = ['packages/platform/*']
  const directories = new Set<string>()
  for (const glob of globs) {
    for (const directory of expandWorkspaceGlob(worktreeRoot, glob)) directories.add(directory)
  }
  for (const directory of [...directories].sort(codePointCompare)) {
    const manifestPath = path.join(worktreeRoot, directory, 'package.json')
    if (!isFile(manifestPath)) continue
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Record<string, unknown>
      if (typeof manifest.name !== 'string' || manifest.name === '' || packages.has(manifest.name)) continue
      packages.set(manifest.name, {
        name: manifest.name,
        dir: directory,
        exportsField: manifest.exports,
        types: typeof manifest.types === 'string' ? manifest.types : undefined,
        main: typeof manifest.main === 'string' ? manifest.main : undefined,
      })
    } catch {
      // Malformed manifest: resolution simply falls back for that package.
    }
  }
  return packages
}

function parseWorkspaceGlobs(yamlText: string): string[] {
  const globs: string[] = []
  let inPackages = false
  for (const line of yamlText.split(/\r?\n/)) {
    if (/^packages\s*:\s*$/.test(line)) {
      inPackages = true
      continue
    }
    if (!inPackages) continue
    if (line.trim() === '' || /^\s*#/.test(line)) continue
    const entry = /^\s*-\s*(?:"([^"]+)"|'([^']+)'|([^#'"]+?))\s*(?:#.*)?$/.exec(line)
    if (entry) {
      const value = (entry[1] ?? entry[2] ?? entry[3] ?? '').trim()
      if (value !== '') globs.push(value)
      continue
    }
    if (/^\S/.test(line)) inPackages = false
  }
  return globs
}

function expandWorkspaceGlob(worktreeRoot: string, glob: string): string[] {
  const segments = glob.replace(/\\/g, '/').split('/').filter((segment) => segment !== '' && segment !== '.')
  if (segments.some((segment) => segment.includes('**'))) return [] // v1: no recursive workspace globs
  const out: string[] = []
  const walk = (index: number, relative: string): void => {
    if (index >= segments.length) {
      if (relative !== '') out.push(relative)
      return
    }
    const segment = segments[index]
    if (segment === '*') {
      let entries: fs.Dirent[]
      try {
        entries = fs.readdirSync(path.join(worktreeRoot, relative), { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries.sort((left, right) => codePointCompare(left.name, right.name))) {
        if (!entry.isDirectory()) continue
        walk(index + 1, relative === '' ? entry.name : `${relative}/${entry.name}`)
      }
      return
    }
    walk(index + 1, relative === '' ? segment : `${relative}/${segment}`)
  }
  walk(0, '')
  return out
}

function pickExportTarget(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    for (const entry of value) {
      const target = pickExportTarget(entry)
      if (target) return target
    }
    return undefined
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    for (const key of ['types', 'import', 'default', 'require', 'node']) {
      if (key in record) {
        const target = pickExportTarget(record[key])
        if (target) return target
      }
    }
  }
  return undefined
}

function lookupWorkspaceExport(pkg: WorkspacePackageInfo, subpath: string): string | undefined {
  const field = pkg.exportsField
  if (field === undefined || field === null) return undefined
  if (typeof field === 'string') return subpath === '.' ? field : undefined
  if (Array.isArray(field)) return subpath === '.' ? pickExportTarget(field) : undefined
  if (typeof field !== 'object') return undefined

  const map = field as Record<string, unknown>
  if (subpath in map) return pickExportTarget(map[subpath])
  for (const [key, value] of Object.entries(map)) {
    if (!key.endsWith('/*')) continue
    const prefix = key.slice(0, -1)
    if (!subpath.startsWith(prefix)) continue
    const patternTarget = pickExportTarget(value)
    if (typeof patternTarget === 'string' && patternTarget.includes('*')) {
      return patternTarget.replace(/\*/g, subpath.slice(prefix.length))
    }
  }
  if (subpath === '.') return pickExportTarget(field)
  return undefined
}

type ModuleResolver = (specifier: string, containingFile: string) => string | null

function createInjectedResolver(worktreeRoot: string, packages: Map<string, WorkspacePackageInfo>): ModuleResolver {
  return (specifier, containingFile) => {
    if (specifier.startsWith('.') || path.isAbsolute(specifier)) {
      const base = path.isAbsolute(specifier) ? specifier : path.resolve(path.dirname(containingFile), specifier)
      return resolveTsModulePath(base)
    }
    let matchName = ''
    for (const name of packages.keys()) {
      if ((specifier === name || specifier.startsWith(`${name}/`)) && name.length > matchName.length) matchName = name
    }
    if (matchName === '') return null
    const pkg = packages.get(matchName) as WorkspacePackageInfo
    const subpath = specifier === matchName ? '.' : `.${specifier.slice(matchName.length)}`
    const packageRoot = path.resolve(worktreeRoot, pkg.dir)

    const exportTarget = lookupWorkspaceExport(pkg, subpath)
    if (exportTarget) {
      const resolved = resolveTsModulePath(path.resolve(packageRoot, exportTarget))
      if (resolved && isInside(worktreeRoot, resolved)) return resolved
    }
    if (subpath === '.') {
      for (const candidate of [pkg.types, pkg.main, './src/index.ts', './index.ts']) {
        if (!candidate) continue
        const resolved = resolveTsModulePath(path.resolve(packageRoot, candidate))
        if (resolved && isInside(worktreeRoot, resolved)) return resolved
      }
      return null
    }
    const direct = resolveTsModulePath(path.resolve(packageRoot, subpath.slice(2)))
    return direct && isInside(worktreeRoot, direct) ? direct : null
  }
}

function resolveTsModulePath(base: string): string | null {
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.d.ts`,
    `${base}.vue`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.tsx'),
    path.join(base, 'index.d.ts'),
    path.join(base, 'index.vue'),
  ]
  for (const candidate of candidates) {
    if (!/\.[cm]?[jt]sx?$/.test(candidate) && !/\.vue$/.test(candidate)) continue
    if (isFile(candidate)) return candidate
  }
  // A .js specifier that points at a .vue sibling (Vue tooling commonly imports './x.vue'
  // directly, but a re-export may spell .js).
  if (/\.[cm]?js$/.test(base)) return resolveTsModulePath(base.replace(/\.[cm]?js$/, ''))
  return null
}

function createInjectedHost(options: ts.CompilerOptions, resolver: ModuleResolver): ts.CompilerHost {
  const host = ts.createCompilerHost(options, true)
  host.resolveModuleNames = (moduleNames, containingFile) =>
    moduleNames.map((specifier) => {
      const resolved = resolver(specifier, containingFile)
      if (!resolved) return undefined
      return { resolvedFileName: resolved, extension: extensionFor(resolved), isExternalLibraryImport: false }
    })
  // `.vue` roots survive `parseJsonConfigFileContent` (extraFileExtensions) but not program
  // creation unless the extension is allowed; the file is then served masked to its script.
  const reader = host.readFile.bind(host)
  const sourceFileReader = host.getSourceFile.bind(host)
  host.getSourceFile = (fileName, languageVersionOrOptions, onError, shouldCreateNewSourceFile) => {
    if (!fileName.endsWith('.vue')) {
      return sourceFileReader(fileName, languageVersionOrOptions, onError, shouldCreateNewSourceFile)
    }
    const text = reader(fileName)
    if (text === undefined) return undefined
    const { masked, hasScript } = maskSingleFileComponent(text)
    if (!hasScript) return undefined
    return ts.createSourceFile(fileName, masked, languageVersionOrOptions, true, ts.ScriptKind.TS)
  }
  return host
}

/* -------------------------------------------------------------------------- */
/* Target symbols                                                             */
/* -------------------------------------------------------------------------- */

function collectTargets(
  program: ts.Program,
  checker: ts.TypeChecker,
  worktreeRoot: string,
  scopeDir: string,
  input: CensusInput,
  deletedPaths: string[],
  renamedFromPaths: string[],
): Map<string, TargetInfo> {
  const targets = new Map<string, TargetInfo>()
  const add = (name: string, originFile?: string): void => {
    if (name === '' || name === 'default') return
    const existing = targets.get(name)
    if (!existing) {
      targets.set(name, { name, originFile })
      return
    }
    if (!existing.originFile && originFile) existing.originFile = originFile
  }

  for (const name of input.deletedSymbols) add(name)
  for (const pair of input.renamedSymbols ?? []) add(pair.from)
  for (const relPath of deletedPaths) {
    for (const name of extractPathExports(program, checker, path.join(worktreeRoot, relPath))) add(name, relPath)
  }
  for (const relPath of renamedFromPaths) {
    for (const name of extractPathExports(program, checker, path.join(worktreeRoot, relPath))) add(name, relPath)
  }

  const unresolved = [...targets.values()].filter((target) => !target.originFile).map((target) => target.name)
  if (unresolved.length > 0) {
    const origins = resolveDeclarationOrigins(program, checker, worktreeRoot, scopeDir, unresolved)
    for (const [name, originFile] of origins) {
      const target = targets.get(name)
      if (target && !target.originFile) target.originFile = originFile
    }
  }
  return targets
}

function extractPathExports(program: ts.Program, checker: ts.TypeChecker, absolutePath: string): string[] {
  const sourceFile =
    program.getSourceFile(absolutePath) ??
    program.getSourceFiles().find((candidate) => path.resolve(candidate.fileName) === path.resolve(absolutePath))
  if (!sourceFile) return []
  const moduleSymbol = checker.getSymbolAtLocation(sourceFile)
  if (!moduleSymbol) return []
  try {
    return checker
      .getExportsOfModule(moduleSymbol)
      .map((symbol) => symbol.getName())
      .filter((name) => name !== 'default')
  } catch {
    return []
  }
}

/** Resolve a symbol name to the worktree file that actually declares it (alias-aware). */
function resolveDeclarationOrigins(
  program: ts.Program,
  checker: ts.TypeChecker,
  worktreeRoot: string,
  scopeDir: string,
  names: string[],
): Map<string, string> {
  const wanted = new Set(names)
  const candidates = new Map<string, string[]>()
  for (const sourceFile of program.getSourceFiles()) {
    if (!isInside(worktreeRoot, sourceFile.fileName)) continue
    const moduleSymbol = checker.getSymbolAtLocation(sourceFile)
    if (!moduleSymbol) continue
    let exportsList: ts.Symbol[]
    try {
      exportsList = checker.getExportsOfModule(moduleSymbol)
    } catch {
      continue
    }
    for (const exported of exportsList) {
      const name = exported.getName()
      if (!wanted.has(name)) continue
      let resolved = exported
      if ((resolved.flags & ts.SymbolFlags.Alias) !== 0) {
        try {
          resolved = checker.getAliasedSymbol(resolved)
        } catch {
          // Keep the alias symbol; its declarations still point at the barrel.
        }
      }
      for (const declaration of resolved.declarations ?? []) {
        const declarationFile = declaration.getSourceFile().fileName
        if (!isInside(worktreeRoot, declarationFile)) continue
        const relative = relativePosix(worktreeRoot, declarationFile)
        const bucket = candidates.get(name) ?? []
        if (!bucket.includes(relative)) bucket.push(relative)
        candidates.set(name, bucket)
      }
    }
  }

  const origins = new Map<string, string>()
  for (const [name, files] of candidates) {
    const sorted = files.sort(codePointCompare)
    const insideScope = sorted.find((file) => file === scopeDir || file.startsWith(`${scopeDir}/`))
    origins.set(name, insideScope ?? sorted[0])
  }
  return origins
}

/* -------------------------------------------------------------------------- */
/* Consumer edges + DI-aware usage classification (round-6 F2)                 */
/* -------------------------------------------------------------------------- */

function collectConsumerEdges(
  program: ts.Program,
  checker: ts.TypeChecker,
  worktreeRoot: string,
  scopeDir: string,
  targets: Map<string, TargetInfo>,
  emitDecoratorMetadata: boolean,
): RawEdge[] {
  const scopeDirAbs = path.join(worktreeRoot, scopeDir)
  const edges: RawEdge[] = []

  for (const sourceFile of program.getSourceFiles()) {
    if (!isInside(worktreeRoot, sourceFile.fileName)) continue
    if (!isInside(scopeDirAbs, sourceFile.fileName)) continue
    const relative = relativePosix(worktreeRoot, sourceFile.fileName)
    // One edge per (file, target); a stronger kind wins when both a type and a
    // value import of the same symbol exist in one file.
    const fileEdges = new Map<string, RawEdge>()
    const record = (target: string, kind: EdgeKind, displayLine: number): void => {
      const previous = fileEdges.get(target)
      if (previous && edgePriority(previous.kind) >= edgePriority(kind)) {
        previous.displayLine = Math.min(previous.displayLine, displayLine)
        return
      }
      fileEdges.set(target, { source: relative, target, kind, displayLine })
    }

    for (const statement of sourceFile.statements) {
      if (ts.isImportDeclaration(statement)) {
        const clause = statement.importClause
        if (!clause || !clause.namedBindings) continue
        // v1: namespace imports (`import * as ns`) are deferred (documented).
        if (!ts.isNamedImports(clause.namedBindings)) continue
        for (const element of clause.namedBindings.elements) {
          const importedName = (element.propertyName ?? element.name).text
          if (!targets.has(importedName)) continue
          const explicitTypeOnly = clause.isTypeOnly || element.isTypeOnly
          const usage = explicitTypeOnly
            ? 'type-import'
            : classifyImportUsage(sourceFile, checker, element.name, emitDecoratorMetadata)
          const kind = kindForTarget(targets.get(importedName), usage, explicitTypeOnly)
          // Point at the BINDING, not at `import {`. A multi-line import puts the symbol on its
          // own line, and that is the line a reader (or a grep) quotes when discussing it.
          record(importedName, kind, statementLine(sourceFile, element))
        }
        continue
      }
      if (
        ts.isExportDeclaration(statement) &&
        statement.moduleSpecifier &&
        statement.exportClause &&
        ts.isNamedExports(statement.exportClause)
      ) {
        // Named re-export (`export { X } from './schools'`) is a consumer edge:
        // removing X breaks this barrel/file at compile time (value re-export
        // unless explicitly `export type`).
        for (const element of statement.exportClause.elements) {
          const importedName = (element.propertyName ?? element.name).text
          if (!targets.has(importedName)) continue
          const explicitTypeOnly = statement.isTypeOnly || element.isTypeOnly
          const kind = kindForTarget(
            targets.get(importedName),
            explicitTypeOnly ? 'type-import' : 'runtime-import',
            explicitTypeOnly,
          )
          record(importedName, kind, statementLine(sourceFile, element))
        }
      }
    }

    edges.push(...fileEdges.values())
  }
  return edges
}

function classifyImportUsage(
  sourceFile: ts.SourceFile,
  checker: ts.TypeChecker,
  bindingName: ts.Identifier,
  emitDecoratorMetadata: boolean,
): 'runtime-import' | 'type-import' {
  const bindingSymbol = checker.getSymbolAtLocation(bindingName)
  if (!bindingSymbol) return 'type-import'

  let sawValue = false
  let sawDi = false
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === bindingName.text) {
      const symbol = checker.getSymbolAtLocation(node)
      if (symbol === bindingSymbol) {
        const context = declarationContextOf(node)
        if (context === 'export-value') {
          sawValue = true
        } else if (context === null) {
          const position = classifyReferencePosition(node, emitDecoratorMetadata)
          if (position === 'value') sawValue = true
          else if (position === 'di') sawDi = true
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)

  // No reference at all: a value import is elided from emit, so removing the
  // export is a compile-time break only → type-import.
  return sawValue || sawDi ? 'runtime-import' : 'type-import'
}

function declarationContextOf(node: ts.Node): 'import' | 'export-value' | 'export-type' | null {
  let current: ts.Node | undefined = node.parent
  while (current && !ts.isSourceFile(current)) {
    if (ts.isImportDeclaration(current) || ts.isImportEqualsDeclaration(current)) return 'import'
    if (ts.isExportDeclaration(current)) {
      if (current.isTypeOnly) return 'export-type'
      let specifier: ts.Node | undefined = node.parent
      while (specifier && !ts.isExportSpecifier(specifier) && specifier !== current) specifier = specifier.parent
      if (specifier && ts.isExportSpecifier(specifier) && specifier.isTypeOnly) return 'export-type'
      return 'export-value'
    }
    current = current.parent
  }
  return null
}

/**
 * Value vs. type vs. DI-metadata position. `di` means a type reference that
 * Nest/emitDecoratorMetadata turns into a runtime token: a parameter or property
 * type inside a decorated class.
 */
function classifyReferencePosition(node: ts.Node, emitDecoratorMetadata: boolean): 'value' | 'type' | 'di' {
  let current: ts.Node | undefined = node.parent
  let inTypePosition = false
  let extendsHead = false
  while (current && !ts.isSourceFile(current)) {
    if (ts.isHeritageClause(current) && current.token === ts.SyntaxKind.ExtendsKeyword) {
      extendsHead = isHeritageHeadReference(node, current)
      break
    }
    if (ts.isTypeNode(current)) inTypePosition = true
    current = current.parent
  }
  // Outside a type node: real value use (call, new, decorator argument, ...).
  if (!inTypePosition) return 'value'
  // `class X extends Y` references Y at runtime; `implements` does not.
  if (extendsHead) return 'value'
  if (emitDecoratorMetadata && isDecoratedClassMemberType(node)) return 'di'
  return 'type'
}

function isHeritageHeadReference(node: ts.Node, clause: ts.HeritageClause): boolean {
  let child: ts.Node = node
  while (child.parent && child.parent !== clause) child = child.parent
  if (!ts.isExpressionWithTypeArguments(child)) return false
  let probe: ts.Node = node
  while (probe !== child) {
    // A type argument (`extends Base<T>`) is erased; only the head is runtime.
    if (ts.isTypeNode(probe) && !ts.isExpressionWithTypeArguments(probe)) return false
    const parent: ts.Node | undefined = probe.parent
    if (!parent) return false
    probe = parent
  }
  return true
}

function isDecoratedClassMemberType(node: ts.Node): boolean {
  let member: ts.Node | undefined = node
  while (member && !ts.isParameter(member) && !ts.isPropertyDeclaration(member)) {
    if (ts.isClassDeclaration(member) || ts.isClassExpression(member) || ts.isSourceFile(member)) return false
    member = member.parent
  }
  if (!member) return false
  const memberType = (member as ts.ParameterDeclaration | ts.PropertyDeclaration).type
  if (!memberType) return false
  // Reject identifiers that merely appear in an initializer/type assertion.
  if (node.pos < memberType.pos || node.end > memberType.end) return false

  let enclosing: ts.Node | undefined = member.parent
  while (enclosing && !ts.isClassDeclaration(enclosing) && !ts.isClassExpression(enclosing)) enclosing = enclosing.parent
  if (!enclosing) return false
  if (!ts.canHaveDecorators(enclosing)) return false
  const decorators = ts.getDecorators(enclosing)
  return decorators !== undefined && decorators.length > 0
}

function kindForTarget(
  target: TargetInfo | undefined,
  usage: 'runtime-import' | 'type-import',
  explicitTypeOnly: boolean,
): EdgeKind {
  // An explicit `import type` stays compile-only; otherwise the declaring-module
  // path origin decides the barrel kind (barrel > runtime, round-6 F7).
  if (explicitTypeOnly) return 'type-import'
  const barrel = barrelKindForOrigin(target?.originFile)
  return barrel ?? usage
}

function barrelKindForOrigin(originFile: string | undefined): EdgeKind | null {
  if (!originFile) return null
  const normalized = `/${originFile.replace(/\\/g, '/')}`
  if (normalized.includes('/db/schemas/')) return 'schema-barrel'
  if (normalized.includes('/contracts/')) return 'contract-barrel'
  return null
}

/* -------------------------------------------------------------------------- */
/* Scope partition + owner-scope exclusion                                    */
/* -------------------------------------------------------------------------- */

/**
 * Scope partition. The fan-out gate counts DISTINCT consumer scopes, so a partition that is
 * too coarse silently disables the gate.
 *
 *   src/backend/<seg>/...   → <seg>            (one scope per backend module)
 *   src/db/...              → S-DB
 *   src/contracts/...       → S-CONTRACTS
 *   src/frontend/<area>/<feature>/... → S-FE-<AREA>-<FEATURE>
 *   src/frontend/<area>/...           → S-FE-<AREA>
 *   src/frontend/<file>               → S-FE-ROOT
 *   src/<seg>/...           → S-PKG-<SEG>
 *
 * The frontend arm matters: education-platform has 281 SFCs spread over 45 features, 32
 * widgets, 15 pages and 22 entities. Collapsing them all into one S-PKG-FRONTEND made a
 * ten-component cascade look like a single consumer. Area+feature mirrors the real unit of
 * ownership a plan can hand to one task, and the area prefix keeps colliding feature names
 * (features/calendar vs pages/calendar) apart.
 */
function scopeForFile(repoRelativeFile: string, scopeDir: string): string | null {
  const prefix = scopeDir === '' ? '' : `${scopeDir}/`
  if (prefix !== '' && !repoRelativeFile.startsWith(prefix)) return null
  const relative = prefix === '' ? repoRelativeFile : repoRelativeFile.slice(prefix.length)
  const segments = relative.split('/').filter(Boolean)
  if (segments.length === 0) return null

  if (segments[0] === 'src') {
    if (segments[1] === 'backend') {
      return segments.length >= 4 ? segments[2] : 'S-PKG-BACKEND'
    }
    if (segments[1] === 'db') return 'S-DB'
    if (segments[1] === 'contracts') return 'S-CONTRACTS'
    if (segments[1] === 'frontend') return frontendScopeFor(segments.slice(2))
    // src/<seg>/... → S-PKG-<SEG>; a file directly under src → S-PKG-ROOT.
    return segments.length >= 3 ? `S-PKG-${segments[1].toUpperCase()}` : 'S-PKG-ROOT'
  }
  // Non-src package content (seeds, scripts, ...) still needs a deterministic scope.
  return segments.length >= 2 ? `S-PKG-${segments[0].toUpperCase()}` : 'S-PKG-ROOT'
}

/** src/frontend/<area>/<feature>/... → S-FE-<AREA>-<FEATURE> (see scopeForFile). */
function frontendScopeFor(rest: string[]): string {
  const normalize = (value: string): string => value.toUpperCase().replace(/[^A-Z0-9]+/g, '-')
  const area = rest[0]
  // A file sitting directly under src/frontend (Root.vue, main.ts) has no owning area.
  if (area === undefined || rest.length === 1) return 'S-FE-ROOT'
  // Deeper paths always carry an owning feature directory: src/frontend/pages/examinations/hub/ui.vue
  // belongs to pages/examinations, not to pages/examinations/hub.
  if (rest.length === 2) return `S-FE-${normalize(area)}`
  return `S-FE-${normalize(area)}-${normalize(rest[1])}`
}

function resolveOwnerScopes(input: CensusInput, targets: Map<string, TargetInfo>, scopeDir: string): string[] {
  if (typeof input.ownerScope === 'string' && input.ownerScope !== '') return [input.ownerScope]
  const scopes = new Set<string>()
  for (const target of targets.values()) {
    if (!target.originFile) continue
    const scope = scopeForFile(target.originFile, scopeDir)
    if (scope) scopes.add(scope)
  }
  return [...scopes].sort(codePointCompare)
}

function normalizeScopeKey(value: string): string {
  let normalized = value.trim().toLowerCase()
  if (normalized.startsWith('s-pkg-')) normalized = normalized.slice('s-pkg-'.length)
  return normalized
}

/* -------------------------------------------------------------------------- */
/* Assembly + canonical digest (contract §14.3)                              */
/* -------------------------------------------------------------------------- */

function recordEdge(bucket: Map<string, RawEdge>, edge: RawEdge): void {
  const key = `${edge.source}\u0000${edge.target}`
  const previous = bucket.get(key)
  if (!previous) {
    bucket.set(key, { ...edge })
    return
  }
  if (edgePriority(edge.kind) > edgePriority(previous.kind)) {
    bucket.set(key, { ...edge, displayLine: Math.min(previous.displayLine, edge.displayLine) })
    return
  }
  previous.displayLine = Math.min(previous.displayLine, edge.displayLine)
}

/** Higher wins: barrel > runtime > type. */
function edgePriority(kind: EdgeKind): number {
  if (kind === 'schema-barrel' || kind === 'contract-barrel') return 3
  if (kind === 'runtime-import') return 2
  return 1
}

function compareRawEdges(left: RawEdge, right: RawEdge): number {
  return (
    codePointCompare(left.source, right.source) ||
    codePointCompare(left.target, right.target) ||
    codePointCompare(left.kind, right.kind) ||
    left.displayLine - right.displayLine
  )
}

function compareDigestEdges(
  left: { kind: EdgeKind; source: string; target: string },
  right: { kind: EdgeKind; source: string; target: string },
): number {
  return (
    codePointCompare(left.source, right.source) ||
    codePointCompare(left.target, right.target) ||
    codePointCompare(left.kind, right.kind)
  )
}

function sortRenamedPairs(pairs: { from: string; to: string }[]): { from: string; to: string }[] {
  return pairs
    .map((pair) => ({ from: pair.from, to: pair.to }))
    .sort((left, right) => codePointCompare(left.from, right.from) || codePointCompare(left.to, right.to))
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex')
}

/**
 * Canonical JSON: lexicographically (code-point) sorted keys, no insignificant
 * whitespace, JSON.stringify string escaping. Arrays keep caller-sorted order.
 */
function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return 'null'
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`
  const record = value as Record<string, unknown>
  const entries = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort(codePointCompare)
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
  return `{${entries.join(',')}}`
}

/* -------------------------------------------------------------------------- */
/* Small utilities                                                            */
/* -------------------------------------------------------------------------- */

function statementLine(sourceFile: ts.SourceFile, node: ts.Node): number {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1
}

function extensionFor(file: string): string {
  if (file.endsWith('.d.ts')) return '.d.ts'
  if (file.endsWith('.tsx')) return '.tsx'
  // A masked SFC is handed to TS as TS text, so its module extension must be .ts; reporting
  // .vue would make the program look for a .vue emitter/resolver rule that does not exist.
  return '.ts'
}

function isTestOrGeneratedFile(repoRelativeFile: string): boolean {
  const normalized = repoRelativeFile.replace(/\\/g, '/')
  return (
    /\.(?:test|spec)\.(?:ts|tsx)$/.test(normalized) ||
    /(?:^|\/)__tests__\//.test(normalized) ||
    /\.generated\.(?:ts|tsx)$/.test(normalized) ||
    /(?:^|\/)generated\//.test(normalized)
  )
}

function normalizeRepoRelative(repoRoot: string, value: string, label: string): string {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  if (trimmed === '') throw new CensusFailure('census-invalid-input', `${label} is required and must be non-empty`)
  const absolute = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(repoRoot, trimmed)
  const relative = path.relative(repoRoot, absolute)
  if (relative === '') {
    throw new CensusFailure(
      'census-invalid-input',
      `${label} must be a package/project directory inside repoRoot (the per-scope partition is package-relative), got the repo root: ${value}`,
    )
  }
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new CensusFailure('census-invalid-input', `${label} must be a path inside repoRoot: ${value}`)
  }
  return toPosixPath(relative)
}

function relativePosix(from: string, to: string): string {
  return toPosixPath(path.relative(path.resolve(from), path.resolve(to)))
}

function toPosixPath(value: string): string {
  return value.split(path.sep).join('/')
}

function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(candidate))
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

function isFile(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isFile()
  } catch {
    return false
  }
}

function isDirectory(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isDirectory()
  } catch {
    return false
  }
}

function uniqueSorted(values: string[]): string[] {
  return [...new Set(values)].sort(codePointCompare)
}

/** Unicode code-point order (not locale-dependent); matches §14.3 canonical sort. */
function codePointCompare(left: string, right: string): number {
  const leftPoints = Array.from(left)
  const rightPoints = Array.from(right)
  const length = Math.min(leftPoints.length, rightPoints.length)
  for (let index = 0; index < length; index += 1) {
    const leftCode = leftPoints[index].codePointAt(0) ?? 0
    const rightCode = rightPoints[index].codePointAt(0) ?? 0
    if (leftCode !== rightCode) return leftCode < rightCode ? -1 : 1
  }
  return leftPoints.length - rightPoints.length
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/* -------------------------------------------------------------------------- */
/* Follow-up #3 — census cache + per-repo lock                                 */
/* -------------------------------------------------------------------------- */

/** Result cache keyed by the determinism inputs (contract §14.5 perfCache). */
const censusResultCache = new Map<string, CensusResult>()
/** Per-repo promise-chain lock serializing worktree materialization/cleanup. */
const repoLocks = new Map<string, Promise<unknown>>()

function censusCacheKey(input: CensusInput): string {
  return JSON.stringify([
    input.repoRoot,
    input.baselineRef,
    input.scopeDir,
    input.ownerScope ?? '',
    [...input.deletedSymbols].sort(),
    [...input.deletedPaths].sort(),
    (input.renamedSymbols ?? []).map((r) => `${r.from}>${r.to}`).sort(),
    (input.renamedPaths ?? []).map((r) => `${r.from}>${r.to}`).sort(),
    ts.version,
    RESOLUTION_STRATEGY,
    // Supplementary passes change the output (not the digest), so they key the cache too.
    input.transitiveDepth ?? 0,
    input.includeSubmodules !== false,
  ])
}

/**
 * Cached + per-repo-locked census. Identical inputs reuse the result (repeat lint /
 * pre-flight is cheap); concurrent runs on the same repo+scope are serialized so
 * worktree create/cleanup cannot race or leave leftovers. Errors are not cached.
 */
/** Build a TS program + checker for a scope on a given root (live repo or worktree).
 * Reuses the injected workspace resolver so @foundation/* and barrels resolve. Exported
 * for follow-up #2 GRACE MODULE_MAP factual surface extraction. */
export function createScopeProgram(root: string, scopeDir: string): { program: ts.Program; checker: ts.TypeChecker } {
  const context = loadProgramContext(root, scopeDir)
  const packages = collectWorkspacePackages(root)
  const resolver = createInjectedResolver(root, packages)
  const host = createInjectedHost(context.options, resolver)
  const options = { ...context.options, allowNonTsExtensions: true } as ts.CompilerOptions
  const program = ts.createProgram({ rootNames: [...context.rootNames].sort(codePointCompare), options, host })
  return { program, checker: program.getTypeChecker() }
}

/** Resolve a baseline ref to an immutable commit OID (so a moved HEAD invalidates the cache). */
function resolveBaselineOid(repoRoot: string, ref: string): { ok: true; oid: string } | { ok: false; result: CensusResult } {
  const resolvedRoot = path.resolve(repoRoot)
  if (!isDirectory(resolvedRoot)) {
    return { ok: false, result: { ok: false, rule: 'census-repo-not-found', message: `repoRoot does not exist or is not a directory: ${resolvedRoot}` } }
  }
  const revParse = execGit(resolvedRoot, ['rev-parse', '--verify', `${ref.trim()}^{commit}`])
  const oid = revParse.status === 0 ? revParse.stdout.trim() : ''
  if (!/^[0-9a-f]{40}$/i.test(oid)) {
    return { ok: false, result: { ok: false, rule: 'census-ref-unreachable', message: `git rev-parse ${ref} did not yield a commit OID: ${revParse.stderr.trim() || 'unknown revision'}` } }
  }
  return { ok: true, oid }
}

export async function runCensusCached(input: CensusInput): Promise<CensusResult> {
  // Resolve the ref to an immutable OID FIRST. Cache keying by the literal ref (e.g.
  // 'HEAD') would return stale results after the branch moves — found in the live
  // dry-run. Pin to the OID and key on it.
  const resolved = resolveBaselineOid(input.repoRoot, input.baselineRef)
  if (!resolved.ok) return resolved.result
  const pinnedInput: CensusInput = { ...input, baselineRef: resolved.oid }
  const key = censusCacheKey(pinnedInput)
  const cached = censusResultCache.get(key)
  if (cached !== undefined) return cached
  const lockKey = `${input.repoRoot}|${input.scopeDir}`
  const previous = repoLocks.get(lockKey) ?? Promise.resolve()
  const run = previous.then(() => runCensus(pinnedInput)).then((result) => {
    if (result.ok) censusResultCache.set(key, result)
    return result
  })
  // Keep the chain alive even if this run rejects; do not poison the lock.
  repoLocks.set(lockKey, run.then(() => undefined, () => undefined))
  return run
}
