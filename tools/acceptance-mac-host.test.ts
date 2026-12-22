import {deepStrictEqual} from 'node:assert';
import {
  type LoginResult,
  macHostBlock,
  macHostLogin,
  type MacHostVariables,
} from './acceptance-mac-host.ts';

/** A login that succeeds. */
function loggedIn(): LoginResult {
  return {status: 0, output: ''};
}

const VARIABLES: MacHostVariables = {
  HARNESS_MACHOST_USER: 'runner',
  HARNESS_MACHOST_IDENTITY: '/Users/runner/.ssh/probe',
};

/** The message a refused launch gives, or `not refused`. */
async function refusalOf(
  environment: MacHostVariables,
  platform: NodeJS.Platform,
  answers: (port: number) => Promise<boolean>,
): Promise<string> {
  try {
    await macHostBlock(environment, platform, '/run/known_hosts', answers);
    return 'not refused';
  } catch (error) {
    return error instanceof Error ? error.message : 'other';
  }
}

describe('the macOS SSH host of the mac-host launch (card #4112)', () => {
  it('#4112: a macOS client whose sshd answers gets the mac-self alias on localhost, port 22 unless the job names another', async () => {
    const asked: number[] = [];
    function answers(port: number): Promise<boolean> {
      asked.push(port);
      return Promise.resolve(true);
    }
    const block = await macHostBlock(
      VARIABLES,
      'darwin',
      '/run/known_hosts',
      answers,
    );
    const other = await macHostBlock(
      {...VARIABLES, HARNESS_MACHOST_PORT: '2200'},
      'darwin',
      '/run/known_hosts',
      answers,
    );
    deepStrictEqual(
      [block.split('\n').slice(0, 6), other.includes('  Port 2200'), asked],
      [
        [
          '',
          'Host mac-self',
          '  HostName localhost',
          '  Port 22',
          '  User runner',
          '  IdentityFile /Users/runner/.ssh/probe',
        ],
        true,
        [22, 2200],
      ],
    );
  });

  it('#4112: a client that is not macOS, a missing variable, a bad port and a server that does not answer each refuse the launch', async () => {
    function answers(): Promise<boolean> {
      return Promise.resolve(true);
    }
    deepStrictEqual(
      [
        await refusalOf(VARIABLES, 'linux', answers),
        await refusalOf({HARNESS_MACHOST_IDENTITY: '/key'}, 'darwin', answers),
        await refusalOf(
          {...VARIABLES, HARNESS_MACHOST_PORT: 'x'},
          'darwin',
          answers,
        ),
        await refusalOf(VARIABLES, 'darwin', () => Promise.resolve(false)),
      ],
      [
        "the mac-host launch needs a macOS client, whose own sshd the platform workflow's macOS job gives a key; this one is linux",
        `the mac-host launch needs HARNESS_MACHOST_USER and HARNESS_MACHOST_IDENTITY, and a valid HARNESS_MACHOST_PORT if any, which the platform workflow's macOS job sets; this run has ${JSON.stringify({HARNESS_MACHOST_IDENTITY: '/key'})}`,
        `the mac-host launch needs HARNESS_MACHOST_USER and HARNESS_MACHOST_IDENTITY, and a valid HARNESS_MACHOST_PORT if any, which the platform workflow's macOS job sets; this run has ${JSON.stringify({...VARIABLES, HARNESS_MACHOST_PORT: 'x'})}`,
        "the mac-host launch needs the client's own sshd on port 22, and nothing answers there",
      ],
    );
  });

  it("#4112: the login goes through the run's ssh_config and the mac-self alias, and a refused one fails the launch with the last lines of what ssh wrote", () => {
    const asked: string[][] = [];
    function refused(sshArguments: readonly string[]): LoginResult {
      asked.push([...sshArguments]);
      return {
        status: 255,
        output: `${'noise\n'.repeat(40)}debug1: Offering public key\nPermission denied (publickey).\n`,
      };
    }
    let message = 'not refused';
    try {
      macHostLogin('/run/ssh_config', refused);
    } catch (error) {
      message = error instanceof Error ? error.message : 'other';
    }
    macHostLogin('/run/ssh_config', loggedIn);
    deepStrictEqual(
      [message.split('\n').length, message.split('\n').slice(-2), asked],
      [
        31,
        ['debug1: Offering public key', 'Permission denied (publickey).'],
        [['-v', '-F', '/run/ssh_config', 'mac-self', 'true']],
      ],
    );
  });

  it("#4112: the login's own ssh refuses a config file that is not there, and the launch fails with its output", () => {
    let message = 'not refused';
    try {
      macHostLogin('/no/such/ssh_config');
    } catch (error) {
      message = error instanceof Error ? error.message : 'other';
    }
    deepStrictEqual(
      message.startsWith(
        "the mac-host launch cannot log in to mac-self through the run's ssh_config (ssh exited ",
      ),
      true,
    );
  });
});
