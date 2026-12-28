---
name: vv-execute
description: Use when given a path to an approved plan.xml, to get it implemented — validates the plan, confirms an execution manifest with the user, then hands execution to a dedicated managed session (session_spawn) that walks the tasks with subagents, verification, reviews and commits
---

<skill vv-execute>
<identity>
Get an approved `.vvoc/specs/<id>/plan.xml` implemented. An approved plan is ALWAYS executed in a dedicated managed session. Never offer, recommend or weigh another execution mode.
</identity>

<role_routing>
| You are | How you know | Read now |
|---|---|---|
| **Executor** | Your session prompt opens with "You are the dedicated execution session" | `references/executor.md` |
| **Controller** | Everything else | `references/controller.md` |

- The controller validates, confirms the manifest with the user, spawns the executor and reports the session id. It never implements plan tasks.
- The executor runs the plan. It never spawns another executor and never asks anyone to choose how to execute.
- Emergency only: when session_spawn is genuinely unavailable or its config denies the project root, the controller says so at the gate and may run the executor role in this session after explicit user approval. Do not mention this while session_spawn works.
- Change no files before the user confirms the manifest (controller) or before the plan validates (executor).
</role_routing>

<references_loading>
A loaded reference is as binding as this file. Load the others only when their moment comes:

| File | Load when |
|---|---|
| `references/actor-runs.md` | The plan names any scenario: before the first code commit |
| `references/addenda.md` | An implementer returns SCOPE_CASCADE_DISCOVERED, or a deletion or rename is undeclared |
| `references/closeout.md` | All tasks are committed |
</references_loading>

<architecture_primer>
- Read `.dsh/overlays/repo-runtime.md` first. It owns GRACE markup, CLASSIFY_BOUNDARY, unique-tag, scaffold and graph rules. Do not assume `.agents/skills/mode-*` are loaded. When the plan touches assembly or boundaries, also read `.agents/shared/plugin-architecture-primer.md`, `golden-backend-assembly.md` and `golden-frontend-assembly.md` in that directory.
- Live code under `packages/` and `projects/` is the source of truth. Package manager: pnpm. Take tool versions from the repository pins (`.bun-version`, `packageManager`), never from this skill.
</architecture_primer>

<language>
- Prompts, artifacts and commit messages are in English. Use the user's language only in dialogue.
</language>

<spec_guard_verdicts>
- `spec_guard_*` tools decide what they check. An error is a hard stop: report the exact message, fix its cause, never argue it away or restate it as a pass. If a tool is unavailable or fails to run, say so; never claim a verdict that did not run.
</spec_guard_verdicts>

<validate_plan>
Both roles run this. Stop and report with line numbers when any check fails. Never repair, convert or approve a plan yourself.

1. `plan.xml` is readable, has a `<plan>` root and sits beside `spec.xml` in an active `.vvoc/specs/<id>/`. Reject anything under `archive/`. Its `<spec>` path points to that `spec.xml`.
2. The top-level `<status>` of both files is `approved`. Draft: ask for approval first. Applied: already done, do not re-execute. Missing or anything else: invalid.
3. `<tasks>` has at least one task. Each task has a unique `T-NNN`, a non-empty `<title>` and `<file>`, a `<snippet>` (may be empty) and `<acceptance>` with at least one criterion.
4. Run `spec_guard_lint` on the package directory; it covers both files.
   - `stale-approval`, `scenario-stale-approval`: hard stop until spec_guard_approve re-approves.
   - `scenario-unpinned`: hard stop, unless it is only a warning on a plan approved before scenario pinning.
   - `approval-unverified`: report it and continue.
   - Tool unavailable: say so and continue on the structural checks alone.
5. Record the lint risk line, for example `risk: mandatory (auth_secrets_permissions: <file>)`. Bias is **safetyist** when risk is mandatory, the spec is Tier 3 (`<tier><level>` 3, or `formal` in pre-v2 specs) or the user asks for it; otherwise courageous. Mandatory risk or Tier 3 also requires the adversarial lens at plan close.
6. Resolve PROFILE from the plan's `<verify_overlay_profile>`. Empty or missing means `baseline`. Allowed: baseline, domain-feature, platform-extension, migration, app-assembly. Anything else is a hard stop.

A sibling `design-context.xml` is background for reviewers, never a source of requirements.
</validate_plan>

<grep_helpers>
Replace T-NNN with the task id. `PLAN` and `SPEC` are the file paths.

```bash
sed -n '1,20p' PLAN | grep -E '<status>|<spec>'                        # lifecycle status, linked spec
sed -n '1,20p' SPEC | grep '<status>'                                  # spec status
sed -n '/<meta>/,/<\/meta>/p' PLAN                                     # summary, waves, overlay profile
sed -n '/<architecture>/,/<\/architecture>/p' PLAN                     # modules, files, contracts
grep -E '<T-[0-9]{3}' PLAN                                             # tasks in the plan
grep -E '<T-[0-9]{3}|<dep-T-' PLAN                                     # dependency graph
sed -n '/<T-NNN>/,/<\/T-NNN>/p' PLAN                                   # one whole task
sed -n '/<T-NNN>/,/<\/T-NNN>/p' PLAN | sed -n '/<acceptance>/,/<\/acceptance>/p'   # one element of a task
grep '<path>' PLAN                                                     # every file path
grep '<command>' PLAN                                                  # every verification command
```

An empty result is a failed lookup, not an empty plan: `sed -n` exits 0 without a match. A legacy plan has no `<T-NNN>` tags: use the range `/<id>T-NNN<\/id>/,/<\/task>/` with `<criterion>` and `<task_id>` children.
</grep_helpers>
</skill>
