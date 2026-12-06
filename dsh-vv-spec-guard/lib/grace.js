/**
 * The GRACE engine lives in the publishable @alexquidditch/dsh-spec-guard package.
 *
 * It was moved out of the DSH plugin so the CLI, the ESLint plugin, and the DSH
 * spec_guard_* tools share ONE implementation. This file keeps the historical
 * `./grace.js` entry point stable for the tool, its tests, and the built `lib/`.
 */
export * from '@alexquidditch/dsh-spec-guard/grace';
