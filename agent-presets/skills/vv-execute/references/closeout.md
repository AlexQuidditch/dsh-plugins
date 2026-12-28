<closeout>
Run in this order after the last task commit. Any failed step stops the closeout: report it, never mark applied or claim completion. If a review or a run leads to a code change, commit it and start again from step 1: evidence must be newer than the code.

1. **Overlay.** `VV run --spec SPEC --overlay` exits 0 on the final code (`VV` as in `references/executor.md` `<vv_script>`).
2. **Actor runs.** Run every scenario the plan names (`references/actor-runs.md`), then the plan-close review with its blind replays (`references/executor.md` `<review_gating>`).
3. **Architecture graph.** If the plan added or removed an extension point, a DomainRoot or DomainFrontend module, or a product assembly node, update `docs/plugin-architecture-graph.xml` per `.agents/skills/graph-protocol/SKILL.md`. Otherwise skip.
4. **prepare-archive gate.** All of these hold:
   <prepare_archive_gate>
   - Every task command and the overlay command are GREEN, and every task's target files are changed in the committed diff.
   - Every task `<verification><scenario>` has an e2e or probe receipt with exit_code 0 whose head_oid is at or after the last commit touching the files of the requirement's covering tasks.
   - spec_guard_lint with receipts reports no errors. Fix `requirement-attainment` and `requirement-e2e-evidence` before the ledger review; `actor-run-stale`, `scenario-stale-approval` and `scenario-regression` are hard stops.
   - Every coverage ledger Result is cleared or degraded_cleared, and with mandatory risk or Tier 3 the adversarial reviewer took part.
   - When the spec has `<requirements>` or `<impact>` consumers: a vv-review `goal_attainment` review produced `reviews/goal-attainment.xml`, where every REQ-NNN and every consumer scope is attained with receipt evidence or deferred (requirements per the plan's `<requirement-coverage>`, consumers with a named target).
   </prepare_archive_gate>
5. **Resolve the destination** `.vvoc/specs/archive/<id>-<timestamp>/`. Create `archive/` if missing. Never overwrite an existing archive.
6. **mark-applied.** Set the top-level `<status>` of spec.xml and plan.xml to `applied`. When the spec carries `<program>` and `<package-id>`, set that node's `<status>` in program.xml to `applied` and its `<spec>` to the archived path.
7. **Archive.** Move the whole `.vvoc/specs/<id>/` directory. If the move fails, report both paths.
8. **Archive commit.** One separate commit with the status changes, the move, receipts.jsonl, `reviews/` and program.xml, under the same git rules as task commits. Stage by explicit path with plain git; the guardrail scan is for task commits.
9. **Summary** in the user's language: tasks completed, files created and modified, acceptance result, scenario files added, accepted gaps, the archived spec and plan paths. Add one line of numbers from spec_guard_metrics on the archived package when it is available; do not judge by them.
10. **Lessons.** The plan-close review already ran; do not offer another. If the package holds durable evidence (a failed and fixed actor run, an addendum, an AMD-NNN, a grant or dossier, a deterministic failure, a trap hit twice), list the candidates and ask whether to run vv-reflect in package mode on the archived path. Otherwise end with the summary.
</closeout>
