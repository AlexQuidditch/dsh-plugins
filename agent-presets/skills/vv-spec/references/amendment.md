# vv-spec — amendment mode and program re-entry

Load this file in Phase 0 when the request changes an approved spec, or creates or resumes a package of a program. It replaces Phases 1–9 for an amendment; program re-entry runs the normal phases with the additions below.

<amendment_mode>
<principle>An approved spec is the contract an executor is running against. Changing it is a new decision with its own record, not an edit: the spec carries what changed and why (&lt;amendments&gt;), the approved bytes it replaces (spec-before digest), and the plan tasks it affects. A later reader — reviewer, plan-close packet, a vv-reflect pass — sees the history in the spec itself, not only in grants.md.</principle>

<entry>
<rule>Amendment mode applies to a spec whose status is approved. A draft is simply edited. An applied spec is never amended: the change is a new package whose Phase 0 cites the applied one.</rule>
<rule>Triggers: the user asks to change an approved spec; vv-execute Path B ends with authorize and the decision changes the spec's requirements, paths, components, contracts or premises; vv-execute Path A's bounded delta touches spec bytes (vocabulary, a premise, a pseudocode literal); vv-plan finds a task that needs a file outside the spec &lt;paths&gt; (plan-paths-subset) or a requirement it cannot cover as written.</rule>
<rule>A discovery that needs new design the spec cannot absorb (an unknowable contract, a new consumer scope with its own decisions) is not an amendment: it is a program package (program_reentry below, vv-execute Path C).</rule>
</entry>

<steps>
<step name="snapshot">Pick N = number of existing reviews/amendment-* directories + 1. Copy spec.xml, plan.xml (when present) and design-context.xml (when present) to .vvoc/specs/&lt;id&gt;/reviews/amendment-N/&lt;name&gt;-before.xml. Read the approved spec.xml sha256 from approvals.json: it is this amendment's spec-before.</step>
<step name="reopen">Set the spec status to draft. Set the plan status to draft too when the plan will change. A running executor's validate-plan then stops on the draft or stale digest, which is the point: nothing executes against a contract under change.</step>
<step name="delta">Resolve only the triggering decision, as a card with options and your recommendation (dialogue_protocol), with the evidence that triggered it (addendum, dossier, live probe). Then re-enter the phase that owns each consequence, scoped to the delta:
  - a decision → Phase 5 for that fork only;
  - new or changed &lt;paths&gt; → recompute the tier floor (Phase 1 check) and, when a shared surface is touched, the final census and &lt;impact&gt; (Phase 7);
  - a changed or new REQ-NNN → its proof, actors and acceptance (requirements_format); a scenario that must change is listed for the card;
  - a corrected premise → record it as an IP-NNN with resolved-by.
Never widen the delta: a second, unrelated change is a second amendment.</step>
<step name="record">Append one AMD-NNN to &lt;amendments&gt; (spec-template.xml): trigger, reason, changes, spec-before, affects, re-review. spec_guard_approve refuses to re-approve changed spec bytes unless an AMD-NNN carries the replaced digest as spec-before, and spec_guard_lint reports a replaced digest with no record (amendment-unrecorded).</step>
<step name="check">Run self_review on the changed sections plus the core checks that span the spec (requirement mapping, paths, tier, proof), and spec_guard_lint; fix every error. Write reviews/amendment-N/spec.diff (and plan.diff once vv-plan has updated the plan).</step>
<step name="re-review">At Tier 3 or when spec_guard_lint reports risk mandatory, run a bounded delta review with both lenses through the vv-review contract (pass delta, the diffs as the review scope, the AMD-NNN as the brief) and record the lenses in AMD &lt;re-review&gt;. Only a Path A safe_auto delta (one mechanical correction, no contract or authorization change) may skip it, with "skipped: safe_auto — &lt;why&gt;" recorded. At Tier 1–2 the delta review is optional; record "none".</step>
<step name="approve">Present an AMENDMENT CARD: the trigger and decision in two lines; the five architect items (boundary, plugin contract, markup, tier, proof matrix), each "unchanged" or what changed; the spec diff summary by id (REQ, P, M, C, IP, CON); the plan tasks affected; scenarios that change (they are re-pinned with the plan); the re-review result. After explicit approval set the spec status approved and run spec_guard_approve on spec.xml.</step>
<step name="replan">Hand to vv-plan for a plan amendment: change only the affected tasks, keep existing T-NNN and AC-NNN ids stable (new ones are appended, removed ones are listed in the AMD), re-check requirement-coverage and plan-paths-subset, re-approve, and run spec_guard_approve on plan.xml (it re-pins the scenarios). vv-execute resumes at the stopped seam with a fresh validate-plan.</step>
</steps>

<rule>Path A from vv-execute stays bounded: when its delta touches spec bytes, the AMEND-GRANT line in grants.md and the AMD-NNN in the spec record the same change; the AMD &lt;trigger&gt; names the GRANT. The grant answer is the approval of both.</rule>
<rule>Grants (grants.md), decision dossiers (execution-decisions.md) and addenda (impact-addendum.xml) stay where vv-execute writes them; the AMD-NNN points at them through &lt;trigger&gt; instead of copying them.</rule>
</amendment_mode>

<program_reentry>
<principle>A program package spec is written against its charter: the program decided the cut, the package specifies one piece of it. Re-deciding the charter inside a package spec breaks the program's DAG and its seam contracts.</principle>
<rule>Entry: the user names a program package (P-&lt;Id&gt; of a .vvoc/programs/&lt;id&gt;/program.xml), the decomposition gate of an earlier spec produced the program, or vv-execute Path C hands over an emergent package.</rule>
<rule>Phase 0 reads program.xml: the package node's title, owns-components, seam-contract and depends_on, the program invariants, and the specs of the packages it depends on. Every package in depends_on must be applied before this spec is approved, or the card says why the sequence is safe; spec_guard_lint warns (program-sequence).</rule>
<rule>The spec carries &lt;program&gt; (the program.xml path) and &lt;package-id&gt; (P-&lt;Id&gt;) as top-level elements. Its components are the package's owns-components; its seam-contract becomes requirements (REQ-NNN, proven by actors where observable); the program invariants it touches become INV-NNN at Tier 3.</rule>
<rule>Path C adds a new P node to an approved program: the new node (title, owns-components, depends_on, seam-contract, status pending) is shown in the approval card and approved with the spec. Moving a component between packages or merging packages is a program decision: say so in the card and record it in the program's &lt;sequencing&gt;.</rule>
<rule>Keep the package node current: &lt;spec&gt; is this spec's path from the first save, &lt;status&gt; is spec-draft while the spec is a draft and spec-approved after its approval; vv-execute sets executing and applied. spec_guard_lint compares the node with the spec (program-link, program-status-drift).</rule>
</program_reentry>

<amendment_self_review>
<check>Amendment record: Does every re-approval of changed spec bytes have an AMD-NNN whose spec-before is the replaced approved digest, with trigger, reason, changes, affects and re-review filled? Is the before-snapshot in reviews/amendment-N/?</check>
<check>Delta scope: Does the amendment change only what its trigger requires? Are the tier floor, impact and proof matrix still right for the changed paths and requirements?</check>
<check>Program link: Does a program package spec carry &lt;program&gt; and &lt;package-id&gt;, does the package node point back at this spec with the right status, and are its depends_on packages applied (or the sequence explained)?</check>
</amendment_self_review>
