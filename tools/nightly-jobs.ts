/**
 * @fileoverview The jobs of ci.yml the nightly run needs, by their keys. tools/check-ci-gate.ts holds that ci.yml has
 * each and runs it on the schedule, and the pre-release plan refuses a night that skipped one (ADR-0017, decision 2).
 */

/**
 * The jobs of ci.yml the nightly run needs: each runs on the schedule, and no condition of theirs reads a repository
 * variable.
 */
export const NIGHTLY_JOBS: readonly string[] = [
  'vscodium-plan',
  'acceptance-vscodium',
  'acceptance-vscodium-containers',
  'acceptance-vscodium-cli',
  'acceptance-server-cli',
  'acceptance-genuine',
  'acceptance-slice-1',
  'acceptance-server',
  'acceptance-containers-cli',
  'acceptance-host-variants',
  'acceptance-real-server',
];
