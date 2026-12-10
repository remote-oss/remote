import {deepStrictEqual} from 'node:assert';
import {
  listedDistros,
  type WslDistros,
  wslText,
} from '../../../tools/acceptance-wsl.ts';
import {runCommand} from '../../../tools/command-runner.ts';
import {variable} from '../windows/harness.ts';

/** What `wsl.exe` prints for `programArguments`, as plain text, and its status. */
function wslAnswer(programArguments: readonly string[]): {
  status: number | null;
  text: string;
} {
  const result = runCommand('wsl.exe', programArguments);
  return {
    status: result.status,
    text: wslText(`${result.stdout}${result.stderr}`).trim(),
  };
}

describe('the WSL distros of a Windows client (card #2355)', function () {
  this.timeout(180_000);

  it('contracts harness: the installed distro is WSL 2 and the default; the launch’s own Alpine two are WSL 2 and WSL 1, and each answers a command; its own Ubuntu two (#5231) are WSL 2 and WSL 1, and each starts as wsluser', () => {
    const distros = JSON.parse(variable('HARNESS_WSL_DISTROS')) as WslDistros;
    const listing = wslAnswer(['-l', '-v']);
    const listed = listedDistros(listing.text);
    function reading(
      name: string,
      command: readonly string[],
    ): [
      string,
      string | undefined,
      boolean | undefined,
      number | null,
      string,
    ] {
      const distro = listed.find(each => each.name === name);
      const answer = wslAnswer(['-d', name, '--exec', ...command]);
      return [
        name,
        distro?.version,
        distro?.isDefault,
        answer.status,
        answer.text,
      ];
    }
    deepStrictEqual(
      [
        listing.status,
        distros.user,
        ...[distros.installed, distros.wsl2, distros.wsl1].map(name =>
          reading(name, ['echo', name]),
        ),
        ...[distros.ubuntu2, distros.ubuntu1].map(name =>
          reading(name, ['id', '-un']),
        ),
      ],
      [
        0,
        'wsluser',
        [distros.installed, '2', true, 0, distros.installed],
        [distros.wsl2, '2', false, 0, distros.wsl2],
        [distros.wsl1, '1', false, 0, distros.wsl1],
        [distros.ubuntu2, '2', false, 0, 'wsluser'],
        [distros.ubuntu1, '1', false, 0, 'wsluser'],
      ],
    );
  });
});
