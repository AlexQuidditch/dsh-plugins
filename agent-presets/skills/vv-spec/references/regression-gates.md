# vv-spec — regression gates (lifecycle, persisted state, guarded scenarios, regression intake)

Load this file when a spec touches client state, routing, guards or the session (an overlay `&lt;vv-quality-gates&gt;&lt;lifecycle-surfaces&gt;` glob matches a path, or a requirement is about what a user sees after navigation), when its files read or write persisted client state, and always for a regression reported against a delivered package. spec_guard_lint enforces every rule below (rules lifecycle-matrix, persisted-state, regression-lesson-missing; plan side scenario-carry, scenario-unplanned, regression-scenario-missing), and spec_guard_approve refuses a spec with lint errors.

<why>
A delivered package broke two critical paths while every unit test, typecheck and curl was green: the chosen acting actor did not survive a page reload (the storage key gained a per-page-load prefix), and a cold load of a private deep link fell to /dashboard (the guard decided before the session settled). An e2e scenario that asserted the reload behavior already existed; nothing tied it to the code, so it was not run. Every scenario the package did run was "sign in, then navigate in the app": acceptance criteria come from the happy path, and the happy path never reloads, never opens a bookmark, never opens a second tab. These gates make the lifecycle a question the spec must answer and make existing scenarios a gate the plan must run.
</why>

<lifecycle_matrix>
<rule>A spec on a lifecycle surface answers every lifecycle variant of the overlay (default: reload, deep-link, new-tab, relogin, history, token-expiry) in &lt;lifecycle&gt;. Each &lt;LC-variant&gt; holds &lt;covered-by&gt; (the scenario paths that perform that variant and assert the outcome) or &lt;excluded&gt; (why the variant cannot change the outcome). The operator approves the exclusions with the spec; "not relevant" without a reason is not an answer.</rule>
<rule>Ask the variants in the interview as ONE question per affected requirement, with your recommendation: "After &lt;the outcome&gt;: what must the user see after a hard reload? after opening this URL cold from a bookmark or a pasted link? in a second tab? after signing out and in? after Back/Forward? when the token has expired?" Each answer is either an acceptance clause of the requirement or an NG with a revisit trigger.</rule>
<rule>Tag the requirement: &lt;surface&gt;client-state | routing | session | auth | guard&lt;/surface&gt;. The tag alone makes the lint require the matrix, even when the paths do not match a surface glob.</rule>
<rule>Search the scenario dirs for scenarios that already perform a variant on this surface (grep for reload, deep link, the route, the storage key). Reuse them in &lt;covered-by&gt;; write a new scenario only for a variant nothing covers. A named scenario that does not exist yet is only a warning at spec time: vv-plan writes it before plan approval (scenario-first), and spec_guard_approve refuses the plan while it is missing — so name its final path now.</rule>
</lifecycle_matrix>

<persisted_state>
<rule>The lint scans the spec's &lt;paths&gt; files for persisted-state APIs (localStorage, sessionStorage, IndexedDB, document.cookie and the overlay's list). When it finds any, &lt;persisted-state&gt; declares every key the change reads or writes as PS-NNN: &lt;key&gt;, &lt;store&gt;, &lt;format-change&gt; yes|no. When nothing about stored values changes, &lt;unchanged&gt; with the reason is enough.</rule>
<rule>A stored-format change is a migration. Values written by the previous build are still in users' browsers: &lt;compat&gt; says how they are read or migrated (never silently discarded or overwritten by a default), and &lt;covered-by&gt; names a scenario that seeds the previous format, reloads, and asserts the user keeps their state. A key prefix, a new separator, a renamed key and a changed JSON shape are all format changes.</rule>
<rule>Scope the lifetime explicitly: per page load, per tab (sessionStorage), per browser (localStorage), per account. A value meant to survive a reload is never derived from something regenerated on every load (crypto.randomUUID() at module or store creation).</rule>
</persisted_state>

<scenario_guards>
<rule>Every e2e scenario file carries a &lt;scenario-guards&gt; header block (unique tags, no attributes) right under its title: &lt;paths&gt; (globs of the code whose change must re-run it, one per line), &lt;critical&gt;yes&lt;/critical&gt; for critical user paths (sign-in, acting context, private routing, money), &lt;lifecycle&gt; (the variants its steps really perform), and &lt;regression-of&gt; (the package whose escaped regression it was written for, when it was). The plan lint selects scenarios by &lt;paths&gt; (scenario-carry); a scenario without the header guards nothing.</rule>
<rule>When this spec's &lt;paths&gt; touch code that an existing scenario asserts behavior of but that scenario has no header, add the header now (it is a .agents/e2e file, not a product path) and tell the user which scenarios you annotated.</rule>
</scenario_guards>

<regression_intake>
<rule>When the request is a regression the operator found in a delivered package, before Phase 1: (1) reproduce it and name the regressed package; (2) find the scenario that should have caught it — it may already exist; (3) write or fix that scenario with a &lt;scenario-guards&gt; header whose &lt;regression-of&gt; names the package and whose &lt;paths&gt; cover the broken code; (4) run vv-reflect for the lesson, with &lt;guard-scenario&gt; naming that scenario and &lt;applies-to-paths&gt; the broken code; (5) then specify the fix with &lt;regression-of&gt; and a &lt;lessons&gt; ref to the lesson.</rule>
<rule>A one-line fix still goes through a package when the regressed path is critical: the value is the scenario and the lesson, not the size of the diff.</rule>
<rule>Tell the user why the existing gates missed it (no scenario, scenario not selected, variant not performed, evidence gap accepted silently). That answer is the input to vv-reflect.</rule>
</regression_intake>

<self_review>
<check>Lifecycle: If any path is a lifecycle surface or any REQ carries a &lt;surface&gt;, does &lt;lifecycle&gt; answer every variant with an existing (or plan-written) scenario or a real exclusion reason?</check>
<check>Persisted state: Is every key the change reads or writes declared? Does every format change have &lt;compat&gt; and a scenario that starts from the previous format?</check>
<check>Guarded scenarios: Did you search for existing scenarios on these paths and give the ones you rely on a &lt;scenario-guards&gt; header?</check>
<check>Regression: For a regression fix, do &lt;regression-of&gt;, the lesson ref and the regression scenario exist?</check>
</self_review>
