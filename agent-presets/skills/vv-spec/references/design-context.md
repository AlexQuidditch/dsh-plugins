# vv-spec — design-context.xml companion

Load this file in Phase 7 when a design-context trigger below fires (Tier 3: always; Tier 1: only on explicit request).

<design_context>
<principle>design-context.xml is optional curated design memory. It preserves decision-relevant rationale, alternatives, scenarios, assumptions, deferred decisions, and revisit triggers — not a raw transcript or chain-of-thought dump.</principle>
<principle>spec.xml remains normative. design-context.xml is explanatory context for the planner and reviewers. It does NOT override or expand the spec.</principle>
<rule>Recommend offering design-context.xml when the session involves any of the following triggers — these are heuristics for when the companion would add value, not automatic creation rules:</rule>
<trigger>complex tradeoffs or non-obvious decisions</trigger>
<trigger>rejected alternatives worth preserving for future reference</trigger>
<trigger>external integrations or third-party constraints</trigger>
<trigger>sync, import, migration, rollback, or cutover semantics</trigger>
<trigger>fragile or time-sensitive assumptions</trigger>
<trigger>deferred decisions with explicit revisit triggers</trigger>
<trigger>the user explicitly asks to preserve reasoning or design rationale</trigger>
<rule>Load the design context template from references/design-context-template.xml. Fill only the sections that are relevant — leave unused sections empty or omit them.</rule>
<rule>Unique-tag for NEW design-context.xml: repeating entities use D-&lt;Id&gt;, A-&lt;Id&gt;, DF-&lt;Id&gt;, SC-&lt;Id&gt;, ALT-&lt;Id&gt;, XC-&lt;Id&gt;. No XML attributes. Do not rewrite legacy companions unless that package is already being rewritten.</rule>
<rule>Do NOT include the full interview transcript, raw conversation dumps, chain-of-thought traces, or repetitive restatements of spec.xml content.</rule>
<rule>Save design-context.xml as a sibling of spec.xml in the same date-prefixed spec package directory: .vvoc/specs/&lt;id&gt;/design-context.xml</rule>
<rule>If a design-context.xml was proposed or created during the session, present it alongside spec.xml. Label the companion clearly as explanatory/non-normative context for planners and reviewers — spec.xml wins on any conflict. If the user requests changes, keep the spec as draft and update both spec.xml and design-context.xml as needed before re-presenting.</rule>
</design_context>
