/**
 * @fileoverview F-0704, the bootstrap container of a clone into a volume, on a Linux engine (card #4185, part C of
 * #4182): the rows read the Linux button order and the daemon host's `/tmp`, so they run on Linux only; the platforms'
 * forms are part D's. The fixture images derive from the built-in bootstrap image and the repositories are served from
 * a container of the run, so nothing is pulled from a registry.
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
  dialogOf,
  notificationCentre,
  pressEscape,
  primaryButtonOf,
  quickPickOf,
  quickPickRows,
  rememberPage,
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

/** The placeholder of the pick that More Actions... and Escape open (S272), and of the template pick. */
const S272 = 'Pick an action to help resolve the problem.';
const TEMPLATE_PLACEHOLDER =
  'Select a container configuration template or enter a custom template id';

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
  /** The commands `docker top` listed in the container, with the time of each read. */
  processes: Array<{time: number; commands: string[]}>;
}

/** A watch over the bootstrap containers: the containers `docker ps -a` listed every 250 ms, with their states. */
interface Watch {
  stop(): Promise<Sighting[]>;
}

/** The commands `docker top` lists in the container, and when it was asked. */
async function processesOf(
  containerId: string,
): Promise<{time: number; commands: string[]}> {
  const time = Date.now();
  const listing = await docker('top', containerId, '-o', 'pid,user,comm').catch(
    () => '',
  );
  return {
    time,
    commands: listing
      .split('\n')
      .slice(1)
      .map(entry => entry.trim().split(/\s+/).at(-1) ?? ''),
  };
}

/** Starts watching the containers of the bootstrap image (and of images that derive from it). */
function watchBootstraps(): Watch {
  const seen = new Map<string, Sighting>();
  const state = {stopped: false};
  const running = (async () => {
    while (!state.stopped) {
      const listed = await dockerLines(
        'ps',
        '-a',
        '--no-trunc',
        '--filter',
        `ancestor=${BOOTSTRAP}`,
        '--format',
        '{{.ID}} {{.State}}',
      ).catch(() => [] as string[]);
      for (const line of listed) {
        const [containerId = '', stateNow = ''] = line.split(' ');
        const sampled =
          stateNow === 'running' ? await processesOf(containerId) : undefined;
        let sighting = seen.get(containerId);
        if (sighting === undefined) {
          sighting = {
            id: containerId,
            firstSeen: Date.now(),
            lastSeen: Date.now(),
            states: [],
            mounts: [],
            processes: [],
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
        if (sampled !== undefined) {
          sighting.processes.push(sampled);
        }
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

/** The image events a build leaves: the classic image store tags, the containerd image store creates or updates. */
const BUILD_ACTIONS = new Set(['tag', 'create', 'update']);

/** An image event of the engine: its action, the name it carries and its id. */
interface ImageEvent {
  action: string;
  name: string;
  imageId: string;
}

/** Whether the event is one of the bootstrap tag, by the name it carries. */
function isBootstrapEvent(event: ImageEvent): boolean {
  return event.name.startsWith('vsc-volume-bootstrap');
}

/**
 * `docker events` on every image event, collected until stopped: the daemon's own filter on the image name sees nothing
 * on a containerd image store, so the events are read whole and the bootstrap's are picked in code.
 */
function watchImageEvents(): {stop(): ImageEvent[]} {
  const collected: ImageEvent[] = [];
  const events: ChildProcess = spawn(
    'docker',
    [
      'events',
      '--filter',
      'type=image',
      '--format',
      '{{.Action}}|{{.Actor.Attributes.name}}|{{.Actor.ID}}',
    ],
    {stdio: ['ignore', 'pipe', 'ignore']},
  );
  events.stdout?.setEncoding('utf8');
  events.stdout?.on('data', (chunk: string) => {
    for (const line of chunk.split('\n').filter(each => each !== '')) {
      const [action = '', name = '', imageId = ''] = line.split('|');
      collected.push({action, name, imageId});
    }
  });
  return {
    stop: () => {
      events.kill();
      return collected;
    },
  };
}

/** When the engine last tagged the bootstrap image, or the empty text without one: it moves with every build. */
async function tagTimeOfBootstrap(): Promise<string> {
  return docker(
    'image',
    'inspect',
    '--format',
    '{{.Metadata.LastTagTime}} {{.Id}}',
    BOOTSTRAP,
  ).catch(() => '');
}

/** A container the engine created: when (in milliseconds), its full id and the image it was made from. */
interface Creation {
  time: number;
  id: string;
  image: string;
}

/** `docker events` on the creation of containers, whatever their image, collected until stopped. */
function watchCreations(): {stop(): Creation[]} {
  const created: Creation[] = [];
  const events: ChildProcess = spawn(
    'docker',
    [
      'events',
      '--filter',
      'type=container',
      '--filter',
      'event=create',
      '--format',
      '{{.TimeNano}} {{.Actor.ID}} {{.Actor.Attributes.image}}',
    ],
    {stdio: ['ignore', 'pipe', 'ignore']},
  );
  events.stdout?.setEncoding('utf8');
  events.stdout?.on('data', (chunk: string) => {
    for (const line of chunk.split('\n').filter(each => each !== '')) {
      const [nano = '', containerId = '', image = ''] = line.split(' ');
      created.push({
        time: Number(nano.slice(0, -6)),
        id: containerId,
        image,
      });
    }
  });
  return {
    stop: () => {
      events.kill();
      return created;
    },
  };
}

/** The placeholder of the pick, the label of its rows, and the label of the row core has focused. */
async function pickOf(
  name: string,
): Promise<{placeholder: string; labels: string[]; first: string}> {
  const rows = await quickPickRows(name);
  return {
    placeholder: (await quickPickOf(name))?.placeholder ?? '',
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
  before(function () {
    if (process.platform !== 'linux') {
      this.skip();
    }
  });
  let repositories: BrokenRepository;
  let settingsBefore: string | undefined;
  let saved = false;
  let kept: string[] = [];

  before(async () => {
    settingsBefore = readUserSettings();
    saved = true;
    repositories = await startBrokenRepository();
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
    if (!saved) {
      return;
    }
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
    await docker(
      'run',
      '--rm',
      '--volume',
      '/tmp:/t',
      '--entrypoint',
      'rm',
      BOOTSTRAP,
      '-rf',
      `/t/${MISSING.split('/')[2] ?? 'c0704-missing'}`,
    );
    for (const name of Object.keys(FIXTURE_IMAGES)) {
      await docker('rmi', '--force', name).catch(() => undefined);
    }
  });

  describe('the default run', () => {
    /** What one default clone of the history repository showed, from its start to its bootstrap's removal. */
    interface Run {
      images: ImageEvent[];
      tagBefore: string;
      tagAfter: string;
      creations: Creation[];
      sightings: Sighting[];
      volume: string;
      title: string;
      lines: string[];
      connectedAt: number;
      goneAt: number;
      history: Record<string, string>;
      notices: string[];
    }
    let runs: [Run, Run];

    /** One default clone of the history repository, read from its connected window to its bootstrap's removal. */
    async function defaultRun(first: boolean): Promise<Run> {
      const tagBefore = await tagTimeOfBootstrap();
      const images = watchImageEvents();
      const creations = watchCreations();
      const watch = watchBootstraps();
      const mark = containersLog().length;
      await startClone(repositories.historyUrl);
      await connectedToContainer('history', 900_000);
      const connectedAt = Date.now();
      const title = await windowTitle('history');
      await waitFor(
        'the bootstrap container to go',
        async () => (await bootstrapsOf(BOOTSTRAP)).length === 0,
        20_000,
      );
      const goneAt = Date.now();
      const sightings = await watch.stop();
      const imageEvents = images.stop();
      const tagAfter = await tagTimeOfBootstrap();
      const created = creations.stop();
      const lines = containersLog().slice(mark);
      const notices = await notificationCentre('history');
      const volume = await volumeOf(repositories.historyUrl);
      const history = first ? await historyOf(volume) : {};
      await closeWindow('history');
      return {
        images: imageEvents,
        tagBefore,
        tagAfter,
        creations: created,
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
      runs = [await defaultRun(true), await defaultRun(false)];
    });

    after(async () => {
      await removeClone(repositories.historyUrl);
    });

    it('F-0704 AC-1 (c0704-build-every-run): each of two default clones builds the bootstrap tag and pulls nothing', () => {
      deepStrictEqual(
        runs.map(run => ({
          pulls: run.images.filter(
            event => isBootstrapEvent(event) && event.action === 'pull',
          ).length,
          built:
            run.images.some(
              event =>
                isBootstrapEvent(event) && BUILD_ACTIONS.has(event.action),
            ) || run.tagAfter !== run.tagBefore,
        })),
        [
          {pulls: 0, built: true},
          {pulls: 0, built: true},
        ],
        `the image events and tag times of the two runs: ${JSON.stringify(runs.map(run => ({images: run.images, tagBefore: run.tagBefore, tagAfter: run.tagAfter})))}`,
      );
    });

    it('F-0704 AC-3 (c0704-default-socket): the default socket is bound at /var/run/docker.sock', () => {
      deepStrictEqual(
        runs[0].sightings.flatMap(sighting =>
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
          runs[1].title.includes('[Dev Container'),
          runs[1].goneAt - runs[1].connectedAt <= 20_000,
        ],
        [true, true],
      );
    });

    it('F-0704 AC-15 (c0704-history): the clone has its whole history and tags, with no history warning in the notification centre', () => {
      deepStrictEqual(
        {
          history: runs[0].history,
          warned: runs[0].notices.some(text => /history/i.test(text)),
        },
        {
          history: {shallow: 'false', commits: '5', tags: 'annotated light'},
          warned: false,
        },
      );
    });

    it('F-0704 AC-20 (c0704-tools-line): the tool line lists all five found, and no server install comes before the clone', () => {
      const {lines} = runs[0];
      const toolLine = lines.findIndex(line =>
        line.includes(
          "the bootstrap container's tools: docker found, git found, node found, ssh found, git-lfs found",
        ),
      );
      const cloneStart = lines.findIndex(line =>
        line.includes('the relay host listens for ipc'),
      );
      const install = lines.findIndex(line =>
        line.includes('Installing VS Code Server'),
      );
      deepStrictEqual(
        [
          toolLine >= 0,
          cloneStart > toolLine,
          install === -1 || install > cloneStart,
        ],
        [true, true, true],
      );
    });

    it('F-0704 AC-21 (c0704-running-throughout): the connecting pass has one bootstrap container, mounting the volume at /workspaces, running from its start to its removal', () => {
      const sightings = runs[1].sightings;
      const last = sightings.at(-1);
      deepStrictEqual(
        {
          volume: last?.mounts.some(
            mount =>
              mount.destination === '/workspaces' &&
              mount.source.includes(runs[1].volume),
          ),
          states: last?.states.filter(
            state => !['removing', 'dead', 'created'].includes(state),
          ),
        },
        {volume: true, states: ['running']},
      );
    });

    it('F-0704 AC-23 (c0704-top-node): as the real container is created, docker top lists Node.js running Docker in the bootstrap container', () => {
      const [{sightings, creations}] = runs;
      const bootstraps = new Set(sightings.map(sighting => sighting.id));
      const real = creations.find(created => !bootstraps.has(created.id));
      deepStrictEqual(
        real !== undefined &&
          sightings.some(sighting =>
            sighting.processes.some(
              sample =>
                sample.time <= real.time + 2_000 &&
                sample.time >= real.time - 10_000 &&
                ['node', 'docker'].every(command =>
                  sample.commands.includes(command),
                ),
            ),
          ),
        true,
        `the real container and the last samples: ${JSON.stringify({
          real,
          firstSeen: sightings.map(sighting => sighting.firstSeen),
          samples: sightings.map(sighting =>
            sighting.processes.filter(
              sample =>
                real !== undefined &&
                sample.time >= real.time - 10_000 &&
                sample.time <= real.time + 2_000,
            ),
          ),
        })}`,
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
    primary: string | undefined;
    shownAt: number;
    volume: string;
  }> {
    await userSettings({'dev.containers.bootstrapImage': image});
    await startClone(source);
    const dialog = await waitForDialog(folder, 900_000);
    const shownAt = Date.now();
    return {
      detail: `${dialog.message} ${dialog.details}`,
      buttons: dialog.buttons,
      primary: await primaryButtonOf(folder),
      shownAt,
      volume: await volumeOf(source),
    };
  }

  /** The milliseconds from `shownAt` until no container of `image` is left, which the wait gives up on after 30 s. */
  async function millisecondsToGo(
    image: string,
    shownAt: number,
  ): Promise<number> {
    await waitFor(
      'the bootstrap container to go',
      async () => (await bootstrapsOf(image)).length === 0,
      30_000,
    );
    return Date.now() - shownAt;
  }

  /** The placeholder of the pick that Escape opens over the failure dialog of window `folder`. */
  async function escapePlaceholder(folder: string): Promise<string> {
    await pressEscape(folder);
    return (await waitForQuickPick(folder, 30_000)).placeholder;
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

    it('F-0704 AC-6 (c0704-no-docker): an image with no Docker CLI shows S344 with four buttons, Retry primary, the container goes within 10 s of the dialog, the volume is left empty, and Escape is More Actions...', async () => {
      const shown = await failedCheck('c0704-no-docker');
      const toGo = await millisecondsToGo('c0704-no-docker', shown.shownAt);
      deepStrictEqual(
        {
          detail: shown.detail,
          buttons: shown.buttons,
          primary: shown.primary,
          goneInTime: toGo <= 10_000,
          volume: await folderOfVolume(shown.volume, '.'),
          escape: await escapePlaceholder('history'),
        },
        {
          detail: ` ${S344}`,
          buttons: FOUR_BUTTONS,
          primary: 'Retry',
          goneInTime: true,
          volume: '',
          escape: S272,
        },
      );
    });

    it('F-0704 AC-7 (c0704-no-git): an image with no Git shows S345 with the same buttons, Retry primary, the container goes within 10 s of the dialog, the volume is left empty, and Escape is More Actions...', async () => {
      const shown = await failedCheck('c0704-no-git');
      const toGo = await millisecondsToGo('c0704-no-git', shown.shownAt);
      deepStrictEqual(
        {
          detail: shown.detail,
          buttons: shown.buttons,
          primary: shown.primary,
          goneInTime: toGo <= 10_000,
          volume: await folderOfVolume(shown.volume, '.'),
          escape: await escapePlaceholder('history'),
        },
        {
          detail: ` ${S345}`,
          buttons: FOUR_BUTTONS,
          primary: 'Retry',
          goneInTime: true,
          volume: '',
          escape: S272,
        },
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
        placeholder: S272,
        labels: MORE_ACTIONS,
        first: MORE_ACTIONS[0],
      });
    });

    it('F-0704 AC-27 (c0704-close-remote): Close Remote leaves an empty local window, whose title under the run’s title template is the empty brackets, and the volume still exists', async () => {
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
        {title: '[]', remoteName: null, volumes: true},
      );
      await closeWindow(left);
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

    it('F-0704 AC-14 (c0704-absent-image): an image that cannot be found shows S034 with four buttons, no container is created from the command to the dialog, and the volume is left', async () => {
      const creations = watchCreations();
      const shown = await failedCheck('127.0.0.1:9/c0704-absent:1');
      deepStrictEqual(
        {
          detail: shown.detail,
          buttons: shown.buttons,
          created: creations.stop().map(created => created.image),
          volumes: (await clonedVolumes(repositories.historyUrl)).length,
        },
        {detail: ` ${S034}`, buttons: FOUR_BUTTONS, created: [], volumes: 1},
      );
    });

    describe('a socket path that is missing', () => {
      let shown: {
        detail: string;
        lines: string[];
        sightings: Sighting[];
        volume: string;
      };

      before(async () => {
        // The default level of the log, which the daemon's own text is written at: the harness's info level is taken off.
        await userSettings({
          'dev.containers.dockerSocketPath': MISSING,
          'dev.containers.logLevel': undefined,
        });
        const watch = watchBootstraps();
        const mark = containersLog().length;
        await startClone(repositories.historyUrl);
        const dialog = await waitForDialog('history', 900_000);
        const lines = containersLog().slice(mark);
        await waitFor(
          'the bootstrap container to go',
          async () => (await bootstrapsOf(BOOTSTRAP)).length === 0,
          10_000,
        );
        shown = {
          detail: `${dialog.message} ${dialog.details}`,
          lines,
          sightings: await watch.stop(),
          volume: await volumeOf(repositories.historyUrl),
        };
      });

      it('F-0704 AC-10, AC-28 (c0704-missing-socket): the clone leaves an empty directory at the path, S034 shows and not S344 or S345, and the container is gone with the full clone in the volume', async () => {
        deepStrictEqual(
          {
            detail: shown.detail,
            docker: shown.lines.some(line => line.includes('docker found')),
            directory: await docker(
              'run',
              '--rm',
              '--volume',
              '/tmp:/t',
              '--entrypoint',
              'sh',
              BOOTSTRAP,
              '-c',
              'if [ -d "/t/$0" ] && [ -z "$(ls -A "/t/$0")" ]; then echo empty-directory; else echo not-empty-directory; fi',
              MISSING.replace('/tmp/', ''),
            ),
            history: await historyOf(shown.volume),
          },
          {
            detail: ` ${S034}`,
            docker: true,
            directory: 'empty-directory',
            history: {
              shallow: 'false',
              commits: '5',
              tags: 'annotated light',
            },
          },
        );
      });

      it('F-0704 AC-23 (c0704-socket-error): at the default log level, debug, the bootstrap container binds the missing path at /var/run/docker.sock, and the log has the daemon-connection error for unix:///var/run/docker.sock before the failed docker command', () => {
        const daemon = shown.lines.findIndex(line =>
          line.includes(
            'Cannot connect to the Docker daemon at unix:///var/run/docker.sock',
          ),
        );
        const failed = shown.lines.findIndex(line =>
          line.includes('Command failed: docker ps'),
        );
        deepStrictEqual(
          {
            bound: shown.sightings
              .flatMap(sighting => sighting.mounts)
              .find(mount => mount.destination === '/var/run/docker.sock')
              ?.source,
            daemonBeforeFailed: daemon >= 0 && daemon < failed,
          },
          {bound: MISSING, daemonBeforeFailed: true},
        );
      });

      after(async () => {
        await userSettings({'dev.containers.logLevel': 'info'});
      });
    });

    it('F-0704 AC-3 (c0704-socket-symlink): a socket path that is a symlink is the bind source unchanged', async () => {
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

    it('F-0704 AC-16, AC-31 (c0704-no-config): a repository with no configuration opens the template picker while the one bootstrap container runs, it stays running through the pickers, and it is removed after the connection', async () => {
      const watch = watchBootstraps();
      await startClone(repositories.noConfigUrl);
      const pick = await waitForQuickPick('no-config', 900_000);
      const duringPick = await dockerLines(
        'ps',
        '-q',
        '--filter',
        'status=running',
        '--filter',
        `ancestor=${BOOTSTRAP}`,
      );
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
          placeholder: pick.placeholder,
          duringPick: duringPick.length,
          containers: sightings.length,
          states: sightings[0]?.states.filter(
            state => !['removing', 'dead', 'created'].includes(state),
          ),
        },
        {
          placeholder: TEMPLATE_PLACEHOLDER,
          duringPick: 1,
          containers: 1,
          states: ['running'],
        },
      );
      await closeWindow('no-config');
    });
  });
});
