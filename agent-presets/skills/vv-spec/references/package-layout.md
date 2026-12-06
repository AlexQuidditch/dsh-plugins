# vv-spec — package layout and saving

Load this file in Phase 7, before the first save of spec.xml.

<package_layout>
<location>Canonical layout — all artifacts for one feature live in a single spec package directory:</location>
<layout>
.vvoc/specs/YYYY-MM-DD-&lt;slug&gt;/
  spec.xml              # normative spec (required; contains &lt;pseudocode&gt; section)
  design-context.xml    # curated design memory (optional)
  plan.xml              # implementation plan (created by vv-plan, for every tier)
</layout>
<rule>When the decomposition gate produces a program, it lives at .vvoc/programs/&lt;id&gt;/program.xml (programs span packages, so a dedicated home, not a sibling of one spec). The spec &lt;impact&gt;&lt;program&gt; links it; each delivery-package spec links back via &lt;program&gt; + &lt;package-id&gt;.</rule>
<rule>Save spec.xml to .vvoc/specs/&lt;id&gt;/spec.xml, where &lt;id&gt; is a date-prefixed package id in the form YYYY-MM-DD-&lt;slug&gt; (for example, 2026-06-24-cache-store). Derive &lt;slug&gt; as a safe slug from the feature name (e.g., cache-store, batch-migration), then prefix it with the current date at spec creation time in YYYY-MM-DD format. The date prefix is date-only: do not include hours, minutes, seconds, timezone, or a full ISO datetime/timestamp. Ensure the slug portion: (a) contains only lowercase alphanumeric characters, hyphens, and underscores; (b) does not start or end with a hyphen or underscore. Reject reserved slug values: draft, archive, template, plan, spec, vvoc, or names that match path-like patterns (contain /, \, .., or match an existing filesystem path separator). If .vvoc/specs/&lt;id&gt;/ already exists, check whether it is a continuation of the same draft session (same spec package from the same feature and date) — if yes, overwrite; if not, stop and ask the user for a different slug or explicit overwrite approval. Do not silently overwrite or merge an unrelated existing package.</rule>
<rule>Do not rewrite an existing approved or archived spec to unique-tag unless that package is already being rewritten. If continuing a draft that already uses generic &lt;component&gt;/&lt;module&gt; wrappers, keep that package consistent and do not mix styles.</rule>
</package_layout>
