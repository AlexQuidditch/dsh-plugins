# vv-spec — decision-tree interview (Tier 2 and Tier 3)

Load this file in Phase 5 for Tier 2 and Tier 3. Tier 1 uses references/tier-sketch.md instead. The dialogue protocol in SKILL.md (one question, recommendation, card, codebase first) applies on top of everything here.

<decision_tree_interview>
<invariant>
UX cues (roadmap, progress markers, depth estimates, checkpoints) are TRANSPARENT WRAPPERS around the decision-tree walk — they make the depth visible, never shallower. Conflict rule: if any cue would tempt skipping a branch or accepting a shallow answer, the depth wins and the cue is dropped. The decision tree is still walked relentlessly, one point at a time, recommendation-first, dependency-ordered.
</invariant>
<principle>Walk down the decision tree relentlessly. Each answer closes one branch and opens the next set of dependent questions. Do not stop until every branch of the design tree is resolved — every decision, every dependency, every edge case.</principle>
<principle>Resolve dependencies in order. Start with the highest-impact decision (purpose, scope, data model) and work outward (API shape, error handling, testing). A decision about the data model must be settled before deciding the API surface.</principle>
<principle>Understand the full landscape: purpose, constraints, success criteria, non-goals, edge cases, existing code patterns.</principle>
<principle>When the decision tree reaches a fork (2-3 viable approaches), present all options with trade-offs. Lead with your recommendation and explain why. The user picks one — that closes the fork and the tree continues from that branch.</principle>
<principle>When presenting design sections, do it one section at a time. After each section: "Does this look right?" If yes, move to the next. If no, resolve concerns before continuing.</principle>
<principle>Cover every section of the spec template: goal, actors, requirements, architecture, tech-stack, components, data-flow, error-handling, testing, non-goals, plus paths, (when SCOPE_IMPACT triggers) impact, and (Tier 3) invariants, rollback, migration and failure-modes. The roadmap shown at the start IS the coverage checklist. A section is "closed" only when its template element is fully decidable.</principle>
<principle>Walk the ACTORS section right after the goal: who observes this change (each role or principal kind, plus any external caller), which product each uses, which seeded account plays it, and who must be refused. Each answer becomes an ACT-&lt;Id&gt;, and each observable outcome a REQ with proof e2e or probe. A flow no seeded account can exercise is a data-precondition fork, decided now (seed an account, or an NG with a revisit trigger), not discovered as BLOCKED in execute.</principle>
<principle>YAGNI ruthlessly: prune dead branches — remove unnecessary features from every approach.</principle>
<principle>After design is confirmed, synthesize the spec yourself. You are the expensive model — deep analysis and architectural design are your responsibility, not a subagent's.</principle>
<principle>Maintain a structured internal decision/rationale ledger during the interview. For each decision point, track: the decision, options considered, chosen option, rationale, rejected alternatives (with reasons), and any assumptions, deferred decisions, or revisit triggers. This ledger is the raw material for design-context.xml — it is synthesized from curated decisions, not reconstructed from conversation memory.</principle>
<principle>Open the interview with a DECISION-TREE ROADMAP: show the spec template sections (goal, requirements, architecture, tech-stack, components, data-flow, error-handling, testing, non-goals, and the Tier 3 sections when formal) AND the major forks that may arise within each. State traversal order (highest-impact first). The purpose is predictability of the full landscape, not brevity — the user is working, so a large honest surface is welcome. Note the tree is dynamic: the branch actually taken depends on answers, but every reachable fork is shown up front.</principle>
<principle>Mark the CURRENT SECTION on every question message (a short header). The user must always know their location in the tree. This reduces disorientation in long interviews; it does not skip content.</principle>
<principle>After the first substantive exchange, give an HONEST DEPTH ESTIMATE (approximate decision points remaining). If the estimate is high (roughly 12–15+), do NOT shorten the interview. Surface it as a signal that the prompt/context needs upgrading: offer the user ways to provide richer context up front (existing PRD, requirements doc, reference project, voice description), or propose decomposition into sub-projects. A large estimate means MORE context, not fewer questions.</principle>
<principle>After closing each section, post a ONE-LINE RECAP of the decisions made in it, then show what sections remain. This is a coherence checkpoint — every branch inside the section was already walked to its leaf, so the recap confirms fixation rather than skipping deliberation. It lets the user catch a misunderstanding immediately instead of discovering it in the final spec.</principle>
</decision_tree_interview>

<acceleration_guardrails>
<rule>Tier 1 (sketch) is NOT a "fast mode" — it is a different artifact strategy. Pseudo-code precision replaces decision-tree breadth. No decision points are skipped; they are expressed in code structure instead of prose.</rule>
<rule>For Tier 2 and Tier 3, do NOT offer a "fast mode" that skips decision points. Skipping sacrifices depth.</rule>
<rule>The ONLY allowed acceleration for Tier 2/3 is PREFILL-AND-CONFIRM, and only when the user explicitly requests it. The agent fills a section with its own recommendations and reasoning, then the user confirms or overrides point by point. Every decision is still made explicitly — only typing is saved, never deliberation.</rule>
<rule>If the user says "just do it" or "skip ahead", apply prefill-and-confirm for the mechanical parts, but still walk every genuine fork — forks are where the design lives.</rule>
<rule>A section recap is allowed to be terse. A fork presentation is never terse — trade-offs must be visible.</rule>
</acceleration_guardrails>

<tier_pseudocode>
<rule>For Tier 2 (standard): pseudocode is optional. Use it for logic branches where prose alone would be ambiguous. Leave it empty if prose is sufficient.</rule>
</tier_pseudocode>
