import {deepStrictEqual} from 'node:assert';
import {
  PATH_SCRIPT,
  userPathOf,
  type PathProgram,
} from '../../src/cli-bin/windows-path.ts';

/** Where PowerShell is when the environment has no `SystemRoot`. */
const POWERSHELL =
  'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

/** A program that records its calls and prints `output`, ending with `status`. */
function printing(output: string, status: number | 'none' = 0) {
  const calls: Array<{
    program: string;
    argv: readonly string[];
    environment: Record<string, string>;
  }> = [];
  function run(
    ...[program, argv, environment]: Parameters<PathProgram>
  ): ReturnType<PathProgram> {
    calls.push({program, argv, environment: {...environment}});
    return Promise.resolve(
      status === 'none' ? undefined : {status, stdout: output, stderr: 'oops'},
    );
  }
  return {run, calls};
}

describe('the user Path of Windows', () => {
  it('F-1201 AC-25, AC-56: the folder and the operation reach the fixed script as environment, never in its text', async () => {
    const folder = "C:\\Users\\o'brien\\$x`y\\cli-bin";
    const asked = printing('absent\n');
    const contained = await userPathOf(asked.run, {}).contains(folder);
    const added = printing('added\n');
    await userPathOf(added.run, {}).append(folder);
    deepStrictEqual(
      [contained, asked.calls, added.calls, PATH_SCRIPT.includes(folder)],
      [
        false,
        [
          {
            program: POWERSHELL,
            argv: ['-NoProfile', '-NonInteractive', '-Command', PATH_SCRIPT],
            environment: {
              REMOTE_OSS_CLI_BIN: folder,
              REMOTE_OSS_PATH_OPERATION: 'has',
            },
          },
        ],
        [
          {
            program: POWERSHELL,
            argv: ['-NoProfile', '-NonInteractive', '-Command', PATH_SCRIPT],
            environment: {
              REMOTE_OSS_CLI_BIN: folder,
              REMOTE_OSS_PATH_OPERATION: 'add',
            },
          },
        ],
        false,
      ],
    );
  });

  it('the PowerShell that reads the Path is the one of the system folder under SystemRoot, by its absolute path', async () => {
    const asked = printing('absent\n');
    await userPathOf(asked.run, {SystemRoot: 'D:\\W'}).contains('C:\\x');
    deepStrictEqual(
      asked.calls.map(call => call.program),
      ['D:\\W\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'],
    );
  });

  it('F-1201 AC-25: a folder already on the path is present, and an append that finds it is no error', async () => {
    const present = printing('present').run;
    deepStrictEqual(
      [
        await userPathOf(present, {}).contains('C:\\cli-bin'),
        await userPathOf(present, {})
          .append('C:\\cli-bin')
          .then(() => 'ended'),
      ],
      [true, 'ended'],
    );
  });

  it('F-1201 AC-12: a script that fails, prints something else, or does not run is an error naming what it printed', async () => {
    async function failure(attempt: Promise<unknown>): Promise<string> {
      try {
        await attempt;
        return 'no error';
      } catch (caught) {
        return caught instanceof Error ? caught.message : String(caught);
      }
    }
    deepStrictEqual(
      [
        await failure(userPathOf(printing('', 1).run, {}).contains('C:\\x')),
        await failure(userPathOf(printing('added').run, {}).contains('C:\\x')),
        await failure(userPathOf(printing('', 'none').run, {}).append('C:\\x')),
      ],
      [
        'powershell ended 1 printing "" and "oops"',
        'powershell ended 0 printing "added" and "oops"',
        'powershell did not run',
      ],
    );
  });

  it('F-1201 BR-5: the script reads the value raw and writes it back with its kind, appends only when no entry is equal and tells the system', () => {
    deepStrictEqual(
      [
        'DoNotExpandEnvironmentNames',
        "GetValueKind('Path')",
        '-ieq $folder',
        "SetValue('Path', $joined, $kind)",
        'SendMessageTimeout',
        "'Environment'",
      ].map(part => PATH_SCRIPT.includes(part)),
      [true, true, true, true, true, true],
    );
  });
});
