# vv-spec — design reasoning for cross-scope changes

Load this file in Phase 5 when the spec has (or will have) &lt;impact&gt;: the consequence inventory comes BEFORE the approach fork, and the pre-mortem runs in Phase 6 before approval. It also governs composing &lt;design&gt; in Phase 7.

<design_reasoning>
<principle>For cross-scope changes (spec has &lt;impact&gt;), the design must REASON about consequences BEFORE committing to an approach — not discover them in execute. This is the generative half; census/GRACE/invariant gates are the verifying half. Capture the reasoning in a &lt;design&gt; section per references/design-template.xml. These mechanisms elicit consequence/failure/consumer reasoning that a bare "design X" prompt does not activate.</principle>

<consequence_first>
<rule>Before choosing the approach, build a consequence inventory: STRUCTURAL (run spec_guard_census — who consumes the changed surface), SEMANTIC (run spec_guard_grace at-risk — which GRACE invariants mention the change), BEHAVIORAL (implicit premises riding the wiring — interview), FUTURE (what this makes harder later).</rule>
<rule>When the change touches files that carry GRACE markers, the touched files own the markup contract too: a modified file must not gain a NEW structural violation (unpaired START_/END_ marker, COMPLEXITY_SCORE above 7 without block markers, MODULE_MAP entry whose symbol no longer exists). Check with spec_guard_grace mode=audit before declaring the spec ready; a regression there is a spec defect, not a cleanup task for execute.</rule>
<rule>Every consequence must be accounted for — cover, defer (named target), or redesign. None silently ignored. The inventory is evidence-backed (census/GRACE output), not hand-waved.</rule>
</consequence_first>

<consumer_driven>
<rule>For a shared-surface change, design FROM consumer needs, not producer convenience. For each consumer scope (from the census), record a consumer contract (CON-NNN, not CC-NNN — the plan's consumer-coverage entries are CC-NNN and point at these): what it needs from the surface, and how the design satisfies it. Each contract whose need the design promises to meet is also reachable from a REQ-NNN, and the plan's &lt;consumer-coverage&gt; names it in &lt;contract&gt;; spec_guard_lint reports a contract no plan entry covers (consumer-contract-coverage). This inverts the CURRICULUM failure (designed the curriculum tree without asking what examinations/schools/students needed).</rule>
<rule>A consumer whose needs the design does not satisfy is a consequence to resolve, not an afterthought.</rule>
</consumer_driven>

<strangler_preference>
<rule>For shared-surface REPLACEMENT/REFACTOR, prefer strangler-fig over big-bang when coexistence is feasible: build the new surface ALONGSIDE the old, migrate consumers ONE AT A TIME, then retire the old surface only when spec_guard_census shows ZERO remaining consumers. Demolition moves from the first step to the LAST, census-gated.</rule>
<rule>Why: each migration step has a bounded, known consequence set; a missed consumer stays on the old surface (which still works), so a cascade is physically impossible while the old surface lives. Big-bang's consequence set is all consumers at once — unbounded.</rule>
<rule>Record the decomposition strategy (strangler | big-bang | single-package) + rationale. Choose big-bang only when the change is atomic or coexistence is impossible, and then with the full consequence inventory. Strangler requires a coexistence mechanism (dual-read/write, routing, adapter) — name it.</rule>
</strangler_preference>

<design_premortem>
<rule>Before approval, run a design pre-mortem: "assume this design ALREADY caused a cascade in execute — what was the missed consequence?" Prospective hindsight licenses finding problems that "will this work?" optimism hides. Record assumed-failure + missed-consequences + resolution in &lt;design&gt;&lt;premortem&gt;.</rule>
<rule>For Tier 3 / mandatory-risk, dispatch the adversarial design lens (vv-review) to attack the design for missed consequences before approval — a different model family, not self-review.</rule>
</design_premortem>
</design_reasoning>

<design_format>
<rule>The &lt;design&gt; section (for cross-scope changes) is a top-level spec element per references/design-template.xml: consequence-inventory (structural/semantic/behavioral/future), consumer-contracts (CON-NNN), decomposition strategy (strangler/big-bang/single-package + rationale), and pre-mortem. See design_reasoning.</rule>
</design_format>

<design_self_review>
<check>Design reasoning (cross-scope): Is the consequence inventory evidence-backed (census + GRACE) with every consequence accounted for? Are consumer contracts present for shared-surface changes? Is the decomposition strategy explicit (strangler preferred when coexistence feasible)? Was a pre-mortem run (adversarial lens for Tier 3)?</check>
<check>Contracts: Is every CON-NNN reachable from a requirement?</check>
</design_self_review>
