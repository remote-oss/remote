/**
 * @fileoverview F-0704, the bootstrap container of a clone into a volume, on a Linux engine (card #4185): the rows that
 * need no product change. The fixture images derive from the built-in bootstrap image and the repositories are served
 * from a container of the run, so nothing is pulled from a registry but `c0704-glibc` is not needed by these rows.
 */

import {deepStrictEqual, strictEqual} from 'node:assert';
import {execFile, spawn, type ChildProcess} from 'node:child_process';
import {mkdirSync, rmSync, symlinkSync} from 'node:fs';
import {promisify} from 'node:util';
import {
  type BrokenRepository,
  startBrokenRepository,
} from '../windows/broken-repository.ts';
import {
  closeWindow,
  connectedToContainer,
  containersLog,
  openEmptyWindows,
  readUserSettings,
  restoreUserSettings,
  startInWindow,
  userSettings,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {closeWindowsBut, openWindowNames} from './leftover-windows.ts';
import {openMemoryWindow} from '../windows/folder-windows.ts';
import {
  ALPINE_OPTION,
  takeFeatureScreen,
  takeOptionScreen,
} from '../windows/authoring-support.ts';
import {
  acceptQuickPick,
  answerDialog,
  chooseQuickPickRow,
  connectedIndicator,
  dialogOf,
  pressEscape,
  quickPickOf,
  quickPickRows,
  rememberPage,
  terminalTabsOf,
  toastsOfPages,
  typeInQuickPick,
  waitForDialog,
  waitForQuickPick,
  windowTitle,
} from '../windows/renderer.ts';
import {clonedVolumes, dockerLines, removeClone} from './volume-clones.ts';

const execFileAsync = promisify(execFile);

/** The built-in bootstrap image's tag, which the fixture images derive from. */
const BOOTSTRAP = 'vsc-volume-bootstrap:latest';

/** The text of the clone warning, which shows once in the profile. */
const CLONE_WARNING =
  'Cloning a repository in a Dev Container may execute arbitrary code.';

/** The dialogs' texts: S344 (no Docker CLI), S345 (no Git), S034 (the generic failure). */
const S344 =
  'The bootstrap container image does not include a Docker CLI. Please use an image that has the Docker CLI installed.';
const S345 =
  'The bootstrap container image does not include a Git CLI. Please use an image that has Git installed.';
const S034 = 'An error occurred setting up the container.';

/** The offer of the recovery container. */
const RECOVERY = 'Edit devcontainer.json in Recovery Container';

/** The four buttons of a failure dialog in the order core places them on Linux. */
const FOUR_BUTTONS = ['Close Remote', RECOVERY, 'More Actions...', 'Retry'];

/** The items of the More Actions pick. */
const MORE_ACTIONS = [
  'Reload Window',
  RECOVERY,
  'Open Repository',
  'Open Recent...',
  'Open Documentation',
];

/** The fixture images: their names and what each takes out of the built-in image. */
const FIXTURE_IMAGES: Readonly<Record<string, string>> = {
  'c0704-no-docker': 'RUN apk del docker-cli docker-cli-compose',
  'c0704-no-git': 'RUN apk del git git-lfs',
};

/** The sockets of the rows that set `dockerSocketPath`. */
const SOCKET_FOLDER = '/tmp/c0704-socket';
const SYMLINK = `${SOCKET_FOLDER}/docker.sock`;
const MISSING = `/tmp/c0704-missing-${String(process.pid)}/docker.sock`;

/** What `docker` prints for `argv`, trimmed. */
async function docker(...argv: string[]): Promise<string> {
  const {stdout} = await execFileAsync('docker', argv);
  return stdout.trim();
}

/** Builds the fixture image `name` from the Dockerfile `lines` over the built-in bootstrap image. */
async function buildFixtureImage(name: string, lines: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const build = spawn('docker', ['build', '--quiet', '--tag', name, '-'], {
      stdio: ['pipe', 'ignore', 'inherit'],
    });
    build.on('error', reject);
    build.on('exit', code => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`docker build ${name}: ${String(code)}`));
      }
    });
    build.stdin.end(`FROM ${BOOTSTRAP}\n${lines}\n`);
  });
}

/** The bootstrap containers, in any state, whose image is or derives from `image`, as ids. */
function bootstrapsOf(image: string): Promise<string[]> {
  return dockerLines('ps', '-a', '-q', '--filter', `ancestor=${image}`);
}

/** The folder `folder` of volume `volume`, listed in a throwaway container: its entries, or `missing`. */
async function folderOfVolume(volume: string, folder: string): Promise<string> {
  return docker(
    'run',
    '--rm',
    '--volume',
    `${volume}:/w`,
    '--entrypoint',
    'sh',
    BOOTSTRAP,
    '-c',
    'if [ -d "/w/$0" ]; then ls -A "/w/$0" | tr "\\n" " "; else echo missing; fi',
    folder,
  );
}

/** The name of the one volume the clone of `source` made. */
async function volumeOf(source: string): Promise<string> {
  return String((await clonedVolumes(source))[0]?.split(' ')[0]);
}

/**
 * Types `source` into the clone command of a new memory-folder window, giving the warning its Got It when it shows;
 * what follows (a dialog, a pick, the connection) is the next thing a row waits for.
 */
async function startClone(source: string): Promise<void> {
  const local = await openMemoryWindow();
  await startInWindow(local, 'remote-containers.openRepositoryInUniqueVolume');
  await waitFor(
    'the clone warning or the source pick',
    async () =>
      (await dialogOf(local)) !== undefined ||
      (await quickPickOf(local)) !== undefined,
    60_000,
  );
  if ((await dialogOf(local))?.message === CLONE_WARNING) {
    await answerDialog(local, 'Got It');
  }
  await typeInQuickPick(local, source);
  await acceptQuickPick(local);
}

/** What one bootstrap container showed while a watch ran. */
interface Sighting {
  id: string;
  firstSeen: number;
  lastSeen: number;
  states: string[];
  mounts: Array<{source: string; destination: string}>;
}

/** A watch over the bootstrap containers: the containers `docker ps -a` listed every 250 ms, with their states. */
interface Watch {
  stop(): Promise<Sighting[]>;
}

/** Starts watching the containers of `image` (and of images that derive from it). */
function watchBootstraps(image: string = BOOTSTRAP): Watch {
  const seen = new Map<string, Sighting>();
  const state = {stopped: false};
  const running = (async () => {
    while (!state.stopped) {
      const listed = await dockerLines(
        'ps',
        '-a',
        '--no-trunc',
        '--filter',
        `ancestor=${image}`,
        '--format',
        '{{.ID}} {{.State}}',
      ).catch(() => [] as string[]);
      for (const line of listed) {
        const [containerId = '', stateNow = ''] = line.split(' ');
        let sighting = seen.get(containerId);
        if (sighting === undefined) {
          sighting = {
            id: containerId,
            firstSeen: Date.now(),
            lastSeen: Date.now(),
            states: [],
            mounts: [],
          };
          seen.set(containerId, sighting);
          const inspected = await docker(
            'inspect',
            '--format',
            '{{range .Mounts}}{{.Source}}={{.Destination}} {{end}}',
            containerId,
          ).catch(() => '');
          sighting.mounts = inspected
            .split(' ')
            .filter(each => each !== '')
            .map(each => {
              const [source = '', destination = ''] = each.split('=');
              return {source, destination};
            });
        }
        sighting.lastSeen = Date.now();
        if (sighting.states.at(-1) !== stateNow) {
          sighting.states.push(stateNow);
        }
      }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
  })();
  return {
    stop: async () => {
      state.stopped = true;
      await running;
      return [...seen.values()];
    },
  };
}

/** `docker events` on image events of the bootstrap tag, collected until stopped. */
function watchImageEvents(): {stop(): string[]} {
  const actions: string[] = [];
  const events: ChildProcess = spawn(
    'docker',
    [
      'events',
      '--filter',
      'type=image',
      '--filter',
      'image=vsc-volume-bootstrap',
      '--format',
      '{{.Action}}',
    ],
    {stdio: ['ignore', 'pipe', 'ignore']},
  );
  events.stdout?.setEncoding('utf8');
  events.stdout?.on('data', (chunk: string) => {
    actions.push(...chunk.split('\n').filter(line => line !== ''));
  });
  return {
    stop: () => {
      events.kill();
      return actions;
    },
  };
}

/** The label of the pick's rows, and the label of the row core has focused. */
async function pickOf(
  name: string,
): Promise<{labels: string[]; first: string}> {
  const rows = await quickPickRows(name);
  return {
    labels: rows.map(entry => entry.label),
    first: rows.find(entry => entry.focused)?.label ?? '',
  };
}

/** Waits for an empty local window other than `known` and gives its name. */
async function emptyWindowAfter(known: readonly string[]): Promise<string> {
  let left = '';
  await waitFor(
    'an empty local window',
    () => {
      left = openEmptyWindows().find(each => !known.includes(each)) ?? '';
      return left !== '';
    },
    60_000,
  );
  return left;
}

/** The facts the history row reads in the clone of volume `volume`: whether it is shallow, its commit count and its tags. */
async function historyOf(volume: string): Promise<Record<string, string>> {
  function gitIn(...argv: string[]): Promise<string> {
    return docker(
      'run',
      '--rm',
      '--volume',
      `${volume}:/w`,
      '--entrypoint',
      'git',
      BOOTSTRAP,
      '-c',
      'safe.directory=*',
      '-C',
      '/w/history',
      ...argv,
    );
  }
  return {
    shallow: await gitIn('rev-parse', '--is-shallow-repository'),
    commits: await gitIn('rev-list', '--count', 'HEAD'),
    tags: (await gitIn('tag', '--list')).split('\n').sort().join(' '),
  };
}

describe('The bootstrap container of a clone into a volume (card #4185, F-0704)', function () {
  this.timeout(2_400_000);
  let repositories: BrokenRepository;
  let settingsBefore: string | undefined;
  let kept: string[] = [];

  before(async () => {
    repositories = await startBrokenRepository();
    settingsBefore = readUserSettings();
    for (const url of [
      repositories.historyUrl,
      repositories.rootConfigUrl,
      repositories.noConfigUrl,
    ]) {
      await removeClone(url);
    }
    rmSync(SOCKET_FOLDER, {recursive: true, force: true});
    mkdirSync(SOCKET_FOLDER);
    symlinkSync('/var/run/docker.sock', SYMLINK);
  });

  beforeEach(() => {
    kept = openWindowNames();
  });

  afterEach(async () => {
    await closeWindowsBut(kept, pressEscape);
  });

  after(async () => {
    restoreUserSettings(settingsBefore);
    for (const url of [
      repositories.historyUrl,
      repositories.rootConfigUrl,
      repositories.noConfigUrl,
    ]) {
      await removeClone(url);
    }
    await repositories.stop();
    rmSync(SOCKET_FOLDER, {recursive: true, force: true});
    rmSync(MISSING.replace(/\/docker\.sock$/, ''), {
      recursive: true,
      force: true,
    });
    for (const name of Object.keys(FIXTURE_IMAGES)) {
      await docker('rmi', '--force', name).catch(() => undefined);
    }
  });

  describe('the default run', () => {
    let facts: {
      actions: string[];
      sightings: Sighting[][];
      volume: string;
      title: string;
      lines: string[];
      connectedAt: number;
      goneAt: number;
      history: Record<string, string>;
      notices: string[];
    };

    /** The facts of one default clone of the history repository, read from its connected window to its bootstrap's removal. */
    async function defaultRun(first: boolean): Promise<{
      sightings: Sighting[];
      volume: string;
      title: string;
      lines: string[];
      connectedAt: number;
      goneAt: number;
      history: Record<string, string>;
      notices: string[];
    }> {
      const watch = watchBootstraps();
      const mark = containersLog().length;
      await startClone(repositories.historyUrl);
      await connectedToContainer('history', 900_000);
      const connectedAt = Date.now();
      const title = await windowTitle('history');
      const notices = await toastsOfPages();
      await waitFor(
        'the bootstrap container to go',
        async () => (await bootstrapsOf(BOOTSTRAP)).length === 0,
        20_000,
      );
      const goneAt = Date.now();
      const sightings = await watch.stop();
      const lines = containersLog().slice(mark);
      const volume = await volumeOf(repositories.historyUrl);
      const history = first ? await historyOf(volume) : {};
      await closeWindow('history');
      return {
        sightings,
        volume,
        title,
        lines,
        connectedAt,
        goneAt,
        history,
        notices,
      };
    }

    before(async () => {
      const events = watchImageEvents();
      const first = await defaultRun(true);
      const second = await defaultRun(false);
      facts = {
        actions: events.stop(),
        sightings: [first.sightings, second.sightings],
        volume: first.volume,
        title: second.title,
        lines: second.lines,
        connectedAt: second.connectedAt,
        goneAt: second.goneAt,
        history: first.history,
        notices: first.notices,
      };
    });

    after(async () => {
      await removeClone(repositories.historyUrl);
    });

    it('F-0704 AC-1 (c0704-build-every-run): two default clones build the bootstrap tag each time and pull nothing', () => {
      deepStrictEqual(
        {
          pulls: facts.actions.filter(action => action === 'pull').length,
          builtTwice:
            facts.actions.filter(action => action === 'tag').length >= 2,
        },
        {pulls: 0, builtTwice: true},
      );
    });

    it('F-0704 AC-3 (c0704-default-socket): the default socket is bound at /var/run/docker.sock', () => {
      const [first = []] = facts.sightings;
      deepStrictEqual(
        first.flatMap(sighting =>
          sighting.mounts.filter(
            mount => mount.destination === '/var/run/docker.sock',
          ),
        )[0],
        {source: '/var/run/docker.sock', destination: '/var/run/docker.sock'},
      );
    });

    it('F-0704 AC-11 (c0704-gone-after-title): the bootstrap container is gone within 20 s of the dev container title', () => {
      deepStrictEqual(
        [
          facts.title.includes('[Dev Container: c0704-history]'),
          facts.goneAt - facts.connectedAt <= 20_000,
        ],
        [true, true],
      );
    });

    it('F-0704 AC-15 (c0704-history): the clone has its whole history and tags, with no history warning', () => {
      deepStrictEqual(
        {
          history: facts.history,
          warned: facts.notices.some(text => /history/i.test(text)),
        },
        {
          history: {shallow: 'false', commits: '5', tags: 'annotated light'},
          warned: false,
        },
      );
    });

    it('F-0704 AC-20 (c0704-tools-line): the tool line lists all five found, and no server install comes before the clone', () => {
      const toolLine = facts.lines.findIndex(line =>
        line.includes(
          "the bootstrap container's tools: docker found, git found, node found, ssh found, git-lfs found",
        ),
      );
      const install = facts.lines.findIndex(line =>
        line.includes('Installing VS Code Server'),
      );
      deepStrictEqual(
        [toolLine >= 0, install === -1 || install > toolLine],
        [true, true],
      );
    });

    it('F-0704 AC-21 (c0704-running-throughout): the connecting pass has one bootstrap container, mounting the volume at /workspaces, running from its start to its removal', () => {
      const sightings = facts.sightings.at(-1) ?? [];
      const last = sightings.at(-1);
      deepStrictEqual(
        {
          volume: last?.mounts.some(
            mount =>
              mount.destination === '/workspaces' &&
              mount.source.includes(facts.volume),
          ),
          states: last?.states.filter(
            state => state !== 'removing' && state !== 'created',
          ),
        },
        {volume: true, states: ['running']},
      );
    });
  });

  /** The facts of a clone of the history repository that the tool check stops: its dialog, and what the engine holds when it shows. */
  async function failedCheck(
    image: string,
    source = repositories.historyUrl,
    folder = 'history',
  ): Promise<{
    detail: string;
    buttons: string[];
    shownAt: number;
    volume: string;
  }> {
    await userSettings({'dev.containers.bootstrapImage': image});
    await startClone(source);
    const dialog = await waitForDialog(folder, 900_000);
    return {
      detail: `${dialog.message} ${dialog.details}`,
      buttons: dialog.buttons,
      shownAt: Date.now(),
      volume: await volumeOf(source),
    };
  }

  describe('a bootstrap image without a tool', () => {
    before(async () => {
      for (const [name, line] of Object.entries(FIXTURE_IMAGES)) {
        await buildFixtureImage(name, line);
      }
    });

    afterEach(async () => {
      await userSettings({'dev.containers.bootstrapImage': undefined});
      await removeClone(repositories.historyUrl);
    });

    it('F-0704 AC-6, AC-22 (c0704-no-docker): an image with no Docker CLI shows S344 with four buttons, the container goes within 10 s, and the volume is left empty', async () => {
      const shown = await failedCheck('c0704-no-docker');
      await waitFor(
        'the bootstrap container to go',
        async () => (await bootstrapsOf('c0704-no-docker')).length === 0,
        10_000,
      );
      deepStrictEqual(
        {
          detail: shown.detail,
          buttons: shown.buttons,
          gone: (await bootstrapsOf('c0704-no-docker')).length,
          volume: await folderOfVolume(shown.volume, '.'),
        },
        {detail: ` ${S344}`, buttons: FOUR_BUTTONS, gone: 0, volume: ''},
      );
    });

    it('F-0704 AC-7 (c0704-no-git): an image with no Git shows S345 with the same buttons, the container goes within 10 s, and the volume is left empty', async () => {
      const shown = await failedCheck('c0704-no-git');
      await waitFor(
        'the bootstrap container to go',
        async () => (await bootstrapsOf('c0704-no-git')).length === 0,
        10_000,
      );
      deepStrictEqual(
        {
          detail: shown.detail,
          buttons: shown.buttons,
          volume: await folderOfVolume(shown.volume, '.'),
        },
        {detail: ` ${S345}`, buttons: FOUR_BUTTONS, volume: ''},
      );
    });

    it('F-0704 AC-26 (c0704-more-actions): More Actions... opens the S272 pick with its five items, the first preselected', async () => {
      await failedCheck('c0704-no-docker');
      await answerDialog('history', 'More Actions...');
      await waitFor(
        'the More Actions pick',
        async () => (await quickPickOf('history')) !== undefined,
        30_000,
      );
      deepStrictEqual(await pickOf('history'), {
        labels: MORE_ACTIONS,
        first: MORE_ACTIONS[0],
      });
    });

    it('F-0704 AC-27 (c0704-close-remote): Close Remote leaves an empty local window titled Visual Studio Code, and the volume still exists', async () => {
      await rememberPage('local');
      const known = openEmptyWindows();
      const shown = await failedCheck('c0704-no-docker');
      await answerDialog('history', 'Close Remote');
      const left = await emptyWindowAfter(known);
      deepStrictEqual(
        {
          title: await windowTitle(left),
          remoteName: (await windowState(left)).remoteName,
          volumes: (await dockerLines('volume', 'ls', '-q')).includes(
            shown.volume,
          ),
        },
        {title: 'Visual Studio Code', remoteName: null, volumes: true},
      );
      await closeWindow(left);
    });

    it('F-0704 AC-32 (c0704-escape): Escape on the dialog leaves the window disconnected, with the Dev Containers terminal tab opened', async () => {
      await failedCheck('c0704-no-git');
      await pressEscape('history');
      await waitFor(
        'the Dev Containers terminal tab',
        async () =>
          (await terminalTabsOf('history')).some(label =>
            label.includes('Dev Containers'),
          ),
        30_000,
      );
      deepStrictEqual(
        {
          title: await windowTitle('history'),
          indicator: await connectedIndicator('history'),
        },
        {
          title: 'history [Dev Container] - Visual Studio Code',
          indicator: 'Disconnected from Dev Container',
        },
      );
    });

    it('F-0704 AC-25 (c0704-recovery): the recovery button shows the S372 notification, the recovery title, and core’s Workspace does not exist dialog', async () => {
      await failedCheck('c0704-no-docker');
      await answerDialog('history', RECOVERY);
      let message = '';
      await waitFor(
        'the Workspace does not exist dialog',
        async () => {
          const shown = await dialogOf('history');
          message = `${shown?.message ?? ''} ${shown?.details ?? ''}`;
          if (message.includes('Do you trust')) {
            await answerDialog('history', 'Cancel');
          }
          return message.includes('Workspace does not exist');
        },
        120_000,
      );
      deepStrictEqual(
        {
          title: await windowTitle('history'),
          notified: (await toastsOfPages()).some(text =>
            text.includes('Reopen in Container'),
          ),
        },
        {
          title: 'history [Recovery Container] - Visual Studio Code',
          notified: true,
        },
      );
    });

    it('F-0704 AC-24 (c0704-retry): removing the image setting and pressing Retry clones into the same volume', async () => {
      const shown = await failedCheck('c0704-no-docker');
      await userSettings({'dev.containers.bootstrapImage': undefined});
      await answerDialog('history', 'Retry');
      await connectedToContainer('history', 900_000);
      deepStrictEqual(
        {
          volumes: (await clonedVolumes(repositories.historyUrl)).map(
            line => line.split(' ')[0],
          ),
          readme: (await folderOfVolume(shown.volume, 'history'))
            .split(' ')
            .includes('.devcontainer'),
        },
        {volumes: [shown.volume], readme: true},
      );
      await closeWindow('history');
    });
  });

  describe('a bootstrap image or socket that cannot work', () => {
    afterEach(async () => {
      await userSettings({
        'dev.containers.bootstrapImage': undefined,
        'dev.containers.dockerSocketPath': undefined,
      });
      await removeClone(repositories.historyUrl);
    });

    it('F-0704 AC-14 (c0704-absent-image): an image that cannot be found shows S034 with four buttons, no container ever appears, and the volume is left', async () => {
      const image = '127.0.0.1:9/c0704-absent:1';
      const watch = watchBootstraps(image);
      const shown = await failedCheck(image);
      const sightings = await watch.stop();
      deepStrictEqual(
        {
          detail: shown.detail,
          buttons: shown.buttons,
          containers: sightings.length,
          volumes: (await clonedVolumes(repositories.historyUrl)).length,
        },
        {detail: ` ${S034}`, buttons: FOUR_BUTTONS, containers: 0, volumes: 1},
      );
    });

    it('F-0704 AC-10, AC-23, AC-28 (c0704-missing-socket): a missing socket path clones, leaves an empty directory there, and shows S034 naming the default socket, with the container gone and the clone in the volume', async () => {
      await userSettings({'dev.containers.dockerSocketPath': MISSING});
      const mark = containersLog().length;
      await startClone(repositories.historyUrl);
      const dialog = await waitForDialog('history', 900_000);
      const lines = containersLog().slice(mark);
      await waitFor(
        'the bootstrap container to go',
        async () => (await bootstrapsOf(BOOTSTRAP)).length === 0,
        10_000,
      );
      const volume = await volumeOf(repositories.historyUrl);
      deepStrictEqual(
        {
          detail: `${dialog.message} ${dialog.details}`,
          docker: lines.some(line => line.includes('docker found')),
          error: lines.some(line =>
            line.includes('unix:///var/run/docker.sock'),
          ),
          directory: await docker(
            'run',
            '--rm',
            '--volume',
            '/tmp:/t',
            '--entrypoint',
            'sh',
            BOOTSTRAP,
            '-c',
            `[ -d /t/${MISSING.split('/')[2] ?? ''}/docker.sock ] && echo directory`,
          ),
          clone: (await folderOfVolume(volume, 'history')).includes('five.txt'),
        },
        {
          detail: ` ${S034}`,
          docker: true,
          error: true,
          directory: 'directory',
          clone: true,
        },
      );
    });

    it('F-0704 AC-3, AC-17 (c0704-socket-symlink): a socket path that is a symlink is the bind source unchanged', async () => {
      await userSettings({'dev.containers.dockerSocketPath': SYMLINK});
      const watch = watchBootstraps();
      await startClone(repositories.historyUrl);
      await connectedToContainer('history', 900_000);
      const sightings = await watch.stop();
      deepStrictEqual(
        sightings
          .flatMap(sighting => sighting.mounts)
          .find(mount => mount.destination === '/var/run/docker.sock'),
        {source: SYMLINK, destination: '/var/run/docker.sock'},
      );
      await closeWindow('history');
    });
  });

  describe('repositories with other configurations', () => {
    afterEach(async () => {
      await removeClone(repositories.rootConfigUrl);
      await removeClone(repositories.noConfigUrl);
    });

    it('F-0704 AC-16 (c0704-root-config): a repository whose only configuration is a root .devcontainer.json connects with its name in the title', async () => {
      await startClone(repositories.rootConfigUrl);
      await connectedToContainer('root-config', 900_000);
      strictEqual(
        (await windowTitle('root-config')).includes(
          '[Dev Container: c0704-root-config]',
        ),
        true,
      );
      await closeWindow('root-config');
    });

    it('F-0704 AC-16, AC-31 (c0704-no-config): a repository with no configuration opens the template picker while the bootstrap container runs, the same container stays through the pickers, and it is removed after the connection', async () => {
      const watch = watchBootstraps();
      await startClone(repositories.noConfigUrl);
      await waitForQuickPick('no-config', 900_000);
      const duringPick = await bootstrapsOf(BOOTSTRAP);
      await chooseQuickPickRow('no-config', 'Alpine');
      await takeOptionScreen('no-config', ALPINE_OPTION);
      await takeFeatureScreen('no-config');
      await connectedToContainer('no-config', 900_000);
      await waitFor(
        'the bootstrap container to go',
        async () => (await bootstrapsOf(BOOTSTRAP)).length === 0,
        20_000,
      );
      const sightings = await watch.stop();
      deepStrictEqual(
        {
          duringPick: duringPick.length,
          sameContainer: sightings.length,
        },
        {duringPick: 1, sameContainer: 1},
      );
      await closeWindow('no-config');
    });
  });
});
