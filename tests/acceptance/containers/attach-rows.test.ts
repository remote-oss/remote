import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {
  devContainerFolder,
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
import {rowInlineActions} from '../windows/renderer.ts';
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
    await labelledContainer(
      'c165-ac7-a-box',
      {'devcontainer.local_folder': first},
      'exited',
    );
    await labelledContainer(
      'c165-ac7-b-box',
      {'devcontainer.local_folder': second},
      'exited',
    );
    await plainContainer('c165-ac7-plain');
    const rows = await shownRows(['c165-ac7-a', 'c165-ac7-b', plainLabel()]);
    const headers = rows
      .filter(each => each.label === VIEW || each.label === 'Other Containers')
      .map(each => each.label);
    const inline = await rowInlineActions('local', VIEW, plainLabel());
    deepStrictEqual(
      [
        headers,
        underDevContainers(rows, 'c165-ac7-a'),
        underDevContainers(rows, 'c165-ac7-b'),
        underDevContainers(rows, plainLabel()),
        rowOf(rows, plainLabel()).description,
        inline,
        await menuOf(plainLabel()),
      ],
      [
        [VIEW, 'Other Containers'],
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
    await shownRows([plainLabel()]);
    // The row is first read while the container runs: its menu is the paused one only once its icon is.
    await rowsWhen('local', rows =>
      rows.some(
        each => each.label === plainLabel() && each.icon === 'vm-outline',
      ),
    );
    deepStrictEqual(await menuOf(plainLabel()), PLAIN_MENU);
  });

  it('F-0901 AC-32 (c165-volume-label): a stopped container with only a volume label is a plain row under Other Containers, labelled by its image, with the Attach actions', async () => {
    made.push('c165-ac32-volume');
    await labelledContainer(
      'c165-ac32-volume',
      {'vsc.devcontainer.volume.name': 'c165-ac32'},
      'exited',
    );
    const rows = await shownRows([plainLabel()]);
    deepStrictEqual(
      [
        underDevContainers(rows, plainLabel()),
        rows.some(each => each.label === 'Other Containers'),
        (await menuOf(plainLabel())).slice(0, 2),
        await rowInlineActions('local', VIEW, plainLabel()),
      ],
      [false, true, ATTACH_ITEMS, [...ATTACH_ITEMS, 'Remove Container']],
    );
  });
});
