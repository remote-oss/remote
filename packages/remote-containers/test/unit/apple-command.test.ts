import {deepStrictEqual} from 'node:assert';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {
  type AppleAttachPorts,
  appleAttachCommandOf,
  type ApplePickItem,
} from '../../src/attach/apple-command.ts';
import type {
  AppleContainer,
  AppleListing,
} from '../../src/attach/apple-containers.ts';

const WEB_CONTAINER: AppleContainer = {
  name: 'web',
  image: 'docker.io/library/nginx:1',
};

interface Scene {
  ports: AppleAttachPorts;
  events: string[];
  picks: Array<{placeholder: string; items: readonly ApplePickItem[]}>;
  attached: AppleContainer[];
  lines: () => string[];
}

/** The ports over a scripted world; every call is noted in `events`. */
function scene(options: {
  warning?: boolean;
  platform?: string;
  program?: string | undefined;
  listing?: AppleListing;
  answer?: string | undefined;
  picked?: AppleContainer | undefined;
}): Scene {
  const events: string[] = [];
  const picks: Scene['picks'] = [];
  const attached: AppleContainer[] = [];
  const sink = new MemorySink();
  const world = {program: '/usr/local/bin/container', ...options};
  const ports: AppleAttachPorts = {
    warning: () => {
      events.push('warning');
      return Promise.resolve(options.warning ?? true);
    },
    platform: options.platform ?? 'darwin',
    findProgram: () => {
      events.push('find');
      return Promise.resolve(
        'program' in options ? options.program : world.program,
      );
    },
    list: program => {
      events.push(`list ${program}`);
      return Promise.resolve(
        options.listing ?? {
          kind: 'listed',
          containers: [WEB_CONTAINER],
          notes: [],
        },
      );
    },
    pick: (placeholder, items) => {
      picks.push({placeholder, items});
      return Promise.resolve(options.picked);
    },
    showError: (message, detail, buttons) => {
      events.push(`error ${message} | ${detail} | ${buttons.join(',')}`);
      return Promise.resolve(options.answer);
    },
    showInformation: (detail, buttons) => {
      events.push(`information ${detail} | ${buttons.join(',')}`);
      return Promise.resolve(options.answer);
    },
    revealLog: () => {
      events.push('revealLog');
    },
    attach: container => {
      attached.push(container);
      return Promise.resolve();
    },
    translate: template => template,
    logger: createLogger(sink, {minimumLevel: () => 'info'}),
  };
  return {
    ports,
    events,
    picks,
    attached,
    lines: () => sink.lines.map(line => `${line.level}: ${line.message}`),
  };
}

describe('Attach to Running Apple Container (F-0605)', () => {
  it('F-0605 AC-6: a warning that is not accepted ends the command before any check', async () => {
    const world = scene({warning: false});
    await appleAttachCommandOf(world.ports)();
    deepStrictEqual([world.events, world.lines()], [['warning'], []]);
  });

  it('F-0605 AC-7, AC-8, AC-19: on any host but macOS the one OK dialog shows, the program is never looked for, and nothing is logged', async () => {
    const outcomes: Array<[string[], string[]]> = [];
    for (const platform of ['linux', 'win32']) {
      const world = scene({platform});
      await appleAttachCommandOf(world.ports)();
      outcomes.push([world.events, world.lines()]);
    }
    const dialog =
      'error Apple Containerization is only available on macOS. |  | OK';
    deepStrictEqual(outcomes, [
      [['warning', dialog], []],
      [['warning', dialog], []],
    ]);
  });

  it('F-0605 AC-9, AC-11: a program that is not found shows the two-line dialog after the lookup is logged, and Cancel ends it', async () => {
    const world = scene({program: undefined, answer: 'Cancel'});
    await appleAttachCommandOf(world.ports)();
    deepStrictEqual(
      [world.events, world.lines()],
      [
        [
          'warning',
          'find',
          'error Apple Container command not found. | Please ensure that the Apple Container CLI is installed and available in your PATH. | Cancel,Show Log',
        ],
        [
          'info: looking for the container program on the PATH and in /usr/local/bin',
        ],
      ],
    );
  });

  it('F-0605 AC-10: Show Log on that dialog reveals the log', async () => {
    const world = scene({program: undefined, answer: 'Show Log'});
    await appleAttachCommandOf(world.ports)();
    deepStrictEqual(world.events.at(-1), 'revealLog');
  });

  it('F-0605 AC-17: a listing that fails shows the error with the command that failed and one OK button, and no pick', async () => {
    const world = scene({listing: {kind: 'failed', detail: 'service down'}});
    await appleAttachCommandOf(world.ports)();
    deepStrictEqual(
      [world.events.slice(3), world.picks.length, world.lines().at(-1)],
      [
        [
          'error Error while attaching to Apple container. | Command failed: /usr/local/bin/container ls --format json | OK',
        ],
        0,
        'warn: the Apple containers could not be listed: service down',
      ],
    );
  });

  it('F-0605 AC-15: no containers shows the information dialog with Cancel and Show Log, and Show Log reveals the log', async () => {
    const empty: AppleListing = {kind: 'listed', containers: [], notes: []};
    const world = scene({listing: empty, answer: 'Show Log'});
    await appleAttachCommandOf(world.ports)();
    const cancelled = scene({listing: empty, answer: undefined});
    await appleAttachCommandOf(cancelled.ports)();
    deepStrictEqual(
      [world.events.slice(3), cancelled.events.slice(3), world.picks.length],
      [
        [
          'information No Apple containers found. | Cancel,Show Log',
          'revealLog',
        ],
        ['information No Apple containers found. | Cancel,Show Log'],
        0,
      ],
    );
  });

  it('F-0605 AC-13: the pick has the placeholder, one item per container in the CLI’s order, the name as label and the image in parentheses as description', async () => {
    const second: AppleContainer = {name: 'db', image: 'postgres:16'};
    const world = scene({
      listing: {kind: 'listed', containers: [WEB_CONTAINER, second], notes: []},
    });
    await appleAttachCommandOf(world.ports)();
    deepStrictEqual(world.picks, [
      {
        placeholder: 'Select Apple container',
        items: [
          {
            label: 'web',
            description: '(docker.io/library/nginx:1)',
            value: WEB_CONTAINER,
          },
          {label: 'db', description: '(postgres:16)', value: second},
        ],
      },
    ]);
  });

  it('F-0605 AC-13: a container with no image reference shows its name with no description, and the notes of the listing are logged', async () => {
    const bare: AppleContainer = {name: 'bare', image: ''};
    const world = scene({
      listing: {
        kind: 'listed',
        containers: [bare],
        notes: ['the container bare has no image reference in the listing'],
      },
    });
    await appleAttachCommandOf(world.ports)();
    deepStrictEqual(
      [world.picks[0]?.items, world.lines().slice(1)],
      [
        [{label: 'bare', description: '', value: bare}],
        ['info: the container bare has no image reference in the listing'],
      ],
    );
  });

  it('F-0605 AC-13: Escape on the pick ends the command with no other effect, and a pick is attached', async () => {
    const dismissed = scene({picked: undefined});
    await appleAttachCommandOf(dismissed.ports)();
    const chosen = scene({picked: WEB_CONTAINER});
    await appleAttachCommandOf(chosen.ports)();
    deepStrictEqual(
      [dismissed.attached, chosen.attached],
      [[], [WEB_CONTAINER]],
    );
  });
});
