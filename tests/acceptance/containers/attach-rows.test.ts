import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {
  devContainerFolder,
  inWindow,
  runLabelArguments,
  variable,
} from '../windows/harness.ts';
import {
  labelledContainer,
  menuOf,
  rowOf,
  rowsWhen,
  shownRows,
  underDevContainers,
} from '../windows/dev-containers-view.ts';
import {type RowDetails, rowInlineActions} from '../windows/renderer.ts';
import {VIEW} from '../windows/dev-containers-view.ts';

const execFileAsync = promisify(execFile);

/** The two Attach items of a plain row, in the order the menus and the inline bar list them. */
const ATTACH_ITEMS = ['Attach in Current Window', 'Attach in New Window'];

/** The menu of a plain container that runs or is paused (F-0901 AC-7, AC-41). */
const PLAIN_MENU = [
  ...ATTACH_ITEMS,
  'Show Details',
  'Inspect',
  'Show Container Log',
  'Stop Container',
  'Remove Container',
];

/** Starts the container `name` of the harness's image, with no dev container label, and leaves it running. */
async function plainContainer(name: string): Promise<void> {
  await execFileAsync('docker', [
    'run',
    '--detach',
    '--name',
    name,
    ...runLabelArguments(),
    variable('HARNESS_DEVCONTAINER_IMAGE'),
    'sleep',
    '600',
  ]);
}

/** The label the view gives a plain container of the harness's image: its image reference. */
function plainLabel(): string {
  return variable('HARNESS_DEVCONTAINER_IMAGE');
}

/**
 * Waits until the view shows exactly one row labelled with the image, that of the container `name`, with the icon
 * `icon` when given and every label of `also` listed, and gives the rows. Any other plain row of the image would make a
 * read of the label mean another container.
 */
async function onlyPlainRow(
  name: string,
  icon?: string,
  also: readonly string[] = [],
): Promise<RowDetails[]> {
  await inWindow('local', 'workbench.view.remote');
  return rowsWhen('local', rows => {
    const plain = rows.filter(each => each.label === plainLabel());
    return (
      plain.length === 1 &&
      plain[0]?.description === name &&
      (icon === undefined || plain[0].icon === icon) &&
      also.every(label => rows.some(each => each.label === label))
    );
  });
}

describe('the attach rows of the Dev Containers view (card containers-165, #2032)', function () {
  this.timeout(600_000);
  const made: string[] = [];

  afterEach(async () => {
    for (const name of made.splice(0)) {
      await execFileAsync('docker', ['rm', '-f', name]).catch(() => undefined);
    }
  });

  it('F-0901 AC-7 (c165-groups): two dev containers and a plain one are in two groups, the plain row is labelled by its image with the Attach actions inline and in a menu of seven items', async () => {
    const first = devContainerFolder('c165-ac7-a');
    const second = devContainerFolder('c165-ac7-b');
    made.push('c165-ac7-a-box', 'c165-ac7-b-box', 'c165-ac7-plain');
    // Made in the reverse of the alphabet, so that the order shown is not the order made.
    await labelledContainer(
      'c165-ac7-b-box',
      {'devcontainer.local_folder': second},
      'exited',
    );
    await labelledContainer(
      'c165-ac7-a-box',
      {'devcontainer.local_folder': first},
      'exited',
    );
    await plainContainer('c165-ac7-plain');
    const rows = await onlyPlainRow('c165-ac7-plain', undefined, [
      'c165-ac7-a',
      'c165-ac7-b',
    ]);
    const headers = rows
      .filter(each => each.label === VIEW || each.label === 'Other Containers')
      .map(each => each.label);
    const inline = await rowInlineActions('local', VIEW, plainLabel());
    deepStrictEqual(
      [
        headers,
        underDevContainers(rows, 'c165-ac7-a'),
        underDevContainers(rows, 'c165-ac7-b'),
        rows.findIndex(each => each.label === 'c165-ac7-a') <
          rows.findIndex(each => each.label === 'c165-ac7-b'),
        underDevContainers(rows, plainLabel()),
        rowOf(rows, plainLabel()).description,
        inline,
        await menuOf(plainLabel()),
      ],
      [
        [VIEW, 'Other Containers'],
        true,
        true,
        true,
        false,
        'c165-ac7-plain',
        [...ATTACH_ITEMS, 'Remove Container'],
        PLAIN_MENU,
      ],
    );
  });

  it('F-0901 AC-41 (c165-paused): a paused plain container offers Stop Container and Remove Container and no Start Container, with the Attach items', async () => {
    made.push('c165-ac41-plain');
    await plainContainer('c165-ac41-plain');
    await execFileAsync('docker', ['pause', 'c165-ac41-plain']);
    // The row is first read while the container runs: its menu is the paused one only once its icon is.
    await onlyPlainRow('c165-ac41-plain', 'vm-outline');
    deepStrictEqual(await menuOf(plainLabel()), PLAIN_MENU);
  });

  it('F-0902 AC-9 (c3848-configured): the single row of a configured dev container offers Open in Container in Current and New Window and no Attach', async () => {
    const folder = devContainerFolder('c3848-configured');
    made.push('c3848-configured-box');
    await labelledContainer(
      'c3848-configured-box',
      {'devcontainer.local_folder': folder},
      'exited',
    );
    await shownRows(['c3848-configured']);
    const menu = await menuOf('c3848-configured');
    deepStrictEqual(
      [
        menu.filter(item => item.startsWith('Open in Container')),
        menu.filter(item => item.startsWith('Attach')),
      ],
      [
        [
          'Open in Container in Current Window',
          'Open in Container in New Window',
        ],
        [],
      ],
    );
  });

  it('F-0901 AC-41 (c165-paused-folder): a paused container labelled with a folder offers Stop Container and Remove Container and no Start Container', async () => {
    const folder = devContainerFolder('c165-ac41-folder');
    made.push('c165-ac41-folder-box');
    await execFileAsync('docker', [
      'run',
      '--detach',
      '--name',
      'c165-ac41-folder-box',
      ...runLabelArguments(),
      '--label',
      `devcontainer.local_folder=${folder}`,
      variable('HARNESS_DEVCONTAINER_IMAGE'),
      'sleep',
      '600',
    ]);
    await execFileAsync('docker', ['pause', 'c165-ac41-folder-box']);
    await shownRows(['c165-ac41-folder']);
    await rowsWhen('local', rows =>
      rows.some(
        each => each.label === 'c165-ac41-folder' && each.icon === 'vm-outline',
      ),
    );
    deepStrictEqual(await menuOf('c165-ac41-folder'), [
      'Show Details',
      'Inspect',
      'Show Container Log',
      'Open in Container in Current Window',
      'Open in Container in New Window',
      'Stop Container',
      'Remove Container',
    ]);
  });

  it('F-0901 AC-7 (c165-plain-order): two plain rows of different images are listed under Other Containers in the alphabetical order of their labels, not the order they were made in', async () => {
    const image = variable('HARNESS_DEVCONTAINER_IMAGE');
    made.push('c165-ac7-zzz', 'c165-ac7-aaa');
    await execFileAsync('docker', ['tag', image, 'c165-zzz-image:latest']);
    await execFileAsync('docker', ['tag', image, 'c165-aaa-image:latest']);
    try {
      for (const [name, tagged] of [
        ['c165-ac7-zzz', 'c165-zzz-image:latest'],
        ['c165-ac7-aaa', 'c165-aaa-image:latest'],
      ] as const) {
        await execFileAsync('docker', [
          'run',
          '--detach',
          '--name',
          name,
          ...runLabelArguments(),
          tagged,
          'sleep',
          '600',
        ]);
      }
      const rows = await shownRows([
        'c165-zzz-image:latest',
        'c165-aaa-image:latest',
      ]);
      deepStrictEqual(
        rows
          .map(each => each.label)
          .filter(
            label =>
              label.startsWith('c165-') && label.endsWith('-image:latest'),
          ),
        ['c165-aaa-image:latest', 'c165-zzz-image:latest'],
      );
    } finally {
      await execFileAsync('docker', [
        'rm',
        '-f',
        'c165-ac7-zzz',
        'c165-ac7-aaa',
      ]).catch(() => undefined);
      await execFileAsync('docker', [
        'rmi',
        'c165-zzz-image:latest',
        'c165-aaa-image:latest',
      ]).catch(() => undefined);
    }
  });

  it('F-0901 AC-32 (c165-volume-label): a stopped container with only vsc.devcontainer.volume.name, and one with only vsch.local.volume, are each a plain row under Other Containers, labelled by the image and tied to its container, with the whole menu of an ordinary exited plain container', async () => {
    made.push('c165-ac32-plain', 'c165-ac32-volume', 'c165-ac32-local');
    await labelledContainer('c165-ac32-plain', {}, 'exited');
    const plainRows = await onlyPlainRow('c165-ac32-plain', 'vm');
    const plainMenu = await menuOf(plainLabel());
    await execFileAsync('docker', ['rm', '-f', 'c165-ac32-plain']);
    const read: unknown[] = [];
    for (const [name, labels] of [
      ['c165-ac32-volume', {'vsc.devcontainer.volume.name': 'c165-ac32'}],
      ['c165-ac32-local', {'vsch.local.volume': 'c165-ac32-local'}],
    ] as const) {
      await labelledContainer(name, labels, 'exited');
      const rows = await onlyPlainRow(name, 'vm');
      read.push([
        underDevContainers(rows, plainLabel()),
        rows.some(each => each.label === 'Other Containers'),
        await menuOf(plainLabel()),
        await rowInlineActions('local', VIEW, plainLabel()),
      ]);
      await execFileAsync('docker', ['rm', '-f', name]);
    }
    const expected = [
      false,
      true,
      plainMenu,
      [...ATTACH_ITEMS, 'Remove Container'],
    ];
    deepStrictEqual(
      [underDevContainers(plainRows, plainLabel()), read],
      [false, [expected, expected]],
    );
  });
});
