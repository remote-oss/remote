import {deepStrictEqual} from 'node:assert';
import {
  holdingText,
  stoppedBeforeAnswer,
  unfinishedCommands,
  windowFolderOf,
} from '../tests/acceptance/windows/agent-standing.ts';

const COMMANDS = [
  {id: 'a', command: 'remote-containers.openFolder'},
  {id: 'b', command: 'acceptance.agent.openWindow'},
];

describe('the commands a window’s agent has not finished (card #2829)', () => {
  it('#2829: a command taken and never reported done or failed is named with how long ago it was taken', () => {
    deepStrictEqual(
      unfinishedCommands(
        [
          {event: 'activated', time: 0},
          {event: 'accepted', id: 'a', time: 10_000},
          {event: 'accepted', id: 'b', time: 20_000},
          {event: 'done', id: 'b', time: 21_000},
        ],
        COMMANDS,
        70_000,
      ),
      ['remote-containers.openFolder accepted 60 s ago'],
    );
  });

  it('#2829: a command that failed or is done is not held, and a command the row did not send is named as a command', () => {
    deepStrictEqual(
      [
        unfinishedCommands(
          [
            {event: 'accepted', id: 'a', time: 1000},
            {event: 'failed', id: 'a', time: 2000},
          ],
          COMMANDS,
          5000,
        ),
        unfinishedCommands(
          [{event: 'accepted', id: 'other', time: 1000}],
          COMMANDS,
          3000,
        ),
        unfinishedCommands([], COMMANDS, 3000),
      ],
      [[], ['a command accepted 2 s ago'], []],
    );
  });

  it('#2829: what holds the agent and its last events are each read in their own section, and a read that throws is told in its place', () => {
    deepStrictEqual(
      [
        holdingText(
          () => ['remote-containers.openFolder accepted 60 s ago'],
          () => [{event: 'accepted'}],
        ),
        holdingText(
          () => {
            throw new Error('commands file is being written');
          },
          () => [],
        ),
      ],
      [
        'the commands its agent took and has not finished:\n["remote-containers.openFolder accepted 60 s ago"]; its last events:\n[{"event":"accepted"}]',
        'the commands its agent took and has not finished:\n(unreadable: Error: commands file is being written); its last events:\n[]',
      ],
    );
  });
});

describe('the folder of a window in the editor’s logs (card #2753)', () => {
  it('#2753: the window folder of an agent’s log folder, with either path separator, and none where the path has no window folder', () => {
    deepStrictEqual(
      [
        windowFolderOf('/run/logs/20261119T070000/window3/exthost/agent'),
        windowFolderOf('C:\\run\\logs\\20261119T070000\\window12'),
        windowFolderOf('/run/logs/20261119T070000/exthost/agent'),
      ],
      [
        '/run/logs/20261119T070000/window3',
        'C:\\run\\logs\\20261119T070000\\window12',
        undefined,
      ],
    );
  });
});

/** The five events run 2's failure named, verbatim: the dying start's accepted-then-canceled ask, its lost ask, and the new start. */
const RUN_TWO_EVENTS = [
  {event: 'accepted', id: '1796097875073-qwaoscdb4y', time: 1796097875791},
  {event: 'deactivated', time: 1796097875794},
  {
    event: 'failed',
    id: '1796097875073-qwaoscdb4y',
    message: 'Canceled',
    time: 1796097875794,
  },
  {event: 'accepted', id: '1796097875737-ng5xhd4m8tj', time: 1796097875794},
  {
    event: 'activated',
    logFolder: '…/window5/exthost/remote-oss.acceptance-window-agent',
    time: 1796097876468,
  },
];

/** The same five events, run 1's: the dying start's cancelled ask, its lost ask, and the new start, at run 1's times. */
const RUN_ONE_EVENTS = [
  {event: 'accepted', id: 'a', time: 1796097359838},
  {event: 'deactivated', time: 1796097359842},
  {event: 'failed', id: 'a', message: 'Canceled', time: 1796097359842},
  {event: 'accepted', id: 'b', time: 1796097359842},
  {event: 'activated', time: 1796097360440},
];

/** The five events triple run 2's t2 failure named, verbatim: the lost ask's acceptance stamped one millisecond after the stop. */
const TRIPLE_RUN_TWO_EVENTS = [
  {event: 'accepted', id: '1796103565166-hfx3t1hxzx', time: 1796103566609},
  {event: 'deactivated', time: 1796103566611},
  {
    event: 'failed',
    id: '1796103565166-hfx3t1hxzx',
    message: 'Canceled',
    time: 1796103566612,
  },
  {event: 'accepted', id: '1796103565786-9yrjx21yuc', time: 1796103566612},
  {event: 'activated', time: 1796103567172},
];

/** The five events triple run 3's t2 failure named, verbatim: the same one-millisecond skew at its own times. */
const TRIPLE_RUN_THREE_EVENTS = [
  {event: 'accepted', id: '1796103967491-1mnk4l1wtu', time: 1796103968185},
  {event: 'deactivated', time: 1796103968188},
  {
    event: 'failed',
    id: '1796103967491-1mnk4l1wtu',
    message: 'Canceled',
    time: 1796103968189,
  },
  {event: 'accepted', id: '1796103968143-l8dobr817v', time: 1796103968189},
  {event: 'activated', time: 1796103968763},
];

describe('#3469: a command whose agent stopped before it answered', () => {
  it('#3469: run 2’s lost ask, accepted by the dying start and never answered, reads as stopped before it answered', () => {
    deepStrictEqual(
      stoppedBeforeAnswer(RUN_TWO_EVENTS, '1796097875737-ng5xhd4m8tj'),
      true,
    );
  });

  it('#3469: run 2’s cancelled ask, failed as Canceled at the stop, reads as stopped before it answered', () => {
    deepStrictEqual(
      stoppedBeforeAnswer(RUN_TWO_EVENTS, '1796097875073-qwaoscdb4y'),
      true,
    );
  });

  it('#3469: run 1’s lost ask, the same five events at its own times, reads as stopped before it answered', () => {
    deepStrictEqual(stoppedBeforeAnswer(RUN_ONE_EVENTS, 'b'), true);
  });

  it('#3469: a command accepted by the new start, after the stop, is not stopped before it answered', () => {
    deepStrictEqual(
      stoppedBeforeAnswer(
        [
          {event: 'deactivated', time: 100},
          {event: 'activated', time: 700},
          {event: 'accepted', id: 'x', time: 800},
        ],
        'x',
      ),
      false,
    );
  });

  it('#3469: a command still running, with no stop, is not stopped before it answered', () => {
    deepStrictEqual(
      stoppedBeforeAnswer(
        [
          {event: 'activated', time: 0},
          {event: 'accepted', id: 'x', time: 10},
        ],
        'x',
      ),
      false,
    );
  });

  it('#3469: a command answered before the stop is not stopped before it answered', () => {
    deepStrictEqual(
      stoppedBeforeAnswer(
        [
          {event: 'accepted', id: 'x', time: 10},
          {event: 'done', id: 'x', time: 20},
          {event: 'deactivated', time: 30},
        ],
        'x',
      ),
      false,
    );
  });

  it('#3469: a command that failed for another reason at the stop is not stopped before it answered', () => {
    deepStrictEqual(
      stoppedBeforeAnswer(
        [
          {event: 'accepted', id: 'x', time: 10},
          {event: 'deactivated', time: 10},
          {event: 'failed', id: 'x', message: 'boom', time: 10},
        ],
        'x',
      ),
      false,
    );
  });

  it('#3469: a command never accepted is not stopped before it answered', () => {
    deepStrictEqual(
      stoppedBeforeAnswer([{event: 'deactivated', time: 10}], 'x'),
      false,
    );
  });

  it('#3469: triple run 2’s lost ask, accepted one millisecond after the stop, reads as stopped before it answered', () => {
    deepStrictEqual(
      stoppedBeforeAnswer(TRIPLE_RUN_TWO_EVENTS, '1796103565786-9yrjx21yuc'),
      true,
    );
  });

  it('#3469: triple run 3’s lost ask, accepted one millisecond after the stop, reads as stopped before it answered', () => {
    deepStrictEqual(
      stoppedBeforeAnswer(TRIPLE_RUN_THREE_EVENTS, '1796103968143-l8dobr817v'),
      true,
    );
  });

  it('#3469: an older start’s deactivation, before the start that took the command, is not stopped before it answered', () => {
    deepStrictEqual(
      stoppedBeforeAnswer(
        [
          {event: 'activated', time: 0},
          {event: 'deactivated', time: 50},
          {event: 'activated', time: 100},
          {event: 'accepted', id: 'x', time: 150},
        ],
        'x',
      ),
      false,
    );
  });

  it('#3469: the start that took the command deactivating after the acceptance reads as stopped before it answered', () => {
    deepStrictEqual(
      stoppedBeforeAnswer(
        [
          {event: 'activated', time: 100},
          {event: 'accepted', id: 'x', time: 150},
          {event: 'deactivated', time: 200},
        ],
        'x',
      ),
      true,
    );
  });

  it('#3469: a command never accepted is not stopped by another command\u2019s accepted-and-unanswered ask, with the host stopped', () => {
    deepStrictEqual(
      stoppedBeforeAnswer(
        [
          {event: 'activated', time: 0},
          {event: 'accepted', id: 'other', time: 100},
          {event: 'deactivated', time: 200},
        ],
        'x',
      ),
      false,
    );
  });

  it('#3469: a start activated at the same instant as the acceptance takes the command, so an earlier start\u2019s stop does not stop it', () => {
    deepStrictEqual(
      stoppedBeforeAnswer(
        [
          {event: 'activated', time: 100},
          {event: 'deactivated', time: 150},
          {event: 'activated', time: 200},
          {event: 'accepted', id: 'x', time: 200},
        ],
        'x',
      ),
      false,
    );
  });

  it('#3469: the start that took the command deactivating in the same instant it began reads as stopped before it answered', () => {
    deepStrictEqual(
      stoppedBeforeAnswer(
        [
          {event: 'activated', time: 100},
          {event: 'accepted', id: 'x', time: 150},
          {event: 'deactivated', time: 100},
        ],
        'x',
      ),
      true,
    );
  });

  it('#3469: an old host\u2019s deactivation stamped after the new start\u2019s activation reads the new start\u2019s accepted-and-unanswered command as stopped', () => {
    deepStrictEqual(
      stoppedBeforeAnswer(
        [
          {event: 'activated', time: 100},
          {event: 'activated', time: 200},
          {event: 'accepted', id: 'x', time: 250},
          {event: 'deactivated', time: 260},
        ],
        'x',
      ),
      true,
    );
  });
});
