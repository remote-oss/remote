/**
 * @fileoverview platform.yml's Podman step for the containers-podman-machine launch (#5640): the Windows job's step
 * and the release it pins, and the macOS job's want of one, a limitation of the hosted runner (#5854).
 */

import {deepStrictEqual} from 'node:assert';
import {parse as parseYaml} from 'yaml';
import {workflowText} from './workflow-steps.ts';

/** The Windows step's name in platform.yml. */
const WINDOWS_STEP =
  'Podman 5 and its WSL machine, for the containers-podman-machine launch';

/** A step of platform.yml, as far as these rows read it. */
interface WorkflowStep {
  name?: string;
  if?: string;
  env?: Record<string, string>;
}

/** platform.yml's jobs by their keys, each with its steps. */
const JOBS = (
  parseYaml(workflowText('platform.yml')) as {
    jobs: Record<string, {steps?: WorkflowStep[]}>;
  }
).jobs;

/** A job's steps that run for the containers-podman-machine launch. */
function podmanStepsOf(jobKey: string): WorkflowStep[] {
  return (JOBS[jobKey]?.steps ?? []).filter(step =>
    (step.if ?? '').includes('containers-podman-machine'),
  );
}

describe("the Podman step of platform.yml's Windows job (#5640)", () => {
  it('the Windows job has the one Podman step and the macOS job none, a limitation of the hosted runner (#5854)', () => {
    deepStrictEqual(
      {
        windows: podmanStepsOf('windows').map(step => step.name),
        macos: podmanStepsOf('macos').map(step => step.name),
      },
      {windows: [WINDOWS_STEP], macos: []},
    );
  });

  it('the Windows step pins one Podman 5 release, its installer with a full sha256', () => {
    const environment = podmanStepsOf('windows')[0]?.env ?? {};
    const download =
      /^https:\/\/github\.com\/containers\/podman\/releases\/download\/v5\.[\d.]+\/(?<asset>[^/]+)$/u.exec(
        environment.PODMAN_URL ?? '',
      );
    deepStrictEqual(
      [
        download?.groups?.asset,
        /^[0-9a-f]{64}$/u.test(environment.PODMAN_SHA256 ?? ''),
      ],
      ['podman-installer-windows-amd64.msi', true],
    );
  });
});
