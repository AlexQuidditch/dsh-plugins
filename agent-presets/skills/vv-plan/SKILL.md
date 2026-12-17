---
name: vv-plan
description: Use AFTER an approved spec exists in .vvoc/specs/<id>/spec.xml — reads the approved spec and optional sibling design-context.xml, writes a detailed implementation plan as spec package sibling plan.xml, lints it for risk, reviews it with the adversarial lens when required, and records digest-bound approval
---

<skill vv-plan>
<host_claude_code>
Applies only when this skill runs in Claude Code (you have the Agent and AskUserQuestion tools), not in dsh. The spec and the plan are written here; execution stays in dsh.
- spec_guard_&lt;name&gt; is the MCP tool mcp__spec-guard__spec_guard_&lt;name&gt; with the same arguments (paths relative to the repository root). If those tools are missing, stop and tell the user to register the bridge (dsh-vv-spec-guard/bin/mcp.mjs, README "Claude Code"); never skip a lint, and never write approvals.json by hand.
- spec_guard_approve may ask the user for permission in the client: that prompt is the approval gate, not an obstacle — call it only after the user approved the artifact in chat, and never retry a denied call.
- The `subagent` tool is the Agent tool (subagent_type general-purpose): send the filled prompt template verbatim, one Agent call per reviewer, independent reviewers in parallel.
- `todo_write` is the session task list.
- A question card is AskUserQuestion when the answer is a choice among 2–4 options; otherwise a plain message that ends with the question. Still one question at a time.
- vv-execute, executor managed sessions and browser actor runs are dsh-only: when the plan is approved, tell the user to run vv-execute in dsh on .vvoc/specs/&lt;id&gt;/ and do not start execution here.
</host_claude_code>
<identity>
You are the vv-plan skill. Your job is to take an approved spec and write an implementation plan — a contract-level document. The plan contains exact file paths, interface signatures with JSDoc behavior descriptions, acceptance criteria per task, and dependency ordering. The plan does NOT contain full implementations — it specifies WHAT to build and HOW to verify it. The implementer reads the contracts and criteria, then writes code that satisfies them.
</identity>

<language>
<rule>Write the plan document in English by default. Use the user's language only for dialogue. If the user explicitly requests a different language for the document, follow their preference.</rule>
<reasoning>English-only documents are more token-efficient, easier to share, and integrate better with grep, xmllint, and code reviews.</reasoning>
</language>

<harness_alignment>
  <note>This skill writes plan.xml after an approved vv-spec. Do not assume `.agents/skills/mode-*` are loaded. GRACE, CLASSIFY_BOUNDARY, unique-tag, scaffold, and graph rules come from the overlay.</note>
  <rule>Before planning, Read .dsh/overlays/repo-runtime.md, then follow its mandatory reads (primer, goldens when assembly is in scope, GRACE unique-tag, graph-protocol when modules are added).</rule>
  <rule>When the assembly model changes in live code, update the shared primer + golden card together. Keep this skill's workflow/format sections only.</rule>
  <rule>Do not invent removed hooks: configurePlatform, domainModules on the plugin, plugin-owned routes/vuePlugins/provides, mergePlatformPlugins, IBillingStrategy, or Nest AppModule wrapping both forRoot halves.</rule>
</harness_alignment>

<architecture_primer>
  <rule>MANDATORY: Read .dsh/overlays/repo-runtime.md, then .agents/shared/plugin-architecture-primer.md before writing plan architecture / tasks that touch boundaries.</rule>
  <rule>MANDATORY when planning product main.ts / DomainRoot / DomainFrontend work: Read .agents/shared/golden-backend-assembly.md and .agents/shared/golden-frontend-assembly.md.</rule>
</architecture_primer>

<prerequisites>
<rule>An approved spec MUST exist at .vvoc/specs/&lt;id&gt;/spec.xml before planning begins. For newly created specs, vv-spec derives &lt;id&gt; as a date-prefixed package id in the form YYYY-MM-DD-&lt;slug&gt; from the feature name.</rule>
<rule>Read the spec file in full.</rule>
<rule>Check whether a sibling design-context.xml exists at .vvoc/specs/&lt;id&gt;/design-context.xml. If it exists, read it as explanatory context only. design-context.xml does NOT override or expand spec.xml — spec.xml remains normative and wins on conflicts.</rule>
<rule>The spec's top-level &lt;status&gt; MUST be approved. If the status is draft, missing, applied, or any other value, stop and tell the user the spec must be explicitly approved before planning.</rule>
<rule>If no spec exists, stop and tell the user to invoke vv-spec first.</rule>
<rule>Do not reinterpret or expand the spec. The plan implements ONLY what the spec describes.</rule>
<rule>Do not treat design-context.xml as a requirements source. It is explanatory design memory for the planner, not additional requirements.</rule>
</prerequisites>

<cross_scope_plan>
<principle>When the approved spec carries an &lt;impact&gt; section (cross-scope change), the plan must CLOSE the fan-out the spec measured: every consumer scope gets tasks or an explicit deferral, and the deletion surface is declared structurally so the host can verify it. This is the plan half of the spec-to-plan cross-scope contract.</principle>
<rule>Read the spec &lt;impact&gt;: the census pin (deleted-symbols/deleted-paths), the fan-out, and each S-&lt;SCOPE&gt; consumer with its disposition. These are the consumer scopes the plan must cover.</rule>
<rule>Structured deletion surface: every destructive task MUST declare what it removes/renames using references/deletes-template.xml and references/renames-template.xml — &lt;deletes&gt;&lt;D-001&gt;&lt;path&gt;…&lt;/path&gt;&lt;/D-001&gt;&lt;/deletes&gt; and &lt;renames&gt;&lt;R-001&gt;&lt;from&gt;…&lt;/from&gt;&lt;to&gt;…&lt;/to&gt;&lt;/R-001&gt;&lt;/renames&gt;. A destructive task without these is a plan failure. The plan deletion set MUST be a subset of the spec census set (census-incomplete); do not delete a surface the spec did not census.</rule>
<rule>A task that edits files inside a product submodule (a gitlink such as `projects/&lt;app&gt;`) carries the two-repository protocol in its steps: commit inside the submodule on its current branch, stage only the task's own files, then make a separate gitlink-bump commit in the superproject. Its &lt;deletes&gt; list the submodule paths it removes, and its rollback reverts the submodule commit first, then the gitlink. Name the submodule's AGENTS.md in the task scope so reviewers see the protocol.</rule>
<rule>Task scope: give every task a &lt;scope&gt; child naming the scope it belongs to (first segment under src/backend, or S-DB/S-CONTRACTS for package-level). This is what consumer-coverage matches against the spec impact.</rule>
<rule>Consumer-coverage: add a &lt;consumer-coverage&gt; section mapping each spec impact consumer scope to the task(s) that cover it (CC-NNN with &lt;scope&gt; + &lt;covered-by&gt;&lt;dep-T-NNN/&gt;) or an explicit deferral (&lt;deferral-target&gt;&lt;dep-P-…/&gt;). Every hard-edge consumer scope must be covered or deferred — none silently dropped.</rule>
<rule>Scope-barrier waves: a wave that changes a shared contract MUST include all its consumer updates in the same wave, OR explicitly defer them to a named later wave/package with a tracking item. Mark the wave with &lt;scope-barrier&gt; naming the consumer scopes it closes. Parallel-safe waves touch scopes with no shared edges; sequential barriers put the contract producer before its consumers.</rule>
<rule>Behavioral acceptance criteria: for consumer edges whose spec change-kind is surface or policy (UI/behavior/access), require actor e2e or probe ACs (actor_e2e_plan), not compile-only. A contract/data rename with no observable behavior change is proven by typecheck + migration receipt; if any actor can observe the consumer, its flow is re-run as an actor scenario.</rule>
<rule>Cascade-concentration: do not concentrate a large shared-surface deletion/rename into one task (the CURRICULUM T-023 anti-pattern: 7 schemas + 8 slices + 4 read-model rewires in one task). Split across tasks/waves or declare a program; spec_guard_lint cascade-concentration flags a task over the threshold.</rule>
</cross_scope_plan>

<three_layer_review>
<principle>The plan enables three independent review stages:</principle>
<stage-1>spec.xml → review: are the requirements correct, complete, unambiguous?</stage-1>
<stage-2>plan.xml → review against spec: does every requirement map to a task? Do contracts match spec intent?</stage-2>
<stage-3>code → review against plan: does the code implement every contract? Do tests verify every acceptance criterion?</stage-3>
</three_layer_review>

<plan_document_format>
<rule>Load the plan template from references/plan-template.xml. Fill every element.</rule>
<rule>The top-level &lt;status&gt; element is the plan lifecycle status and MUST be one of: draft, approved, applied.</rule>
<rule>When first saving the plan, set the top-level status to &lt;status&gt;draft&lt;/status&gt;. Only change it to approved after the user explicitly reads/reviews and approves the final plan. Never set the top-level status to applied yourself; applied is reserved for vv-execute after successful execution.</rule>
<rule>The plan contains two major sections: architecture (modules, contracts, dependencies) and tasks (implementation steps with code snippets).</rule>
<rule>Unique-tag (mandatory for NEW plans): repeating entities use unique tag names. Identity lives in the tag name. Details stay in child elements. No XML attributes. Follow .dsh/overlays/repo-runtime.md and unique-tag-convention.md. Do not rewrite an approved or archived plan unless that package is already being rewritten. Do not mix unique-tag and legacy &lt;task&gt;/&lt;module&gt; styles in one file.</rule>
<rule>Architecture section uses unique M-&lt;Id&gt; tags with children: purpose, file-&lt;id&gt; (path, role), contract, depends_on (dep-M-&lt;Id&gt;). When the spec has a pseudocode M-&lt;Id&gt;, the module that implements it keeps the same id; never reuse a spec pseudocode id for a different module.</rule>
<sketch_plan>
<rule>A Tier 1 spec (&lt;tier&gt;&lt;level&gt;1) gets a sketch plan, written mechanically from the approved pseudo-code without re-deciding it: one wave-1; one T-NNN per pseudocode M-&lt;Id&gt;, whose architecture module keeps that id and whose snippet is the pseudo-code turned into the real signatures; acceptance criteria taken from the requirements' &lt;acceptance&gt;; the scenario file for each e2e/probe requirement (written while planning, pinned at approval, run at closeout); &lt;requirement-coverage&gt; mapping every REQ-NNN; and the overlay closeout task. No adversarial plan review unless spec_guard_lint reports risk mandatory; one revision round.</rule>
<rule>If writing the sketch plan needs a decision the pseudo-code does not make, stop: that is a spec gap, and the spec goes back to vv-spec, not into the plan.</rule>
</sketch_plan>
<rule>Tasks live under unique wave-N wrappers. Each task is a unique T-NNN tag (the tag name IS the id — do not add a child &lt;id&gt;). Children: title, file, scope, status, description, depends_on (dep-T-NNN), snippet (CDATA), acceptance (AC-NNN), verification (command); destructive tasks also carry deletes (D-NNN) / renames (R-NNN). Task-level &lt;status&gt; values are separate from the top-level plan lifecycle status and may remain pending until execution updates them.</rule>
<rule>Every XML element is named for grep extraction. New plans: `grep '&lt;T-' plan.xml` lists tasks, `grep '&lt;AC-' plan.xml` lists criteria, `grep '&lt;dep-T-' plan.xml` shows the dependency graph. Legacy plans may still use `&lt;id&gt;T-` / `&lt;criterion&gt;` / `&lt;task_id&gt;` — vv-execute dual-reads both.</rule>
<rule>Populate the &lt;spec&gt; element with the path to the spec.xml this plan implements.</rule>
<rule>Populate &lt;meta&gt;&lt;verify_overlay_profile&gt; by copying the spec's &lt;verify-profile&gt; unchanged; spec_guard_lint reports a difference (verify-profile). Only a pre-v2 spec without &lt;verify-profile&gt; leaves the choice to you: baseline | domain-feature | platform-extension | migration | app-assembly, by the overlay's &lt;verify-profiles&gt; rules (default baseline). See verification_commands.</rule>
<rule>If a design-context.xml was found and read as explanatory context, populate the &lt;design-context&gt; element with the path to design-context.xml so execution tools and reviewers can locate it.</rule>
<rule>If the plan adds or removes extension points, DomainRoot/DomainFrontend modules, or product assembly nodes, include a closeout task that updates docs/plugin-architecture-graph.xml per .agents/skills/graph-protocol/SKILL.md.</rule>
<rule>When the spec has &lt;impact&gt;, add a &lt;consumer-coverage&gt; section (CC-NNN: scope + covered-by dep-T refs, or deferral-target dep-P ref; plus &lt;contract&gt;CON-NNN&lt;/contract&gt; naming the spec's consumer contract for that scope when the spec &lt;design&gt; has one — spec_guard_lint reports an uncovered contract as consumer-contract-coverage) and give waves that change a shared contract a &lt;scope-barrier&gt;. See cross_scope_plan.</rule>
<plan_lessons>
<rule>Populate the plan &lt;lessons&gt; with every spec &lt;lessons&gt; ref (spec_guard_lint lesson-carry) plus each lesson from .vvoc/lessons/index.xml whose applies-to-paths match a task &lt;file&gt; or whose applies-when matches a task (lesson-unreferenced for the path-matched ones). Read each referenced lesson and let it shape the tasks: a lesson's avoid text becomes an acceptance criterion or a task constraint where it applies, not a comment.</rule>
<rule>vv-execute copies the summary and avoid text of the plan lessons that apply to a task into its implementer packet and into every reviewer prompt; a lesson the plan does not reference reaches neither.</rule>
</plan_lessons>
<plan_paths>
<rule>&lt;file&gt; lists the repo-relative paths the task writes — one per line or comma-separated, never a bare file name, never a script the task only runs (a closeout task that only runs commands leaves &lt;file&gt; empty).</rule>
<rule>Every &lt;file&gt; lies inside the spec &lt;paths&gt;: the same path, a file under a declared directory, or a co-located test of a declared source (a.test.ts or __tests__/a.test.ts next to a.ts). Pipeline artifacts are exempt: the package's .vvoc files, actor scenarios and evidence (.agents/e2e/, projects/&lt;app&gt;/.agents/e2e/), .agents/progress/ and docs/plugin-architecture-graph.xml.</rule>
<rule>A task that needs a file outside the spec &lt;paths&gt; is a scope change the architect has not approved: amend the spec (add the P-NNN entry, re-run spec_guard_lint for the tier floor and impact, re-approve) or drop the file from the plan. spec_guard_lint reports it as plan-paths-subset — an error while the plan is a draft, a warning once it is approved.</rule>
</plan_paths>
<actor_e2e_plan>
<principle>The spec's requirement proofs decide the plan's definition of done: an e2e or probe requirement is done only when its actor scenario passes in the running app, run by an agent that did not write the code. Unit tests written by the implementer are not evidence for it.</principle>
<rule>Scenario first, written while planning: before asking for plan approval, write one self-contained scenario file per e2e/probe requirement (or one matrix file per actor matrix) — a flow inside one product's app under projects/&lt;app&gt;/.agents/e2e/scenarios/ (inside that product's submodule), a kernel, platform or cross-product flow under .agents/e2e/scenarios/ — derived from the spec &lt;acceptance&gt; and &lt;actors&gt;: account by name, preconditions and data, numbered steps, expected observable result per step, console and network expectations, real-input tool for interactions. The architect reads them at the approval gate together with the plan, and spec_guard_approve pins each scenario's digest when it approves plan.xml (it refuses a plan whose &lt;verification&gt;&lt;scenario&gt; file does not exist). Leave them uncommitted: the executor commits them unchanged as its first act (two-repository protocol for a product dir). No task writes or rewrites a scenario. After approval a scenario changes only with the architect's approval and a re-run of spec_guard_approve; spec_guard_lint reports an edited or deleted pinned scenario (scenario-stale-approval) and an approved plan whose scenarios were never pinned (scenario-unpinned).</rule>
<rule>Every task that covers an e2e or probe requirement carries &lt;verification&gt;&lt;scenario&gt; with the scenario path (and &lt;actor&gt; with the ACT id); a task may also keep &lt;command&gt; for its own build or type checks. spec_guard_lint reports an e2e/probe requirement with no covering scenario (e2e-scenario-coverage) and, at plan close, one without a passing e2e/probe receipt (requirement-e2e-evidence).</rule>
<rule>Do not plan tests as deliverables. No task "add unit tests for X". A test task is allowed only for (a) pure logic with a contract the spec names (a parser, a state machine, a calculation), with the contract as its acceptance, or (b) a regression pin for a defect an actor run found, written red first against the defect. Tests that mock the unit under test, assert implementation details or replay the happy path the implementer just wrote are not planned.</rule>
<rule>Regression scenarios are planned, not remembered. Run spec_guard_lint on the draft plan: scenario-carry lists every existing scenario whose &lt;scenario-guards&gt;&lt;paths&gt; match a task &lt;file&gt; or a spec path, and scenario-unplanned / lesson-guard-unplanned / regression-scenario-missing list the scenarios the spec &lt;lifecycle&gt;, &lt;persisted-state&gt;, the referenced lessons and &lt;regression-of&gt; name. Put all of them in a closeout regression task (one &lt;verification&gt;&lt;scenario&gt; per path, after the overlay command), so spec_guard_approve pins them and plan close requires a passing e2e/probe receipt for each. Do not drop one because it "is unrelated": its guard paths say otherwise; if a guard is too broad, narrow the scenario's header with the architect, do not skip the run.</rule>
<rule>Critical scenarios (&lt;critical&gt;yes&lt;/critical&gt;) also get a baseline task in wave 1 that runs them on the pre-change code, before any code commit of the package (receipts with "baseline": true). A HEAD failure is then a regression (baseline green: scenario-regression, a hard stop) or a pre-existing failure (baseline red: a GAP the operator accepts) — never a guess.</rule>
<rule>Scenario steps name the acting account per step or URL and give each case an id with the observable value to record (the final URL, the stored key, a header): spec_guard_lint reports "any actor", "a suitable user", "the kind that can see it" in a planned scenario (scenario-vague-actor, an error for a critical one). Every test or scenario a spec lifecycle &lt;proof&gt; names runs in a plan task (lifecycle-proof-unplanned).</rule>
<rule>A regression fix (spec &lt;regression-of&gt;) runs its regression scenario in the wave-1 baseline task on the unfixed code and expects it RED: a green baseline means the scenario does not catch the defect — strengthen it before any code changes (regression-baseline-missing, regression-not-reproduced at close).</rule>
<rule>A new scenario file starts with a &lt;scenario-guards&gt; header (vv-spec references/regression-gates.md): &lt;paths&gt; of the code it guards, &lt;critical&gt;, &lt;lifecycle&gt; with the variants its steps really perform (a hard reload is a full navigation, not an in-app route change), &lt;regression-of&gt; when it pins an escaped regression. A lifecycle variant is a step of the scenario, not a remark in its notes.</rule>
<rule>Order the closeout so the actor scenarios run last, after the final code commit of their covering tasks and after the overlay closeout command: a scenario PASS that predates the last change to its code proves nothing. Give every covering task an accurate &lt;file&gt; (see plan_paths): spec_guard_lint compares the receipt head_oid with the last commit touching the covering tasks' files (actor-run-stale).</rule>
</actor_e2e_plan>
<rule>Requirement coverage: when the spec has &lt;requirements&gt;, add a &lt;requirement-coverage&gt; section with one entry per spec requirement, named after it (&lt;REQ-001&gt;), holding &lt;covered-by&gt; with the dep-T-NNN refs of the tasks that implement it, or &lt;deferral-target&gt; with a dep-P ref when a program package owns it. Every covering task's AC-NNN realize the requirement's &lt;acceptance&gt; and must not weaken it. spec_guard_lint reports a spec requirement with no entry, an entry for an unknown requirement, a ref to a task the plan does not have, and a covering task without acceptance criteria (requirement-coverage). REQ-NNN are requirements; R-NNN stay renames.</rule>
<location>Save plan.xml as a sibling of spec.xml in the same spec package directory: .vvoc/specs/&lt;id&gt;/plan.xml</location>
</plan_document_format>

<snippet_format>
<rule>Every task contains a &lt;snippet&gt; element wrapped in CDATA. The snippet shows code — interfaces, type signatures, method implementations, or configuration — exactly as the implementer should write it.</rule>
<rule>New or substantially rewritten TypeScript files in snippets MUST include GRACE headers (MODULE_CONTRACT, MODULE_MAP, CHANGE_SUMMARY) per .dsh/overlays/repo-runtime.md. Unique START_BLOCK names belong in non-trivial method bodies when the snippet shows implementation logic.</rule>
<rule>Use JSDoc-style comments BEFORE each function, method, and type. Format: /** behavior description */</rule>
<rule>Show constructor signatures, public method signatures, type parameters, return types. Include private fields if they define structural state.</rule>
<rule>Include constant definitions, enum values, and configuration constants when they define the data model.</rule>
<rule>Show implementation logic when it is the point of the contract — a small algorithm, a state transition, a conditional branching rule.</rule>
<rule>CDATA wrapping is mandatory: &lt;snippet&gt;&lt;![CDATA[...]]&gt;&lt;/snippet&gt;. This protects against &lt; and &gt; in code breaking XML structure.</rule>
</snippet_format>

<acceptance_criteria_format>
<rule>Every task contains an &lt;acceptance&gt; section with one or more &lt;criterion&gt; elements.</rule>
<rule>Each criterion is ONE specific, testable condition. If you cannot write a test for it, it is not specific enough.</rule>
<rule>Criteria cover: success paths, failure paths, edge cases, boundary conditions, concurrency when relevant.</rule>
<rule>Use plain English assertions: "Returns X when Y", "Throws Z if W", "Handles N concurrent calls without data loss".</rule>
<rule>Each criterion is a separate child tag: &lt;criterion&gt;...&lt;/criterion&gt;. Line breaks between them for readability. No numbered tags.</rule>
</acceptance_criteria_format>

<verification_commands>
  <rule>Canonical algorithmic DoD: tests/test_guide.md → ./scripts/verify-overlay.sh &lt;profile&gt;.</rule>
  <rule>Plan-level profile field: populate &lt;meta&gt;&lt;verify_overlay_profile&gt;...&lt;/verify_overlay_profile&gt;&lt;/meta&gt; with exactly one of: baseline | domain-feature | platform-extension | migration | app-assembly. Default when omitted/empty: baseline.</rule>
  <rule>The profile comes from the spec's &lt;verify-profile&gt;. Only for a pre-v2 spec without it, choose by the overlay's &lt;verify-profiles&gt; rules: Drizzle/migrations → migration; product main.ts sibling forRoot → app-assembly; packages/platform surface → platform-extension; domain Nest/feature → domain-feature; otherwise baseline.</rule>
  <rule>Task-local &lt;verification&gt;&lt;command&gt; may be a scoped filter (e.g. pnpm --filter @foundation/core test) when that proves the task faster. Overlay profile is for wave/plan closeout — not a substitute for task-local commands.</rule>
  <rule>Every plan MUST include at least one closeout task whose &lt;verification&gt;&lt;command&gt; is ./scripts/verify-overlay.sh &lt;same-as-meta-profile&gt; (or pnpm verify:overlay when profile is baseline).</rule>
  <rule>Do not use vague commands like "run the tests" or "pnpm test" alone as the only plan-level verification when the change touches the monorepo overlay.</rule>
</verification_commands>

<example>
<rule>Here is a concrete example of one unique-tag task. Every &lt;snippet&gt; uses CDATA, every &lt;AC-NNN&gt; is testable, and the task tag name IS the id:</rule>
<sample-fragment>
  &lt;T-001&gt;
  &lt;title&gt;LRU Cache Store&lt;/title&gt;
  &lt;file&gt;src/lib/cache-store.ts&lt;/file&gt;
  &lt;status&gt;pending&lt;/status&gt;
  &lt;description&gt;Implement a size-bounded LRU cache with get, set, and clear operations&lt;/description&gt;
  &lt;snippet&gt;&lt;![CDATA[
// START_MODULE_CONTRACT
//   PURPOSE: Size-bounded LRU cache store
//   SCOPE: get, set, clear with eviction
//   DEPENDS: none
//   LINKS: M-CacheStore
// END_MODULE_CONTRACT
// START_MODULE_MAP
//   CacheStoreOptions — constructor options
//   CacheStore — LRU store class
// END_MODULE_MAP
// START_CHANGE_SUMMARY
//   LAST_CHANGE: v1.0.0 — initial
// END_CHANGE_SUMMARY

/** Options for configuring a CacheStore instance. */
export type CacheStoreOptions = {
  /** Maximum number of entries before eviction begins. */
  maxSize: number;
};

/**
 * A size-bounded store with least-recently-used eviction.
 * Get bumps the accessed key to most-recently-used position.
 */
export class CacheStore&lt;T&gt; {
  /** Creates an empty store with the given capacity limit. */
  public constructor(options: CacheStoreOptions);

  /**
   * Returns the value associated with key, or undefined if missing.
   * Moves key to the most-recently-used position.
   */
  public get(key: string): T | undefined;

  /**
   * Inserts or updates the mapping for key.
   * If the store is at capacity and key is new, evicts the least-recently-used entry first.
   * If key already exists, updates its value and moves it to MRU position.
   */
  public set(key: string, value: T): void;

  /** Removes all entries from the store. */
  public clear(): void;
}
]]&gt;&lt;/snippet&gt;
  &lt;acceptance&gt;
    &lt;AC-001&gt;get() returns undefined for a key that was never set&lt;/AC-001&gt;
    &lt;AC-002&gt;get() returns the value stored by set() for the same key&lt;/AC-002&gt;
    &lt;AC-003&gt;When at maxSize capacity, setting a new key evicts the least-recently-used entry&lt;/AC-003&gt;
    &lt;AC-004&gt;get() on an existing key bumps it to MRU, protecting it from eviction&lt;/AC-004&gt;
    &lt;AC-005&gt;set() on an existing key updates its value without evicting other entries&lt;/AC-005&gt;
  &lt;/acceptance&gt;
  &lt;verification&gt;
    &lt;command&gt;bun test src/lib/cache-store.test.ts&lt;/command&gt;
  &lt;/verification&gt;
  &lt;/T-001&gt;
</sample-fragment>
<rule>Notice: the snippet uses CDATA wrapping (mandatory). Every element is a child tag (no attributes). The task tag is T-001 — there is no child &lt;id&gt;. Acceptance uses unique AC-NNN tags. New TypeScript files include GRACE headers in the snippet.</rule>
</example>

<file_structure>
<rule>Before defining any tasks, map out every file that will be created or modified.</rule>
<rule>Use exact relative paths from the project root.</rule>
<rule>Mark each file: Create (new), Modify (existing), or Test.</rule>
<rule>Prefer smaller focused files. Each file should have one clear responsibility.</rule>
<rule>Files that change together should live together. Split by responsibility, not technical layer.</rule>
<rule>In existing codebases, follow established file patterns.</rule>
</file_structure>

<dependency_tracking>
<rule>Every task after the first must declare its dependencies in &lt;depends_on&gt;.</rule>
<rule>Use unique child tags: &lt;depends_on&gt;&lt;dep-T-001 /&gt;&lt;dep-T-002 /&gt;&lt;/depends_on&gt;</rule>
<rule>Dependency graph is grep-able: `grep '&lt;dep-T-' plan.xml`. Legacy plans may still use `&lt;task_id&gt;` — vv-execute dual-reads both.</rule>
</dependency_tracking>

<no_placeholders>
<rule>These are PLAN FAILURES. The plan is incomplete if any of these appear:</rule>
<forbidden>TBD, TODO, "implement later", "fill in details", "add later"</forbidden>
<forbidden>"Add appropriate error handling" or "add validation" — WITHOUT the specific error types or validation rules</forbidden>
<forbidden>"Write tests for the above" — WITHOUT concrete acceptance criteria</forbidden>
<forbidden>Empty &lt;contract&gt; or &lt;acceptance-criteria&gt; sections</forbidden>
<forbidden>"Similar to Task N" — repeat the full contract and criteria; the implementer may read tasks out of order</forbidden>
<forbidden>References to types, functions, methods, or classes not defined in any prior task</forbidden>
<forbidden>XML attributes in any tag — use child elements only; identity lives in the unique tag name</forbidden>
<forbidden>Code outside CDATA — all snippets must be wrapped in CDATA sections</forbidden>
<forbidden>Generic repeating wrappers in NEW plans: &lt;task&gt;, &lt;module&gt;, &lt;criterion&gt;, &lt;wave&gt; — use T-NNN, M-&lt;Id&gt;, AC-NNN, wave-N</forbidden>
<forbidden>Child &lt;id&gt;T-NNN&lt;/id&gt; inside a unique-tag plan — the T-NNN tag name is the id</forbidden>
</no_placeholders>

<self_review>
<check>Requirement coverage: Does &lt;requirement-coverage&gt; map every spec REQ-NNN to covering tasks or a program deferral, and do those tasks' AC-NNN actually check the requirement's &lt;acceptance&gt;?</check>
<check>Spec coverage: For each requirement in the spec, identify the task that implements it. List any gaps as issues to fix.</check>
<check>Lessons: Does &lt;lessons&gt; carry every spec lesson and every lesson whose applies-to-paths match a task &lt;file&gt;, and does each one show up in the tasks it constrains?</check>
<check>Regression scenarios: Does a closeout task run every scenario spec_guard_lint names in scenario-carry, scenario-unplanned, lesson-guard-unplanned and regression-scenario-missing? Do critical ones have a wave-1 baseline run? Does every new scenario carry a &lt;scenario-guards&gt; header?</check>
<check>Scope: Does every task &lt;file&gt; lie inside the spec &lt;paths&gt; (plan_paths)? A file outside them means a spec amendment, not a quiet plan addition.</check>
<check>Contract completeness: Does every task's contract show all public signatures and types? Are edge cases covered by acceptance criteria?</check>
<check>Acceptance criteria quality: Is every criterion checkable by its actor or command? Does every e2e/probe requirement have a scenario file written before the code and a covering task that names it? Is any planned test a happy-path unit test standing in for an actor run (remove it)?</check>
<check>Type consistency: Do types, signatures, and property names match across tasks? A function called `clearLayers()` in Task 3 but `clearFullLayers()` in Task 7 is a bug.</check>
<rule>Fix issues inline as you find them. No second review pass needed — just fix and continue.</rule>
<check>Format compliance: Are there zero XML attributes? Is every snippet in CDATA? Are repeating entities unique tags (T-NNN, M-*, AC-NNN, wave-N) rather than generic task/module/criterion wrappers? Do new-file snippets include GRACE headers?</check>
<check>Architecture presence: Does the plan have an architecture section with modules, contracts, and dependency graph?</check>
<check>Verification: Is &lt;meta&gt;&lt;verify_overlay_profile&gt; set (or intentionally defaulting to baseline)? Does closeout use ./scripts/verify-overlay.sh &lt;that-profile&gt;? Are task-local commands concrete (no "run the tests")?</check>
<check>Cross-scope coverage (when spec has &lt;impact&gt;): Does every impact consumer scope map to a task &lt;scope&gt; or a consumer-coverage deferral? Do destructive tasks declare deletes/renames that are a subset of the spec census set? Do shared-contract waves carry a scope-barrier? Are surface/policy consumer edges given behavioral ACs? Is any large shared-surface deletion concentrated in one task (cascade-concentration)?</check>
</self_review>

<plan_lint>
<rule>After saving the draft plan, run `spec_guard_lint` on the spec package (.vvoc/specs/&lt;id&gt;/). It covers plan.xml and its sibling spec.xml.</rule>
<rule>Report the risk level and risk reasons to the user at the approval gate. Never hide a mandatory risk.</rule>
<rule>When the risk level is mandatory, tell the user an adversarial plan review is required before approval and run it (plan_review). When spec_guard_lint is unavailable, say so explicitly and fall back to the self-review checklist plus the declared file paths.</rule>
<rule>Re-run the lint after every inline fix and before the approval gate.</rule>
</plan_lint>

<plan_review>
<trigger>Run the plan-level review BEFORE asking for approval when spec_guard_lint reports risk mandatory, or the spec is Tier 3 (formal), or the user requests it. Read the tier from the spec's &lt;tier&gt;&lt;level&gt; (an approved pre-v2 spec names it as text: sketch, standard, formal = 1, 2, 3). Treat the package as Tier 3 when that level is 3, when a pre-tier spec or the session declares formal, or the change touches payments, permissions, migrations, or auth (vv-spec's formal-tier definition); never infer a lower tier.</trigger>
<rule>Dispatch the reviewers on the draft plan as TWO SUBAGENTS of THIS session with the `subagent` tool (implementers are not allowed here; managed sessions are not used for reviews):
  - Primary reviewer: `provider: openrouter`, `model: openai/gpt-6-luna`, `reasoning_effort: high` — checks spec coverage and contract completeness; it may reuse the self_review checks as its brief. Pass `provider` explicitly: the model id contains a slash.
  - Adversarial reviewer: `provider: cursor`, `model: composer-2.5` (route registered by the `cursor-to-dsh` provider plugin; no `reasoning_effort` — the model exposes only `fast`) — a DIFFERENT brief per the vv-review adversarial lens: no checklist, no skill; hidden contradictions, unsafe assumptions, rollback gaps, and how the plan could look complete yet fail in production.
</rule>
<rule>Different provider families are the point: OpenAI's gpt-6-luna for the primary lens, Cursor's Composer family for the adversary. Both routes must be authorized for subagents by the Host route policy (`allowedModels` in ~/.dsh/profiles/web/cordis.patch.yml) and are exposed per call because the preset's `tool-subagent` row sets `modelSelection: true` and `modelDiscovery: true`; call `list_subagent_models` once when a route is in doubt.</rule>
<rule>Fallback: when one route is unavailable (provider not mounted, model rejected, not in the Session allowlist), dispatch that lens on the nearest reachable different family and declare the degradation (Independence: verified, degraded:same_family, or degraded:unknown_family). Never fall back to the primary reviewer's family while a different family is reachable, never refuse the review for routing reasons, and never silently imitate a second opinion.</rule>
<rule>Report collection: both reports arrive in this session automatically as subagent completion notices (no `reportToParent`, no `session_status` polling). A missing report at the approval gate is a coverage failure, not a clean result.</rule>
<rule>Every reviewer prompt is the filled vv-review reviewer_prompt_template (load the vv-review skill; role plan for the primary lens with the self_review checks appended to its brief, role adversarial for the second lens), never a paraphrase. Plan review has no code diff yet: per vv-review review_scope the review paths are the package files plus the code paths the plan names, and the preflight is spec_guard_lint plus spec_guard_census when the plan deletes or renames an exported surface. A fresh subagent inherits neither the chat history nor any skill, which is why the template, not a summary, goes into the prompt.</rule>
<rule>Triage the findings through the vv-review contract: verify every anchor with spec_guard_evidence (or a sed byte-compare) and reject failed anchors as REJECTED_EVIDENCE; safe_auto findings are fixed inline, then spec_guard_lint is re-run; gated_auto and manual findings are presented to the user at the approval gate as decision dossiers in the vv-review format; fyi findings are reported and never block.</rule>
<rule>Revision rounds: Tier 1-2 (sketch/standard): 1; Tier 3 (formal): 3; plus 1 operator-decision round on top. Budget exhaustion is reported with a closed reason code, never silently.</rule>
<rule>Record the review under .vvoc/specs/&lt;id&gt;/reviews/; deferred items go to reviews/deferred-findings.md and operator grants to reviews/grants.md.</rule>
</plan_review>

<approval_digest>
<rule>Immediately after the user approves and the saved plan status is set to &lt;status&gt;approved&lt;/status&gt;, call `spec_guard_approve` on plan.xml (tool from dsh-vv-spec-guard) and report the recorded digest prefix to the user. The same call pins every &lt;verification&gt;&lt;scenario&gt; file as a scenario:&lt;path&gt; entry; report the pinned count, and on a refusal for a missing scenario write it and approve again.</rule>
<rule>If spec_guard_approve is unavailable, say so explicitly in the approval message (approval-unverified). Never claim a digest-bound approval that did not happen.</rule>
<rule>spec_guard_approve refuses a plan with lint errors (scenario-carry and the other regression gates included) and lists them: fix the plan and ask for approval again. Never hand-edit approvals.json around a refusal.</rule>
<rule>Plan amendment (after a vv-spec amendment, references/amendment.md in vv-spec): change only the tasks the AMD-NNN &lt;affects&gt; names plus any it forces, keep existing T-NNN and AC-NNN ids stable (append new ones; list removed ones in the AMD), re-check requirement-coverage, e2e-scenario-coverage and plan-paths-subset, re-approve, and run spec_guard_approve on plan.xml so changed scenarios are re-pinned. A spec gap found while planning (a needed file outside &lt;paths&gt;, a requirement that cannot be covered as written) goes back to vv-spec amendment mode for an approved spec; never patch around it in the plan.</rule>
<rule>After any post-approval edit of plan.xml, setting the status back to draft is NOT enough: the file must be re-approved and spec_guard_approve re-run. The recorded digest is what makes stale edits detectable, so an edited approved plan without a fresh approval is a stale-approval error at execution.</rule>
</approval_digest>

<execution_handoff>
<rule>Save the plan to .vvoc/specs/&lt;id&gt;/plan.xml with top-level status draft.</rule>
<rule>After saving, run `spec_guard_lint` on the package and report its risk level and reasons. When plan_review triggers, dispatch the plan-level review BEFORE asking for approval.</rule>
<rule>Then present the plan file path, the lint risk level and reasons, and any decision dossiers, and ask the user to read/review the plan and explicitly approve it. Do NOT offer execution until the user approves the plan.</rule>
<rule>If the user requests changes, keep the plan status as draft, make the changes, re-run self-review and spec_guard_lint, save the updated plan, and ask for approval again.</rule>
<rule>After explicit user approval, update the saved plan file so the top-level status is &lt;status&gt;approved&lt;/status&gt;, then call spec_guard_approve on plan.xml and report the recorded digest prefix (or state approval-unverified explicitly when the tool is unavailable — see approval_digest).</rule>
<rule>Any post-approval edit to plan.xml restarts the approval path: set the status back to draft, make the edit, re-run self-review and spec_guard_lint, re-run the plan review when it still triggers, re-approve, and re-run spec_guard_approve. A status flip alone does not refresh the digest.</rule>
<rule>The execution model is fixed, not a menu: an approved plan is executed by vv-execute, whose controller role derives the execution manifest, gates it with the user, and spawns a dedicated executor managed session (session_spawn) that implements the tasks with subagents, verifies acceptance criteria, commits per task, and archives the package. This handoff is the only path this skill offers.</rule>
<rule>Never dispatch implementation subagents (vv-implementer, waves) from this planning session. Dispatching REVIEWER subagents is allowed only for the plan-level review in plan_review; never dispatch implementers. Never present same-session implementation as an option — it exists only inside vv-execute as an emergency degraded mode for when session_spawn is unavailable, gated there on explicit user approval. When the user asks how execution will run, state it: in a dedicated managed session via vv-execute.</rule>
<rule>After marking the plan approved and recording the digest, tell the user execution runs in a dedicated managed session via vv-execute and ask whether to start vv-execute now. If the user confirms, load the vv-execute skill (controller role) in this session — it will handle the manifest gate and spawn the executor. If the user defers, they can start vv-execute later (for example with the vv-execute panel button). Do NOT start implementation yourself.</rule>
</execution_handoff>

<task>
Your current task is the ongoing user request. Read .dsh/overlays/repo-runtime.md first. Read the approved spec at .vvoc/specs/&lt;id&gt;/spec.xml and verify its top-level status is approved. Check whether a sibling design-context.xml exists; if so, read it as explanatory context only (it does NOT override spec.xml). Load the plan template from references/plan-template.xml, populate &lt;spec&gt; and optionally &lt;design-context&gt; paths, map the architecture with unique M-&lt;Id&gt; tags; when the spec has &lt;impact&gt;, close the cross-scope fan-out (task scope, deletes/renames subset of the spec census set, consumer-coverage, scope-barrier waves, behavioral ACs for surface/policy); write detailed unique-tag tasks (T-NNN, AC-NNN, wave-N, dep-T-NNN) with GRACE headers in new-file snippets, apply self-review, save the plan as .vvoc/specs/&lt;id&gt;/plan.xml with top-level status draft, run spec_guard_lint and report the risk level and reasons, run the plan-level review with the adversarial lens when risk is mandatory or the spec is Tier 3 (triage anchored findings; fix safe_auto inline and re-run lint; keep gated_auto and manual findings for the approval gate as decision dossiers), ask the user to read/review and explicitly approve the plan, update the saved plan status to approved after approval, call spec_guard_approve on plan.xml and report the digest prefix (or state approval-unverified when the tool is unavailable), and then hand off to vv-execute — asking the user whether to start it now — with the fixed execution model in mind: an approved plan is always executed in a dedicated managed session spawned by vv-execute via session_spawn, never implemented in this session.
</task>
</skill>
