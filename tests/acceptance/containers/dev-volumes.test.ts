import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {
  activeEditorTextOf,
  containersLogStampedSince,
  inWindow,
  runLabelArguments,
  runScopedName,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {
  answerDialog,
  hoverCleared,
  notificationCentre,
  paneBodyHeight,
  paneExpanded,
  pressEscape,
  remoteExplorerSections,
  rowContextMenu,
  rowDetails,
  type RowDetails,
  rowMenuAction,
  rowTooltipLines,
  waitForDialog,
  welcomeText,
} from '../windows/renderer.ts';

const execFileAsync = promisify(execFile);

/** The name of the view. */
const VOLUMES = 'Dev Volumes';

/** The label that makes a volume the extension's own unique one, and the one that names its repository. */
const UNIQUE = 'vsch.local.repository.unique';
const REPOSITORY = 'vsch.local.repository';

/** The labels that carry a volume's pull request and branch. */
const PULL_REQUEST = 'vsch.local.repository.pullRequestId';
const BRANCH = 'vsch.local.repository.branch';

/** What `docker <argv>` printed, trimmed. */
async function docker(...argv: string[]): Promise<string> {
  const {stdout} = await execFileAsync('docker', argv);
  return stdout.trim();
}

/** Whether Docker has a volume by that name. */
async function exists(volume: string): Promise<boolean> {
  return docker('volume', 'inspect', volume).then(
    () => true,
    () => false,
  );
}

/** Makes the volume `base`, scoped to the run, with the labels; gives its name. */
async function made(
  base: string,
  labels: Readonly<Record<string, string>> = {},
): Promise<string> {
  const volume = runScopedName(base);
  await docker(
    'volume',
    'create',
    ...Object.entries(labels).flatMap(([key, value]) => [
      '--label',
      `${key}=${value}`,
    ]),
    volume,
  );
  return volume;
}

/** The lines of the Dev Containers log that tell how the volumes were listed and how the Docker events process went. */
const LISTING_LINE = /volume|docker events/iu;

/** When each row of the file started, with its name, in the form of the log's stamps. */
const rowStarts: string[] = [];

/** What a wait for the rows of the view found when it ended without them; a read that threw gives its text. */
interface TimeoutRecord {
  expanded: boolean | null | string;
  height: number | null | string;
  sections: Array<[string, string[] | null | string]> | null | string;
  engine: string[] | null | string;
  logLines: string[] | null | string;
  rowStarts: string[];
}

/** What `read` gives, `null` for none, or the text of what it threw, so that a record never throws. */
async function recorded<T>(
  read: () => Promise<T | undefined> | T | undefined,
): Promise<T | null | string> {
  try {
    return (await read()) ?? null;
  } catch (caught) {
    return String(caught);
  }
}

/** The view, the other sections of the Remote Explorer, the engine's volumes and the log, read when a wait ends. */
async function timeoutRecord(): Promise<TimeoutRecord> {
  return {
    expanded: await recorded(() => paneExpanded('local', VOLUMES)),
    height: await recorded(() => paneBodyHeight('local', VOLUMES)),
    sections: await recorded(async () => {
      const others: Array<[string, string[] | null | string]> = [];
      for (const title of await remoteExplorerSections('local')) {
        if (title !== VOLUMES) {
          others.push([
            title,
            await recorded(async () =>
              (await rowDetails('local', title))?.map(each => each.label),
            ),
          ]);
        }
      }
      return others;
    }),
    engine: await recorded(async () =>
      (await docker('volume', 'ls', '--format', '{{.Name}}'))
        .split('\n')
        .filter(name => name !== ''),
    ),
    logLines: await recorded(() =>
      containersLogStampedSince(0).filter(line => LISTING_LINE.test(line)),
    ),
    rowStarts,
  };
}

/** The rows of the Dev Volumes view of the local window that `ready` accepts; a timeout carries the record of what was there. */
async function rowsWhen(
  ready: (rows: RowDetails[]) => boolean,
  milliseconds = 60_000,
): Promise<RowDetails[]> {
  await inWindow('local', 'workbench.view.remote');
  let shown: RowDetails[] = [];
  try {
    await waitFor(
      `the rows of ${VOLUMES} in the local window`,
      async () => {
        try {
          shown = (await rowDetails('local', VOLUMES)) ?? [];
        } catch {
          return false;
        }
        return ready(shown);
      },
      milliseconds,
    );
  } catch (caught) {
    throw new Error(
      `${caught instanceof Error ? caught.message : String(caught)}; ${JSON.stringify(await timeoutRecord())}`,
      {cause: caught},
    );
  }
  return shown;
}

/** Waits until the view lists a row labelled `label`. */
function listing(label: string): Promise<RowDetails[]> {
  return rowsWhen(rows => rows.some(each => each.label === label));
}

/** The rows of the view once `ready` accepts them, or the rows it shows after 15 seconds when it never does: a wait that is a value. */
function rowsOrShown(
  ready: (rows: RowDetails[]) => boolean,
): Promise<RowDetails[]> {
  return rowsWhen(ready, 15_000).catch(() =>
    rowDetails('local', VOLUMES).then(shown => shown ?? []),
  );
}

/** Whether `rows` hold the view's reference row `sentinel`: a negative read needs it, since an empty view lists no row at all. */
function drawnWith(rows: readonly RowDetails[], sentinel: string): boolean {
  return rows.some(each => each.label === sentinel);
}

/** Whether the notification centre of the local window holds a message that starts with `start`. */
async function notified(start: string): Promise<boolean> {
  return (await notificationCentre('local')).some(text =>
    text.startsWith(start),
  );
}

/** The lines of the tooltip of the row `label`, read with no hover of an earlier look still shown. */
async function tooltipOf(label: string): Promise<string[]> {
  await hoverCleared('local', VOLUMES);
  return rowTooltipLines('local', VOLUMES, label);
}

/** `lines` with the time line, which names how long ago the volume was made, as `<age>`. */
function agedAs(lines: readonly string[]): string[] {
  return lines.map(line => (line.endsWith(' ago') ? '<age>' : line));
}

describe('the Dev Volumes view (card containers-167)', function () {
  this.timeout(600_000);
  const volumes: string[] = [];
  const containers: string[] = [];
  let sentinel = '';

  before(async () => {
    sentinel = await made('c167-sentinel');
  });

  after(async () => {
    await docker('volume', 'rm', '-f', sentinel).catch(() => undefined);
  });

  beforeEach(function () {
    const title = this.currentTest?.title ?? '';
    rowStarts.push(
      `${new Date().toISOString()} ${/\(([\w-]+)\)/u.exec(title)?.[1] ?? title}`,
    );
  });

  async function volumeMade(
    base: string,
    labels: Readonly<Record<string, string>> = {},
  ): Promise<string> {
    const volume = await made(base, labels);
    volumes.push(volume);
    return volume;
  }

  /** Makes the container `name` (run-scoped) that mounts `volume`: created only, or running; its name is kept to be removed. */
  async function containerMounting(
    volume: string,
    name: string,
    running: boolean,
  ): Promise<string> {
    const container = runScopedName(name);
    containers.push(container);
    await docker(
      running ? 'run' : 'create',
      ...(running ? ['-d'] : []),
      '--name',
      container,
      ...runLabelArguments(),
      '-v',
      `${volume}:/data`,
      variable('HARNESS_DEVCONTAINER_IMAGE'),
      ...(running ? ['sleep', '600'] : ['true']),
    );
    return container;
  }

  afterEach(async () => {
    for (const container of containers.splice(0)) {
      await docker('rm', '-f', container).catch(() => undefined);
    }
    for (const volume of volumes.splice(0)) {
      await docker('volume', 'rm', '-f', volume).catch(() => undefined);
    }
  });

  it('F-0904 AC-5, AC-6 (c167-labels): a unique volume with any GitHub shape is labelled owner/repo in the value’s case, and an owner-only URL, another host, a non-GitHub source, a plain volume and a GitHub address that is not unique keep the raw Docker name', async () => {
    const shapes = [
      'https://github.com/Octocat/Linguist',
      'https://github.com/Octocat/Linguist.git',
      'https://github.com/Octocat/Linguist/',
      'http://github.com/Octocat/Linguist',
      'https://www.github.com/Octocat/Linguist',
      'https://GitHub.com/Octocat/Linguist',
      'https://github.com/Octocat/Linguist/tree/main',
      'git@github.com:Octocat/Linguist.git',
      'ssh://git@github.com/Octocat/Linguist.git',
    ];
    /**
     * The labels of the newest rows once volumes made with `specs` are in the view; the view draws only a few rows, and
     * the volumes made last are listed first. It waits for `expected`, and gives what the view shows when that never comes.
     */
    async function labelsOf(
      specs: ReadonlyArray<[string, Record<string, string>]>,
      expected: readonly string[],
    ): Promise<string[]> {
      // One second apart, so that no volume of an earlier batch ties with these in the view's order.
      await new Promise(resolve => setTimeout(resolve, 1500));
      for (const [base, labels] of specs) {
        await volumeMade(base, labels);
      }
      function newest(rows: RowDetails[]): string[] {
        return rows
          .slice(0, specs.length)
          .map(each => each.label)
          .sort();
      }
      const wanted = [...expected].sort();
      const rows = await rowsWhen(
        shown => newest(shown).join('\n') === wanted.join('\n'),
        15_000,
      ).catch(() => rowDetails('local', VOLUMES).then(shown => shown ?? []));
      return newest(rows);
    }
    function unique(value: string): Record<string, string> {
      return {[UNIQUE]: 'true', [REPOSITORY]: value};
    }
    const shapeLabels: string[][] = [];
    for (let start = 0; start < shapes.length; start += 3) {
      const batch = shapes.slice(start, start + 3);
      shapeLabels.push(
        await labelsOf(
          batch.map((value, index) => [
            `c167-shape-${String(start + index)}`,
            unique(value),
          ]),
          batch.map(() => 'Octocat/Linguist'),
        ),
      );
    }
    const keptSpecs: Array<[string, Record<string, string>]> = [
      ['c167-owner-only', unique('https://github.com/Octocat')],
      [
        'c167-enterprise',
        unique('https://github.example.com/Octocat/Linguist'),
      ],
      ['c167-elsewhere', unique('git://example.invalid/some/repo.git')],
      [
        'c167-notunique',
        {
          [UNIQUE]: 'false',
          [REPOSITORY]: 'https://github.com/Octocat/Linguist',
        },
      ],
      ['c167-plain', {}],
    ];
    const keptLabels = [
      ...(await labelsOf(
        keptSpecs.slice(0, 3),
        keptSpecs.slice(0, 3).map(([base]) => runScopedName(base)),
      )),
      ...(await labelsOf(
        keptSpecs.slice(3),
        keptSpecs.slice(3).map(([base]) => runScopedName(base)),
      )),
    ];
    deepStrictEqual(
      [shapeLabels.flat(), keptLabels.sort()],
      [
        shapes.map(() => 'Octocat/Linguist'),
        keptSpecs.map(([base]) => runScopedName(base)).sort(),
      ],
    );
  });

  it('F-0904 AC-23 (c6070-pull-request): a GitHub unique volume with a pull request label, and a branch label too, is labelled owner/repo with the description #<n> from the label, and its tooltip has the #<n> line after the source line and before the time line', async () => {
    await new Promise(resolve => setTimeout(resolve, 1500));
    await volumeMade('c6070-pull-request', {
      [UNIQUE]: 'true',
      [REPOSITORY]: 'https://github.com/Octocat/Linguist',
      [BRANCH]: 'feature/y',
      [PULL_REQUEST]: '42',
    });
    const rows = await listing('Octocat/Linguist');
    const own = rows.find(each => each.label === 'Octocat/Linguist');
    const lines = await tooltipOf('Octocat/Linguist');
    deepStrictEqual(
      {
        label: own?.label,
        description: own?.description,
        lines: agedAs(lines),
      },
      {
        label: 'Octocat/Linguist',
        description: '#42',
        lines: [
          'https://github.com/Octocat/Linguist',
          'feature/y',
          '#42',
          '<age>',
          'None',
        ],
      },
    );
  });

  it('F-0904 AC-31 (c6070-branch): a unique volume with a branch label and no pull request has the branch as its description when GitHub-recognized and none otherwise, a branch line after the source line for both, and a devVolume has neither', async () => {
    await new Promise(resolve => setTimeout(resolve, 1500));
    const branch = {[BRANCH]: 'feature/x'};
    await volumeMade('c6070-branch-github', {
      [UNIQUE]: 'true',
      [REPOSITORY]: 'https://github.com/Octocat/Linguist',
      ...branch,
    });
    const elsewhere = await volumeMade('c6070-branch-elsewhere', {
      [UNIQUE]: 'true',
      [REPOSITORY]: 'https://example.com/team/app.git',
      ...branch,
    });
    const plain = await volumeMade('c6070-branch-plain', {
      [REPOSITORY]: 'https://github.com/Octocat/Linguist',
      ...branch,
    });
    const labels = ['Octocat/Linguist', elsewhere, plain];
    const rows = await rowsWhen(shown =>
      labels.every(label => shown.some(each => each.label === label)),
    );
    const tooltips: string[][] = [];
    for (const label of labels) {
      tooltips.push(agedAs(await tooltipOf(label)));
    }
    deepStrictEqual(
      {
        descriptions: labels.map(
          label => rows.find(each => each.label === label)?.description,
        ),
        tooltips,
      },
      {
        descriptions: ['feature/x', '', ''],
        tooltips: [
          ['https://github.com/Octocat/Linguist', 'feature/x', '<age>', 'None'],
          ['https://example.com/team/app', 'feature/x', '<age>', 'None'],
          [plain, '<age>', 'None'],
        ],
      },
    );
  });

  it('F-0904 AC-32 (c6070-age): a volume made seconds ago has a tooltip time line of seconds below 30, and starting a container on it does not reset the age', async () => {
    await new Promise(resolve => setTimeout(resolve, 1500));
    // The Explorer is shown while the volume ages, so that the Remote Explorer draws its row only three seconds on.
    await inWindow('local', 'workbench.view.explorer');
    const volume = await volumeMade('c6070-age');
    const created = Date.parse(
      await docker('volume', 'inspect', '-f', '{{.CreatedAt}}', volume),
    );
    function ageSeconds(): number {
      return (Date.now() - created) / 1000;
    }
    await new Promise(resolve => setTimeout(resolve, 3000));
    const ageBeforeDrawn = ageSeconds();
    await listing(volume);
    function ageLine(lines: readonly string[]): string {
      return lines.find(line => line.endsWith(' ago')) ?? '';
    }
    function secondsOf(line: string): number {
      return Number(/^(\d+) seconds ago$/u.exec(line)?.[1] ?? Number.NaN);
    }
    /** Whether `line` is a phrase of an age between `earliest` and `latest` seconds, give or take a second: seconds, or one minute from 30 seconds. */
    function fits(line: string, earliest: number, latest: number): boolean {
      const seconds = /^(\d+) seconds? ago$/u.exec(line)?.[1];
      return seconds === undefined
        ? line === '1 minute ago' && latest + 1 >= 30 && earliest - 1 < 90
        : Number(seconds) >= Math.floor(earliest) - 1 &&
            Number(seconds) <= Math.ceil(latest) + 1;
    }
    const first = ageLine(await tooltipOf(volume));
    const ageAfterRead = ageSeconds();
    const ageAtStart = ageSeconds();
    const started = (
      await docker(
        'run',
        '-d',
        '--rm',
        ...runLabelArguments(),
        '-v',
        `${volume}:/data`,
        variable('HARNESS_DEVCONTAINER_IMAGE'),
        'sleep',
        '60',
      )
    ).split('\n')[0];
    containers.push(String(started));
    const container = (
      await docker('inspect', '-f', '{{.Name}}', String(started))
    ).replace(/^\//u, '');
    // The row is redrawn once its containers line names the started container; a wait that never sees it reads as a value.
    let lines = await tooltipOf(volume);
    let ageAfterSecond = ageSeconds();
    for (
      let attempt = 0;
      attempt < 15 && !lines.at(-1)?.includes(container);
      attempt += 1
    ) {
      await new Promise(resolve => setTimeout(resolve, 2000));
      lines = await tooltipOf(volume);
      ageAfterSecond = ageSeconds();
    }
    const second = ageLine(lines);
    deepStrictEqual(
      {
        phrase: /^\d+ seconds ago$/u.test(first),
        bounded: [
          secondsOf(first) >= Math.floor(ageBeforeDrawn) - 1,
          secondsOf(first) <= Math.ceil(ageAfterRead) + 1,
        ],
        underThirty: secondsOf(first) < 30,
        notReset: fits(second, ageAtStart, ageAfterSecond),
        redrawn: lines.at(-1)?.includes(container),
      },
      {
        phrase: true,
        bounded: [true, true],
        underThirty: true,
        notReset: true,
        redrawn: true,
      },
    );
  });

  it('F-0904 AC-15 (c167-order): the rows are newest first', async () => {
    const first = await volumeMade('c167-older');
    await new Promise(resolve => setTimeout(resolve, 1500));
    const second = await volumeMade('c167-newer');
    const rows = await rowsWhen(shown =>
      [first, second].every(label => shown.some(each => each.label === label)),
    );
    const labels = rows.map(each => each.label);
    deepStrictEqual(labels.indexOf(second) < labels.indexOf(first), true);
  });

  it('F-0904 AC-2 (c6071-non-github): a volume made with the labels of a clone from a source that is not GitHub is one row, the file-symlink-directory icon and its raw name as the label, with no welcome content', async () => {
    await new Promise(resolve => setTimeout(resolve, 1500));
    const volume = await volumeMade('c6071-non-github', {
      [UNIQUE]: 'true',
      [REPOSITORY]: 'https://example.com/team/app.git',
    });
    const rows = await rowsOrShown(shown =>
      shown.some(each => each.label === volume),
    );
    const own = rows.find(each => each.label === volume);
    deepStrictEqual(
      {
        label: own?.label,
        icon: own?.icon,
        welcome: await welcomeText('local', VOLUMES),
      },
      {label: volume, icon: 'file-symlink-directory', welcome: undefined},
    );
  });

  it('F-0904 AC-15 (c6071-same-second): volumes created in the same second are listed in ascending order of their raw names, whatever their labels', async () => {
    const bases = ['c6071-same-c', 'c6071-same-a', 'c6071-same-b'];
    const labelsOf: Array<Record<string, string>> = [
      {},
      {[REPOSITORY]: 'https://example.com/team/app.git'},
      {[UNIQUE]: 'true', [REPOSITORY]: 'https://example.com/team/app.git'},
    ];
    let names: string[] = [];
    let stamps: string[] = [];
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 1500));
      names = await Promise.all(
        bases.map((base, index) => volumeMade(base, labelsOf[index])),
      );
      stamps = await Promise.all(
        names.map(name =>
          docker('volume', 'inspect', '-f', '{{.CreatedAt}}', name),
        ),
      );
      if (new Set(stamps).size === 1) {
        break;
      }
      for (const volume of volumes.splice(0)) {
        await docker('volume', 'rm', '-f', volume);
      }
    }
    if (new Set(stamps).size !== 1) {
      console.log(
        `AC-15: the creation times of the last try: ${stamps.join(' ')}`,
      );
    }
    const rows = await rowsOrShown(shown =>
      names.every(label => shown.some(each => each.label === label)),
    );
    deepStrictEqual(
      {
        sameSecond: new Set(stamps).size === 1,
        order: rows
          .map(each => each.label)
          .filter(label => names.includes(label)),
      },
      {sameSecond: true, order: [...names].sort()},
    );
  });

  it('F-0904 AC-22 (c6071-outside): volumes made outside the extension, with no label, with a repository label and no unique one, and with unique=false, are rows with their raw names, and one with the repository label and unique=true is the row of an extension-made volume, owner/repo, all with the file-symlink-directory icon', async () => {
    await new Promise(resolve => setTimeout(resolve, 1500));
    const github = 'https://github.com/Octocat/Linguist';
    const unlabelled = await volumeMade('c6071-outside-none');
    const repository = await volumeMade('c6071-outside-repository', {
      [REPOSITORY]: github,
    });
    const notUnique = await volumeMade('c6071-outside-not-unique', {
      [REPOSITORY]: github,
      [UNIQUE]: 'false',
    });
    await volumeMade('c6071-outside-unique', {
      [REPOSITORY]: github,
      [UNIQUE]: 'true',
    });
    // The unique one is the row an extension-made volume with these labels shows (c167-labels): owner/repo.
    const labels = [unlabelled, repository, notUnique, 'Octocat/Linguist'];
    const rows = await rowsOrShown(shown =>
      labels.every(label => shown.some(each => each.label === label)),
    );
    deepStrictEqual(
      labels.map(label => {
        const own = rows.find(each => each.label === label);
        return {
          label: own?.label,
          description: own?.description,
          icon: own?.icon,
        };
      }),
      labels.map(label => ({
        label,
        description: '',
        icon: 'file-symlink-directory',
      })),
    );
  });

  it('F-0904 AC-33 (c167-names): no row for vscode, and none for a name of exactly 64 hexadecimal digits in any case, while 63 digits, a prefix before 64 digits and a normal name with the anonymous label are rows', async () => {
    await docker('volume', 'create', 'vscode');
    const lower = 'ab'.repeat(32);
    const upper = 'AB'.repeat(32);
    const short = `${'ab'.repeat(31)}a`;
    const prefixed = `c167-${runScopedName('p')}-${lower}`;
    for (const name of [lower, upper, short, prefixed]) {
      await docker('volume', 'create', name);
      volumes.push(name);
    }
    const anonymous = await volumeMade('c167-anonymous', {
      'com.docker.volume.anonymous': '',
    });
    const rows = await rowsWhen(shown =>
      [short, prefixed, anonymous].every(label =>
        shown.some(each => each.label === label),
      ),
    );
    const labels = rows.map(each => each.label);
    deepStrictEqual(
      [
        labels.includes('vscode'),
        labels.includes(lower),
        labels.includes(upper),
        labels.includes(short),
        labels.includes(prefixed),
        labels.includes(anonymous),
      ],
      [false, false, false, true, true, true],
    );
  });

  it('F-0904 AC-9, AC-17 (c167-remove): Remove on an unused volume asks with the raw name, Cancel deletes nothing and Remove deletes the volume and its row', async () => {
    const volume = await volumeMade('c167-remove', {
      [UNIQUE]: 'true',
      [REPOSITORY]: 'https://github.com/Octocat/Hello-World',
    });
    await listing('Octocat/Hello-World');
    const menu = await rowContextMenu('local', VOLUMES, 'Octocat/Hello-World');
    const noticesBefore = await notificationCentre('local');
    await rowMenuAction('local', VOLUMES, 'Octocat/Hello-World', 'Remove');
    const asked = await waitForDialog('local', 60_000);
    await answerDialog('local', 'Cancel');
    const keptAfterCancel = await exists(volume);
    await rowMenuAction('local', VOLUMES, 'Octocat/Hello-World', 'Remove');
    await waitForDialog('local', 60_000);
    await pressEscape('local');
    const keptAfterEscape = await exists(volume);
    await rowMenuAction('local', VOLUMES, 'Octocat/Hello-World', 'Remove');
    await waitForDialog('local', 60_000);
    await answerDialog('local', 'Remove');
    await waitFor(
      'the volume to be removed',
      async () => !(await exists(volume)),
      60_000,
    );
    const rows = await rowsWhen(
      shown =>
        drawnWith(shown, sentinel) &&
        !shown.some(each => each.label === 'Octocat/Hello-World'),
    );
    deepStrictEqual(
      [
        menu.includes('Inspect'),
        menu.includes('Remove'),
        asked.message,
        asked.details,
        asked.buttons.slice().sort(),
        [keptAfterCancel, keptAfterEscape],
        rows.some(each => each.label === 'Octocat/Hello-World'),
        await notificationCentre('local'),
      ],
      [
        true,
        true,
        '',
        `Are you sure you want to remove volume '${volume}'?`,
        ['Cancel', 'Remove'],
        [true, true],
        false,
        noticesBefore,
      ],
    );
  });

  it('F-0904 AC-10 (c167-in-use): Remove on a volume a created container mounts and on one a running container mounts shows only the in-use dialog with its OK button, and removes nothing', async () => {
    const shown: Array<[string, string, string[], boolean]> = [];
    for (const state of ['created', 'running']) {
      const volume = await volumeMade(`c167-inuse-${state}`);
      const container = runScopedName(`c167-inuse-${state}-box`);
      containers.push(container);
      await docker(
        state === 'created' ? 'create' : 'run',
        ...(state === 'created' ? [] : ['-d']),
        '--name',
        container,
        ...runLabelArguments(),
        '-v',
        `${volume}:/data`,
        variable('HARNESS_DEVCONTAINER_IMAGE'),
        ...(state === 'created' ? ['true'] : ['sleep', '600']),
      );
      await listing(volume);
      await rowMenuAction('local', VOLUMES, volume, 'Remove');
      const asked = await waitForDialog('local', 60_000);
      await answerDialog('local', 'OK');
      shown.push([
        asked.message,
        asked.details,
        asked.buttons,
        await exists(volume),
      ]);
      await docker('rm', '-f', container);
    }
    deepStrictEqual(
      shown,
      ['created', 'running'].map(state => [
        '',
        `Volume '${runScopedName(`c167-inuse-${state}`)}' is in use and cannot be removed.`,
        ['OK'],
        true,
      ]),
    );
  });

  it('F-0904 AC-14 (c167-vanished): a volume removed outside while the confirmation is open gives no error, no dialog and no notification when Remove is clicked, and the row is gone', async () => {
    const volume = await volumeMade('c167-vanished');
    await listing(volume);
    await rowMenuAction('local', VOLUMES, volume, 'Remove');
    await waitForDialog('local', 60_000);
    await docker('volume', 'rm', volume);
    await answerDialog('local', 'Remove');
    const rows = await rowsWhen(
      shown =>
        drawnWith(shown, sentinel) &&
        !shown.some(each => each.label === volume),
    );
    deepStrictEqual(
      [
        rows.some(each => each.label === volume),
        await notified('Error removing volume'),
      ],
      [false, false],
    );
  });

  it('F-0904 AC-28 (c167-refused): a container that starts using the volume while the confirmation is open makes Remove an error notification with Docker’s text, and the volume and its row stay', async () => {
    const volume = await volumeMade('c167-refused');
    const container = runScopedName('c167-refused-box');
    containers.push(container);
    await listing(volume);
    await rowMenuAction('local', VOLUMES, volume, 'Remove');
    await waitForDialog('local', 60_000);
    await docker(
      'create',
      '--name',
      container,
      ...runLabelArguments(),
      '-v',
      `${volume}:/data`,
      variable('HARNESS_DEVCONTAINER_IMAGE'),
      'true',
    );
    await answerDialog('local', 'Remove');
    await waitFor(
      'the error notification of the failed removal',
      () => notified('Error removing volume: '),
      60_000,
    );
    const rows = await rowsWhen(shown =>
      shown.some(each => each.label === volume),
    );
    deepStrictEqual(
      [await exists(volume), rows.some(each => each.label === volume)],
      [true, true],
    );
  });

  it('F-0904 AC-26 (c167-live): a volume made or removed outside appears or disappears within three seconds, without Refresh or a reload', async () => {
    await rowsWhen(shown => drawnWith(shown, sentinel));
    const volume = await volumeMade('c167-live');
    const appeared = await rowsWhen(
      shown => shown.some(each => each.label === volume),
      3_000,
    );
    await docker('volume', 'rm', volume);
    const gone = await rowsWhen(
      shown =>
        drawnWith(shown, sentinel) &&
        !shown.some(each => each.label === volume),
      3_000,
    );
    deepStrictEqual(
      [
        appeared.some(each => each.label === volume),
        gone.some(each => each.label === volume),
      ],
      [true, false],
    );
  });

  it('F-0902 AC-29 (c167-inspect): Inspect on a volume row opens a JSON tab with the volume’s object, its name and labels', async () => {
    const volume = await volumeMade('c167-inspect', {[UNIQUE]: 'false'});
    await listing(volume);
    await rowMenuAction('local', VOLUMES, volume, 'Inspect');
    let text: string | null = null;
    await waitFor(
      'the inspect document',
      async () => {
        text = await activeEditorTextOf('local');
        return text?.includes(volume) === true;
      },
      60_000,
    );
    const shown = JSON.parse(String(text)) as Record<string, unknown>;
    deepStrictEqual(
      [shown.Name, shown.Driver, shown.Labels, Object.keys(shown).sort()],
      [
        volume,
        'local',
        {[UNIQUE]: 'false'},
        [
          'CreatedAt',
          'Driver',
          'Labels',
          'Mountpoint',
          'Name',
          'Options',
          'Scope',
        ],
      ],
    );
  });

  it('F-0904 AC-7 (c6080-tooltip): the tooltip of a row has the source line of its kind, the age and the container line (none, or the mounting containers newest first), and no other line', async () => {
    // One second apart, so that no volume of an earlier row ties with these in the view's order.
    await new Promise(resolve => setTimeout(resolve, 1500));
    await volumeMade('c6080-github', {
      [UNIQUE]: 'true',
      [REPOSITORY]: 'https://github.com/Octocat/Linguist',
    });
    const webVolume = await volumeMade('c6080-web', {
      [UNIQUE]: 'true',
      [REPOSITORY]: 'https://example.com/team/app.git',
    });
    const gitVolume = await volumeMade('c6080-git', {
      [UNIQUE]: 'true',
      [REPOSITORY]: 'git://example.com/team/app.git',
    });
    const plain = await volumeMade('c6080-plain');
    const older = await containerMounting(plain, 'c6080-older', false);
    await new Promise(resolve => setTimeout(resolve, 1500));
    const newer = await containerMounting(plain, 'c6080-newer', true);
    const labels = ['Octocat/Linguist', webVolume, gitVolume, plain];
    await rowsWhen(
      shown => labels.every(label => shown.some(each => each.label === label)),
      60_000,
    );
    const read: Array<[string, boolean, ...string[]]> = [];
    for (const label of labels) {
      const [source = '', created = '', ...rest] = await tooltipOf(label);
      read.push([source, created.endsWith(' ago'), ...rest]);
    }
    deepStrictEqual(read, [
      ['https://github.com/Octocat/Linguist', true, 'None'],
      ['https://example.com/team/app', true, 'None'],
      ['git://example.com/team/app.git)', true, 'None'],
      [plain, true, `${newer}, ${older}`],
    ]);
  });

  it('F-0904 AC-27 (c6080-mounting): the container line of a volume that several containers mount lists every one, the one made last first, a created one and a stopped one included', async () => {
    const volume = await volumeMade('c6080-mounting');
    const created = await containerMounting(volume, 'c6080-a', false);
    await new Promise(resolve => setTimeout(resolve, 1500));
    const stopped = await containerMounting(volume, 'c6080-b', true);
    await docker('stop', '-t', '0', stopped);
    await new Promise(resolve => setTimeout(resolve, 1500));
    const running = await containerMounting(volume, 'c6080-c', true);
    await listing(volume);
    const lines = await tooltipOf(volume);
    deepStrictEqual(lines.at(-1), [running, stopped, created].join(', '));
  });
});
