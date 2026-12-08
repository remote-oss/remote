import {deepStrictEqual, throws} from 'node:assert';
import {variable} from '../tests/acceptance/windows/harness.ts';
import {
  HOST_VARIABLES,
  HOSTLESS_VARIABLE,
  hostlessReadProblem,
  hostlessRun,
} from './acceptance-hostless.ts';
import type {Launch} from './acceptance-launches.ts';

/** A plain launch whose rows reach no host. */
const HOSTLESS: Launch = {
  label: 'wsl-absent',
  kind: 'plain',
  suite: 'wsl-absent',
  hostless: true,
};

/** A plain launch whose rows reach the host. */
const HOSTED: Launch = {label: 'local', kind: 'plain', suite: 'local'};

/** A launch with a test run in the editor, which always has the host. */
const RUNNER: Launch = {
  label: 'remote',
  runner: 'runner-remote',
  suite: 'suite-remote',
};

describe('acceptance-hostless (#4465)', () => {
  it('#4465: a run is hostless when it has launches and each is a hostless plain launch, and not when it has none or mixes one with another', () => {
    deepStrictEqual(
      [
        hostlessRun([HOSTLESS]),
        hostlessRun([HOSTLESS, {...HOSTLESS, label: 'wsl-nodistro'}]),
        hostlessRun([]),
        hostlessRun([HOSTLESS, HOSTED]),
        hostlessRun([HOSTLESS, RUNNER]),
      ],
      [true, true, false, false, false],
    );
  });

  it("#4465: each host variable read in a hostless run is a problem naming the run's launches", () => {
    deepStrictEqual(
      [...HOST_VARIABLES].map(name =>
        hostlessReadProblem(name, {
          [HOSTLESS_VARIABLE]: 'wsl-absent,wsl-nodistro',
        }),
      ),
      [...HOST_VARIABLES].map(
        name =>
          `${name} is not set: the run of wsl-absent,wsl-nodistro is hostless, so it has no SSH host`,
      ),
    );
  });

  it('#4465: another variable in a hostless run, or a host variable in a run with a host, is no problem', () => {
    deepStrictEqual(
      [
        hostlessReadProblem('HARNESS_RUN_FOLDER', {
          [HOSTLESS_VARIABLE]: 'wsl-absent',
        }),
        hostlessReadProblem('HARNESS_CONTAINER', {
          HARNESS_CONTAINER: 'abc123',
        }),
        hostlessReadProblem('HARNESS_CONTAINER', {[HOSTLESS_VARIABLE]: ''}),
      ],
      [undefined, undefined, undefined],
    );
  });

  describe("the window agent's variable helper", () => {
    let before: string | undefined;

    beforeEach(() => {
      before = process.env[HOSTLESS_VARIABLE];
      process.env[HOSTLESS_VARIABLE] = 'wsl-absent';
    });

    afterEach(() => {
      if (before === undefined) {
        Reflect.deleteProperty(process.env, HOSTLESS_VARIABLE);
      } else {
        process.env[HOSTLESS_VARIABLE] = before;
      }
    });

    it("#4465: throws on the host's container in a hostless run, naming the run's launches, and never reads it empty", () => {
      throws(
        () => variable('HARNESS_CONTAINER'),
        /^Error: HARNESS_CONTAINER is not set: the run of wsl-absent is hostless, so it has no SSH host$/u,
      );
    });
  });
});
