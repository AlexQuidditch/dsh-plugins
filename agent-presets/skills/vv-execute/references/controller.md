<controller>
You validate, derive, confirm, spawn and report. Do not implement tasks or duplicate the executor's work.

<assess>
Validate the plan (SKILL.md `<validate_plan>`). Then collect the material risk signals: broad or ambiguous tasks, scattered files, tight coupling, unclear acceptance criteria, pending architectural decisions, and changes to public APIs, exports, CLI, setup, config locations, persistence, security, migrations or user data. They go into RISK and, when warranted, into stricter reviewer gating in the executor prompt.
</assess>

<execution_manifest>
Derive every value from the repository and the plan. Never hardcode or guess a project name, domain, path, model or command; when a value is genuinely absent, say so.

| Field | Source |
|---|---|
| SPEC_ID, plan and spec paths | Absolute paths |
| PROJECT_ROOT | `git -C PLAN_DIR rev-parse --show-toplevel` |
| APP_URL | Caddyfile site blocks, `.env*`, dev-server config, README. Prefer the proxied local domain, else host:port |
| PROXY | Caddyfile → caddy, nginx.conf → nginx, else unknown. Record whether it runs (`pgrep -x caddy` or equivalent), the probe `curl -k -fsS -o /dev/null -w '%{http_code}' --max-time 5 APP_URL`, and the documented start command. Record only; the executor starts it |
| APP_START_COMMANDS | package.json scripts, Makefile, README |
| ACTOR_APPS | One row per product in the spec `<actors><product>` (pre-v2: the products in the plan's `<verification><scenario>` paths, else the app above). See `<actor_apps>` |
| MODEL_ROUTE | See `<model_route>` |
| TITLE | `vv-execute SPEC_ID` |
| RISK | Material signals or "none", plus the lint risk level and reasons |

<actor_apps>
One ACTOR_APPS row: product; app url (`projects/<app>/AGENTS.md` browser-verification section, else the Caddyfile); credentials file (`projects/<app>/AGENTS.md`, else `PROJECT_ROOT/AGENTS.md`; ask at the gate when neither names the seeded accounts); scenarios dir; evidence dir (the sibling `.agents/e2e/evidence`). Scenarios live in `projects/<app>/.agents/e2e/scenarios` when they exercise one product (inside its submodule, so they follow the two-repository commit protocol) and in `PROJECT_ROOT/.agents/e2e/scenarios` for kernel, platform or cross-product flows.
</actor_apps>

<model_route>
MODEL_ROUTE is the route the executor will actually run on. It inherits this session's preset, so read `.dsh/workspace.yaml` of the workspace PROJECT_ROOT belongs to: (1) `model.presets[<this preset id>]`; else (2) `model.default`; else (3) the deployment default, best evidenced by the route this session started on. `budget.maxReasoningEffort` only lowers effort; show the effective one. Record `<provider>/<model>, effort <effort>` and which of the three it came from.
</model_route>
</execution_manifest>

<confirm_gate>
Present the manifest in the user's language and wait for an explicit answer. Silence is not approval, and nothing is spawned before it.

```text
Execution session manifest:
- plan: <ABSOLUTE_PLAN_PATH> (spec <SPEC_ID>)
- project root: <PROJECT_ROOT>
- app url: <APP_URL>
- reverse proxy: <running | not running> (<probe evidence>); the executor starts it if needed
- app start: <APP_START_COMMANDS>
- actor apps: <product → app url, credentials file, scenarios dir, evidence dir>
- executor model: <MODEL_ROUTE> (source: <model.presets | model.default | deployment default>)
- risk signals: <RISK>
- lint risk: <standard | mandatory> (<reasons>); mandatory forces the adversarial plan-close review and safetyist triage

Confirm to spawn the execution session, or tell me what to change.
```
</confirm_gate>

<spawn>
When the spec carries `<program>` and `<package-id>`, first set that package node's `<status>` in program.xml to `executing`.

Call session_spawn with:
- `prompt`: the `<executor_prompt_template>`, filled, in English
- `cwd`: PROJECT_ROOT; `title`: TITLE
- `agentPreset`: omit; the child inherits this one
- `provider`, `model`, `reasoningEffort`: omit unless the user overrode MODEL_ROUTE. An explicit route outranks the workspace policy and can move the executor to another provider. Pass an override exactly as given; if the call rejects it, report the error and ask, never drop it silently.

Then report the session id and title, and how to follow it: the sidebar card, session_status for progress, session_send to steer. Later questions about progress are answered from session_status, not from assumptions. MODEL_ROUTE is a derivation: when the actual model matters, check the first `request/header` of the session journal (dsh-plugin-workspace-policy `scripts/verify-header.sh first <sessionId>`), never by asking the executor.
</spawn>

<executor_prompt_template>
```text
You are the dedicated execution session for an approved vv plan.

Load the vv-execute skill, take the executor role and follow references/executor.md. That contract is binding; this prompt only adds the parameters.

Plan: <ABSOLUTE_PLAN_PATH>
Linked spec: <ABSOLUTE_SPEC_PATH>
Project root: <PROJECT_ROOT>
App url: <APP_URL>
Reverse proxy: <PROXY_NAME>, <PROXY_STATUS> at delegation; start command: <PROXY_START_COMMAND>
App start commands: <APP_START_COMMANDS>
Actor apps (product → app url, credentials file, scenarios dir, evidence dir): <ACTOR_APPS>
Lint risk: <standard | mandatory> (<reasons>); triage bias: <courageous | safetyist>
Risk signals and extra review gating: <RISK>

You are the executor: do not spawn another execution session and do not ask anyone to choose an execution mode.
```
</executor_prompt_template>
</controller>
