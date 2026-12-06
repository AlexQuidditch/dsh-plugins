# vv-spec — Tier 3 (formal)

Load this file in Phase 1 when the tier is 3, together with references/interview.md. It adds the Tier 3 interview questions, sections and checks.

<tier_formal>
<when>Floor 3 (SKILL.md tier_signals): data, schema or migration; identity, sessions or permissions; money; or a change to an existing platform contract — a bug is costly or a revert does not undo it.</when>
<artifacts>Tier 2 artifacts plus the template's Tier 3 sections: &lt;invariants&gt; (INV-NNN with statement and checked-by), &lt;rollback&gt;, &lt;failure-modes&gt; (FM-NNN with failure, detection, mitigation), and &lt;migration&gt; when &lt;paths&gt; touch migrations, db/schemas, drizzle or .sql.</artifacts>
<interview>Full decision tree walk plus formal verification questions (invariants, failure modes, recovery procedures).</interview>
<review>Tier 2 review plus: the adversarial design lens before spec approval (design_premortem); a plan-level AI review before plan approval; and the formal verification pass at plan close (formal_verification below).</review>
<design-context>Always created.</design-context>
<handoff>After approval, invoke vv-plan, then vv-execute with verification gates.</handoff>
</tier_formal>

<formal_rules>
<rule>Tier 3 content lives in the template's Tier 3 sections, never in ad-hoc elements. Their interview questions (invariants, failure modes, rollback, migration) are part of the Tier 3 decision tree, and spec_guard_lint reports an empty Tier 3 section as tier-formal-sections.</rule>
<rule>For Tier 3 (formal): pseudocode is recommended for ALL key logic branches. Prose provides the contract; pseudo-code provides the executable interpretation.</rule>
<rule>Tier 3: every INV-NNN that must hold after the change is also reachable from a requirement's acceptance.</rule>
<rule>For Tier 3 / mandatory-risk, dispatch the adversarial design lens (vv-review) to attack the design for missed consequences before approval — a different model family, not self-review.</rule>
<formal_verification>
<principle>The formal verification pass is not a separate review: it is the INV-NNN obligations carried through the existing gates, so it runs without the architect reading diffs.</principle>
<rule>Every INV-NNN has a &lt;checked-by&gt; that names an executable check (a test, a property test, a SQL assertion, a command with its expected exit code) — never "manual review" or "code inspection".</rule>
<rule>Every INV-NNN is reachable from a REQ-NNN acceptance, so vv-plan maps it to tasks through &lt;requirement-coverage&gt;, and spec_guard_lint requirement-attainment at plan close demands an exit-0 receipt for those tasks.</rule>
<rule>The plan-close review runs with bias safetyist and includes the adversarial lens (vv-review); degraded independence blocks clearance at Tier 3.</rule>
<rule>Each FM-NNN &lt;detection&gt; names a signal an agent can observe (a log line, a metric, a failing check), and &lt;rollback&gt; names the commands, in order, including the submodule-then-gitlink order for two-repository work.</rule>
</formal_verification>
</formal_rules>

<formal_self_review>
<check>Tier-appropriateness: For Tier 3, are invariants and failure modes explicit? Are invariants, rollback, failure-modes (and migration when schemas or migrations change) filled?</check>
<check>Formal verification: Does every INV-NNN &lt;checked-by&gt; name an executable check, and is every INV-NNN reachable from a REQ-NNN acceptance? Does every FM-NNN &lt;detection&gt; name an observable signal?</check>
</formal_self_review>
