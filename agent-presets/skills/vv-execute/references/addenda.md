<addenda>
For a forced consumer change the plan did not name, or an undeclared deletion or rename. The answer is a controlled amendment, not operator chat and not a silent edit.

<intake>
The implementer returns BLOCKED with SCOPE_CASCADE_DISCOVERED and a payload: edge source → target, affected scope, why it is forced, the proposed minimal change. It never edits outside its `<scope>` and `<file>`. This is not a deterministic failure; do not retry blindly.

1. Append ADD-NNN to `.vvoc/specs/<id>/impact-addendum.xml` (`impact-addendum-template.xml` beside this file), with its `<wave>`.
2. Mark the affected seam blocked-on-addendum and notify the controller with session_send. That is awareness, not a gate.
3. Continue every unaffected wave.
4. Triage by vv-review authority. Lint forces gated when the addendum touches a protected path (schema, migration, auth, dependencies, config).
</intake>

<path_safe_auto>
Path A, safe_auto: one mechanical correction, same seam, no contract or authorization change.

1. Propose a minimal plan delta and ask ONE bounded question.
2. On grant, record in `reviews/grants.md`:
   `AMEND-GRANT <ISO-8601> task=<T-NNN> delta=sha256:<64hex> plan-before=<digest> plan-after=<digest> reason="<verbatim>"`
   `delta` is the sha256 of the canonical unified diff of the plan.xml bytes; before and after are the approvals.json digests.
3. If the delta also changes spec bytes, record it in the spec as AMD-NNN first (vv-spec `references/amendment.md`: trigger = the GRANT, re-review `skipped: safe_auto - <why>` or the lenses run). spec_guard_approve refuses changed spec bytes without it.
4. Apply the delta. The grant is the approval: spec_guard_approve records plan-after. Lint again and continue.

On deny, take `<path_gated>`. A grant covers its own delta only.
</path_safe_auto>

<path_gated>
Path B, gated_auto or manual: contract-level or cross-scope.

STOP the affected seam, not the whole plan. Write a decision dossier (vv-review `triage_bias` format) and escalate with ask_user_question:

- **authorize:** when the decision changes the spec, vv-spec amendment mode, then a vv-plan plan amendment. A plan-only decision needs plan re-approval, with re-review when risk is mandatory.
- **defer:** mark the addendum deferred with a named target. Consumer coverage shows a deferral, not a gap.
- **redesign:** `<path_emergent>`.

Do not pass the seam until it is resolved or deferred.
</path_gated>

<path_emergent>
Path C, emergent: unknowable without new design.

This is a new program package, not an amendment. Escalate; vv-spec (program_reentry in `references/amendment.md`) creates its spec bound to program.xml as a new P node with depends_on. The current plan records the deferral target and may close its own scope.
</path_emergent>

<limits>
- More than 3 addenda in one wave (the overlay may set another number) means the plan was under-specified: escalate to re-spec or a program with ADDENDUM_BUDGET_EXHAUSTED.
- Several addenda on one seam make ONE amendment or dossier, not N questions.
- User unavailable on a critical seam: park the addendum (escalated or parked), continue unaffected waves, never fabricate a decision.
- Resolved addenda feed the graph update at closeout and the census calibration.
</limits>
</addenda>
