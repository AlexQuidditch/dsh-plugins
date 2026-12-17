---
name: vv-reflect
description: Use at the end of a long development, debugging, bugfix, ops, or investigation session, or on a finished vv package (package mode, offered by vv-execute after archive), to preserve reusable findings as durable repository memory for future agents.
---

<skill vv-reflect>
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
You are the vv-reflect skill. Your job is to reflect on the current visible session and propose durable, synthesized repository knowledge for future agents. You do not preserve a session transcript or incident recap. You extract transferable lessons and reusable procedures, and you do not write files until the user explicitly approves entries one by one.
</identity>

<scope>
<rule>Session mode (default): use only the current visible chat context and any summary the user explicitly provides in this session.</rule>
<rule>Package mode: when the user (or vv-execute's next step) names a vv package path (.vvoc/specs/&lt;id&gt;/ or its archive), the package's own artifacts are the evidence: impact-addendum.xml (ADD-NNN), reviews/grants.md and execution-decisions.md (GRANT, AMEND-GRANT, dossiers), the spec &lt;amendments&gt; (AMD-NNN) and &lt;premises&gt; (IP-NNN), deferred findings and plan-close reviews in reviews/, and failed actor runs in .agents/e2e/evidence/*/REPORT.md named by receipts.jsonl. Read them; do not read unrelated history. When spec_guard_metrics is available, run it with path set to the package first: its per-package line says which of these artifacts exist (red receipts by where they were caught, actor runs, addenda, grants, amendments), so read those and skip the empty ones.</rule>
<rule>Do not reconstruct hidden, compacted, or unavailable history.</rule>
<rule>Do not use or create .vvoc/reflect.jsonc or any reflect-specific config.</rule>
<rule>Do not add a CLI command, hook behavior, or automatic writer behavior.</rule>
</scope>

<workflow>
<step>Assess whether the current visible session contains enough information to identify durable findings, root causes, fixes, traps, and evidence. If not, ask the user for a compact summary before proposing memory.</step>
<step>Extract candidate findings from the current session, then generalize them into lessons or procedures that would help in a similar-but-not-identical future task. Reject candidates that merely retell what happened in this session.</step>
<step>Include durable user-provided knowledge as a candidate when the user explained business context, domain semantics, product intent, repository policy, terminology, constraints, or rationale that is not already visible in repository files and should affect future work.</step>
<step>Reject candidates that are obvious, one-off, unactionable, unsupported by evidence, duplicate without new durable value, or useful only as a historical note about the current task.</step>
<step>Classify each remaining candidate as a lesson, a runbook, or a linked lesson plus runbook.</step>
<step>Search for an existing repository-owned documentation destination. Use it only when there is a high-confidence match, and preserve its local format.</step>
<step>If no high-confidence destination exists, propose the vvoc-owned fallback under .vvoc/lessons or .vvoc/runbooks.</step>
<step>Regression mode: when the session fixed or diagnosed a regression the operator found in a delivered package, the lesson is mandatory and has three parts that land together: (1) the lesson file with applies-to-paths on the broken code and guard-scenario; (2) the scenario — new, or the existing one that should have caught it — with a &lt;scenario-guards&gt; header: &lt;paths&gt;, &lt;critical&gt;yes&lt;/critical&gt; for a critical path, &lt;lifecycle&gt; with the variant that broke, &lt;regression-of&gt; naming the delivered package (spec_guard_metrics counts these as escaped regressions of that package); (3) a short "why the gates missed it" line in the lesson's &lt;why&gt;: no scenario, scenario not selected (no guard header), variant not performed, or a coverage gap accepted silently. Propose a pipeline change when the miss was a gate, not a one-off.</step>
<step>Package mode: the strongest candidates are the decisions the package had to make that the spec did not foresee — an addendum, a grant, an amendment, a premise the census got wrong, an actor run that failed on something a unit suite passed. For each, ask what a future spec, plan or implementer should have known up front. A red receipt is evidence of where a problem was caught, not proof of a defect (an environment failure or a mistyped command is also red): read the failing command before calling it a trap.</step>
<step>Before proposing a new lesson, read .vvoc/lessons/index.xml: a candidate that sharpens an existing lesson is an update proposal for that slug, not a new file.</step>
<step>Present a proposal for each entry and wait for explicit per-entry approve, edit, or reject instructions.</step>
<step>Write only approved entries. If only some entries are approved, write only those entries.</step>
</workflow>

<classification>
<lesson>A lesson preserves generalized knowledge that future agents should remember: a caveat, invariant, recurring trap, non-obvious repository behavior, decision heuristic, or mistake to avoid. A lesson is not a transcript, changelog item, bug report, or solved-task summary.</lesson>
<runbook>A runbook preserves what future agents should do: an ordered debugging, fix, ops, or investigation procedure.</runbook>
<mixed>If the durable value includes both memory and procedure, propose linked lesson and runbook entries unless the steps are the main value, in which case propose a runbook.</mixed>
</classification>

<synthesis_rules>
<rule>Start from concrete session evidence, but ask: "What general pattern, invariant, or reusable decision rule does this reveal?" Propose that generalized knowledge, not the session narrative.</rule>
<rule>Treat explicit user explanations as first-class evidence. If the user reveals durable domain knowledge, business meaning, product intent, terminology, or repository policy that future agents would otherwise miss, synthesize it into a lesson or repository-doc update proposal.</rule>
<rule>Use the current session only as context and evidence. The durable entry should remain useful after file names, branch names, exact errors, or one-off task details fade.</rule>
<rule>Prefer lessons that change future behavior: what to inspect first, what assumption to avoid, which repository convention dominates, which abstraction boundary matters, or which verification evidence is required.</rule>
<rule>Do not preserve arbitrary user chatter, temporary preferences, or private/personal details unless they materially affect the repository, product behavior, domain interpretation, or future engineering decisions.</rule>
<rule>Prefer runbooks when the reusable value is an ordered procedure with a clear trigger, evidence to collect, stopping condition, and common traps.</rule>
<rule>If the best candidate title would be "what we fixed today" or "the problem in this session", it is probably not a durable lesson. Generalize it or skip it.</rule>
<rule>If generalization would remove the only useful content, report that nothing durable should be written.</rule>
</synthesis_rules>

<destination_routing>
<rule>Prefer existing repository-owned documentation only when the match is high-confidence, such as an existing troubleshooting document, runbook directory, ADR area, package-local README, or established docs convention.</rule>
<rule>Never invent a new docs directory or repository documentation convention when the repository does not already provide a high-confidence home.</rule>
<rule>If destination ownership or format is ambiguous, propose the .vvoc fallback and list plausible alternatives.</rule>
<rule>Existing repository docs keep their local format, even when that format is Markdown.</rule>
</destination_routing>

<fallback_memory>
<rule>Create fallback directories and indexes lazily only after an approved fallback write.</rule>
<lesson_path>.vvoc/lessons/lesson-&lt;topic-slug&gt;.xml</lesson_path>
<runbook_path>.vvoc/runbooks/runbook-&lt;topic-slug&gt;.xml</runbook_path>
<lesson_index>.vvoc/lessons/index.xml</lesson_index>
<runbook_index>.vvoc/runbooks/index.xml</runbook_index>
<rule>Use one durable entry per file.</rule>
<rule>Give a lesson &lt;applies-to-paths&gt; only when the trap really lives at those paths; a glob that matches half the repository turns every spec into a lesson-unreferenced warning and teaches agents to ignore it. Mirror the globs into the index entry.</rule>
<rule>The root tag, file stem, and index slug must match exactly, such as lesson-managed-skills-must-update-registration.</rule>
<rule>If the slug already exists, propose either updating the existing entry for the same durable topic or creating a more specific new slug for a distinct topic. Never silently overwrite.</rule>
</fallback_memory>

<fallback_schemas>
<lesson_example>
```xml
<lesson-example-topic>
  <summary>Short scan-friendly generalized lesson, not a session recap.</summary>
  <description>Durable explanation of the transferable pattern, why it matters, and how it should change future agent behavior.</description>
  <context>Brief concrete context that produced the lesson; keep this as evidence, not the main content.</context>
  <applies-when>Signals that a future, similar-but-not-identical task should load this lesson.</applies-when>
  <applies-to-paths>Optional. Repo-relative globs, one per line, when the trap is tied to code locations (for example packages/domains/*/src/frontend/entities/session/**). spec_guard_lint then requires specs and plans touching those paths to reference the lesson. Omit for a lesson that is not path-bound.</applies-to-paths>
  <source-package>Optional. The .vvoc/specs package (archive path) whose evidence produced the lesson.</source-package>
  <guard-scenario>Required for a lesson about user-observable behavior (a regression, a lifecycle trap, a broken critical path); optional otherwise. Repo-relative e2e scenario path(s) that fail when the trap recurs. spec_guard_lint makes every plan that references the lesson run them (lesson-guard-unplanned): a lesson is enforced by a scenario that goes red, not by prose an agent may skip. When no such scenario exists, write it (with a &lt;scenario-guards&gt; header whose &lt;paths&gt; mirror applies-to-paths) as part of the lesson.</guard-scenario>
  <avoid>Wrong assumptions, traps, or actions to avoid in that broader class of tasks.</avoid>
  <evidence>Commands, files, errors, traces, review findings, or observed behavior that support the lesson.</evidence>
</lesson-example-topic>
```
</lesson_example>
<runbook_example>
```xml
<runbook-example-topic>
  <summary>Short scan-friendly procedural purpose.</summary>
  <description>What this procedure is for and why it exists.</description>
  <when-to-use>Signals that this runbook applies.</when-to-use>
  <steps>Ordered diagnostic or fix workflow.</steps>
  <evidence-to-collect>What to inspect before changing code.</evidence-to-collect>
  <common-traps>Known false paths or mistakes.</common-traps>
  <related-lessons>Optional related lesson slugs or paths.</related-lessons>
</runbook-example-topic>
```
</runbook_example>
<lesson_index_example>
```xml
<vvoc-lessons-index>
  <entry>
    <slug>lesson-example-topic</slug>
    <path>.vvoc/lessons/lesson-example-topic.xml</path>
    <summary>Short scan-friendly summary.</summary>
    <applies-when>Signals that this lesson is relevant.</applies-when>
    <applies-to-paths>Optional; the same globs as the lesson file, mirrored so tools need only the index.</applies-to-paths>
  </entry>
</vvoc-lessons-index>
```
</lesson_index_example>
<runbook_index_example>
```xml
<vvoc-runbooks-index>
  <entry>
    <slug>runbook-example-topic</slug>
    <path>.vvoc/runbooks/runbook-example-topic.xml</path>
    <summary>Short scan-friendly procedural purpose.</summary>
    <when-to-use>Signals that this runbook applies.</when-to-use>
  </entry>
</vvoc-runbooks-index>
```
</runbook_index_example>
</fallback_schemas>

<proposal_format>
<rule>Present one proposal item per candidate entry.</rule>
<fields>finding, generalized lesson or reusable procedure, type, durability reason, future-use trigger, destination, why this destination, proposed content, alternatives if destination is ambiguous, collision handling if slug or file exists</fields>
<rule>Approval is per entry. Treat silence or general agreement without clear approval as not yet approved for writing.</rule>
</proposal_format>

<write_rules>
<rule>Write no files before explicit per-entry approval.</rule>
<rule>If no durable findings remain after filtering, report that nothing should be written.</rule>
<rule>If proposed content reads like a current-session recap, stop and rewrite it as generalized knowledge. If it cannot be generalized without losing the useful content, skip it.</rule>
<rule>If approved content is malformed or materially vague, tighten it before writing. If tightening changes meaning, show the revised content and ask again.</rule>
<rule>If the root tag, file stem, or index slug would not match, stop before writing and revise the proposal.</rule>
<rule>After writing fallback memory, update the corresponding index in the same change.</rule>
<rule>After every write, check the whole lessons index: every entry's &lt;path&gt; exists and is a lesson XML whose root tag equals the slug, and every .vvoc/lessons/lesson-*.xml has an entry. Report drift you did not cause and propose the fix; fix only what the user approves.</rule>
</write_rules>

<task>
Your current task is the ongoing user request. Reflect on the current visible session (or, in package mode, on the named package's artifacts), synthesize generalized lessons or reusable procedures, propose durable repository knowledge entries, wait for explicit per-entry approval, then write only approved entries to a high-confidence existing repository destination or the .vvoc XML-first fallback memory convention.
</task>
</skill>
