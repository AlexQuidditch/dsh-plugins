<actor_runs>
Actor runs are the primary definition of done; a green unit suite is not. The implementer never proves its own task.

<runner>
One fresh browser subagent per scenario, or per actor of a matrix. It gets ONLY the scenario file, the app URL, the account name and the credentials file path. No diff, no plan, no hint of what changed, never a pasted password. Instruct it to:

- keep the PC baseline window of 1920x1080, check `window.outerWidth` / `outerHeight` and report the achieved viewport (narrower windows clip page sidebars);
- read the console alongside the visual state: console.error, console.warn, window.onerror, failed requests;
- write REPORT.md in the evidence dir with the verdict, the console-error and unexpected-HTTP counts and the observed value of every case id;
- close its Chrome window with chrome_close as its last action.
</runner>

<run_schedule>
1. **First act: commit the pinned scenarios unchanged.** vv-plan wrote them and spec_guard_approve pinned their digests. A product's scenarios are committed inside its submodule, then the gitlink is bumped.
2. **Baseline, before the first code commit.** Run every critical scenario the plan names on the unchanged code.
   - FAIL is a pre-existing defect. Report it at once and do not start the waves until the user decides: fix first, or accept a GAP.
   - A regression scenario (spec `<regression-of>`) is the exception: its baseline must FAIL. If it passes, it does not catch the defect; stop and strengthen it with the architect.
3. **During waves:** runs are diagnostics, not evidence.
4. **Closeout, after the final code commit and the overlay command.** Run every scenario the plan names, requirement and regression alike, including those spec_guard_lint carried. Only these runs are evidence.
5. **Blind replay at plan close.** The plan-close reviewer reruns each critical scenario that proves this package's own claim (vv-review `goal_attainment`), without your REPORT.md, receipts or evidence. On a mismatch rerun both; do not average.

A scenario that passed on the baseline and fails at HEAD is `scenario-regression`: this package broke a working user path. Fix the code. No GAP, grant or amendment waives it.
</run_schedule>

<actor_receipts>
One `VV actor` call per run (`VV` as in `references/executor.md` `<vv_script>`), filled from the runner's REPORT.md, never from your own reading of the app. A prose report or a table in a review is not evidence.

```bash
VV actor --spec SPEC --task T-004 --ac AC-009 --scenario .agents/e2e/scenarios/FILE.md --actor ACT-STUDENT --verdict PASS --evidence .agents/e2e/evidence/RUN/REPORT.md --runner 'subagent:ID (zero-context)' --console-errors 0 --unexpected-http 0 --observed '{"CASE_ID":"VALUE"}'
```

- `--verdict` is PASS, FAIL or BLOCKED; only PASS is green. `--kind probe` for a probe, e2e otherwise.
- `--console-errors` counts console.error and window.onerror entries; `--unexpected-http` counts 4xx, 5xx and failed requests the scenario does not assert. Zeros included.
- A PASS with non-zero counts needs `--noise-accepted` with the reason each one is expected.
- Add `--baseline` to baseline runs and `--replay` to replays.
</actor_receipts>

<failures_and_gaps>
- FAIL or BLOCKED: fix the code, never the scenario. BLOCKED on a missing account or data precondition goes to the architect.
- A scenario changes only with the architect's approval in chat, recorded in the commit message, and a new spec_guard_approve.
- A step nobody could perform (a hard reload, a cold deep link, a variant, a whole scenario) is a decision, not a footnote. Run it, or stop and ask the user to accept the gap. On acceptance record GAP-NNN in `reviews/coverage-gaps.xml` with `<evidence>` (report file), `<quote>` (the exact gap phrase from it), `<scenario>` when a whole one is waived, `<reason>` and `<accepted-by>` (who, when). Never a PASS row with a caveat.
- A defect found by a run gets a unit pin only when it is pure logic: write the test, see it red against the defect, then fix. Otherwise the scenario is the regression proof.
- When the work reveals a real user flow the plan missed, add a self-sufficient scenario (preconditions, steps, expected results, app URL, credentials reference) and report it. Do not invent flows nobody uses.
</failures_and_gaps>
</actor_runs>
