# vv-spec — Tier 1 (sketch)

Load this file in Phase 1 when the tier is 1. It replaces references/interview.md for Phase 5 and adds the Tier 1 composition and self-review rules.

<tier_sketch>
<when>Floor 1 (SKILL.md tier_signals) and the architect already holds the design: a UI behavior in one product, a bug fix with a known cause, an internal refactor that changes no exported surface. The challenge is getting the logic right, not discovering requirements.</when>
<artifacts>Pseudo-code IS the primary spec artifact. Prose sections (goal, architecture, non-goals) are minimal context wrappers — they exist to onboard a reader, not to drive implementation.</artifacts>
<interview>Architecture Sketch Mode (below). User describes architecture in their own words. Model asks targeted gap-filling questions only — no full decision tree walk. Model then synthesizes pseudo-code for key logic branches.</interview>
<review>Single pass: the architect reviews the pseudo-code. The pseudo-code is the approved spec. No separate plan review; AI code review at plan close runs at default depth.</review>
<design-context>Not created unless the user explicitly requests preserved rationale.</design-context>
<handoff>After approval, vv-plan writes a sketch plan: one wave, one task per pseudocode module (same M-&lt;Id&gt;), acceptance criteria taken from the requirements' acceptance, and the overlay closeout task. vv-execute runs it like any plan. There is no plan-free path: the controller never implements, and vv-execute needs plan.xml and receipts. A sketch with &lt;impact&gt; or delete paths is not a sketch: raise it to Tier 2 (see tier_rules).</handoff>
</tier_sketch>

<architecture_sketch_mode>
<principle>For Tier 1 (sketch), replace the full decision tree with Architecture Sketch Mode. The user drives the architecture; the model captures, clarifies gaps, and synthesizes pseudo-code.</principle>

<flow>
<step>1. User describes the architecture in their own words — what changes, how components interact, key data flow.</step>
<step>2. Model captures the description and asks TARGETED gap-filling questions. These are NOT a full decision tree — only ask about gaps that would make the pseudo-code ambiguous or incorrect.</step>
<step>3. Model synthesizes pseudo-code for each key logic branch. Each module gets: a one-line context, the main logic in pseudo-code, and edge-case handling.</step>
<step>4. User reviews the pseudo-code. This is the ONLY spec review pass. The pseudo-code IS the approved spec; vv-plan turns it into a sketch plan without re-deciding it.</step>
<step>5. Model saves spec.xml with minimal prose sections (goal, architecture summary, non-goals) and the populated pseudocode section.</step>
</flow>

<rule>In sketch mode, skip the decision-tree roadmap. Instead, open with: "Describe the feature in your own words — architecture, key logic, edge cases you've thought about."</rule>
<rule>Do NOT walk template sections one-by-one. The pseudo-code is the spec. Prose sections are filled from what the user already said, not from additional interview questions.</rule>
<rule>Gap-filling questions must be justified: state which part of the pseudo-code would be ambiguous without the answer.</rule>
<rule>The pseudo-code must be structured — use the spec template's pseudocode format: modules with context, logic, and edge-cases.</rule>
<rule>Self-review for sketch mode focuses on: (a) are there logic gaps in the pseudo-code? (b) could two executor agents, each without this conversation, implement this differently? If yes, clarify before approval.</rule>
<rule>Tier 1 (sketch) is NOT a "fast mode" — it is a different artifact strategy. Pseudo-code precision replaces decision-tree breadth. No decision points are skipped; they are expressed in code structure instead of prose.</rule>
</architecture_sketch_mode>

<sketch_format>
<rule>For Tier 1 (sketch): the pseudocode section IS the primary artifact. Prose sections (goal, architecture, non-goals) are minimal wrappers. Components, data-flow, error-handling, and testing may be left empty or filled with brief summaries — the pseudo-code carries the design.</rule>
<rule>Tier 1: requirements restate the pseudo-code's observable outcomes (usually 1-3), each with its actor and proof — a sketch is still proven by an actor run when an actor can see it.</rule>
<rule>For Tier 1, skip design-context.xml unless the user explicitly requests it.</rule>
</sketch_format>
