/**
 * @fileoverview Where the dotfiles block stands among the personalization steps of one connection (card #5713, F-1007
 * AC-20): the host's `known_hosts` copy comes before the block, and the Git configuration copy (F-1001) and the global
 * credential helper (F-1002) after it, on a fresh create, a reconnect and a rebuild. The host's files are written into the
 * home of the launch (`<run>/git-home`), and the order is read from the Dev Containers log.
 */

import {deepStrictEqual} from 'node:assert';
import {mkdirSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  clearSettings,
  dotfilesWindows,
  endedSince,
  imageWith,
  logMark,
  REPOSITORIES,
  setting,
} from '../containers/dotfiles-support.ts';
import {
  type ServedRepositories,
  startServedRepositories,
} from '../windows/broken-repository.ts';
import {reloaded} from '../windows/connected-windows.ts';
import {
  connectedToContainer,
  reloadingCommand,
  variable,
} from '../windows/harness.ts';

/** The steps in the order the connection runs them, each with the log line that shows it. */
const STEPS: ReadonlyArray<readonly [string, string]> = [
  ['known_hosts', 'the host known_hosts file was copied into the container'],
  ['block', "Cloning into '/root/dotfiles'"],
  ['block', 'dotfiles marker found'],
  ['gitconfig', 'the Git configuration was copied'],
  ['helper', 'the global Git credential helper is set'],
];

/** The distinct steps in the canonical order, by name. */
const ORDER = ['known_hosts', 'block', 'gitconfig', 'helper'];

/** The host's home, the one the launch gives the editor. */
function hostHome(): string {
  return path.join(variable('HARNESS_RUN_FOLDER'), 'git-home');
}

/** The steps `log` shows, in the order of their lines, each at its first line. */
function stepsIn(log: readonly string[]): string[] {
  const seen = new Map<string, number>();
  for (const [step, text] of STEPS) {
    const index = log.findIndex(line => line.includes(text));
    if (index >= 0 && (seen.get(step) ?? Infinity) > index) {
      seen.set(step, index);
    }
  }
  return [...seen.entries()]
    .sort((first, second) => first[1] - second[1])
    .map(([step]) => step);
}

describe('the dotfiles block among the personalization steps (card #5713, F-1007 AC-20)', function () {
  this.timeout(1_800_000);
  const windows = dotfilesWindows();
  let served: ServedRepositories;
  let image = '';

  before(async () => {
    served = await startServedRepositories('c1007-order', REPOSITORIES);
    image = await imageWith('git-order', ['RUN apk add --no-cache git']);
  });

  afterEach(async () => {
    await clearSettings();
    rmSync(path.join(hostHome(), '.ssh'), {recursive: true, force: true});
    rmSync(path.join(hostHome(), '.gitconfig'), {force: true});
  });

  after(async () => {
    await served.stop();
  });

  it('F-1007 AC-20 (c5713-order): on a fresh create, a reconnect and a rebuild the known_hosts copy comes before the block, and the Git configuration copy and the global credential helper after it', async () => {
    mkdirSync(path.join(hostHome(), '.ssh'), {recursive: true});
    writeFileSync(
      path.join(hostHome(), '.ssh', 'known_hosts'),
      'c5713.example ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl\n',
    );
    writeFileSync(
      path.join(hostHome(), '.gitconfig'),
      '[user]\n\tname = c5713\n\temail = c5713@example.com\n[credential]\n\thelper = cache\n',
    );
    await setting('dotfiles.repository', served.urlOf('basic'));
    const fresh = await windows.connected('c5713-order', {
      image,
      name: 'Dotfiles',
    });
    const readings = [stepsIn(fresh.log)];
    let mark = logMark();
    await reloaded(fresh.window);
    readings.push(stepsIn(await endedSince(mark)));
    mark = logMark();
    await reloadingCommand(fresh.window, 'remote-containers.rebuildContainer');
    await connectedToContainer(fresh.window);
    readings.push(stepsIn(await endedSince(mark)));
    const [created = [], reconnected = [], rebuilt = []] = readings;
    // The copies write nothing on a reconnect and so log nothing: its block and helper stand in the same order.
    deepStrictEqual(
      [
        created,
        ORDER.filter(step => reconnected.includes(step)).join() ===
          reconnected.join() &&
          reconnected.includes('block') &&
          reconnected.includes('helper'),
        rebuilt,
      ],
      [ORDER, true, ORDER],
      `the steps of the three connections, in the order of their lines: ${JSON.stringify(readings)}`,
    );
  });
});
