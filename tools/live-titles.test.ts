import {deepStrictEqual} from 'node:assert';
import {
  liveTitlesOf,
  liveTitlesOfAgents,
  type LiveAgentPorts,
} from '../tests/acceptance/windows/display.ts';

const LISTED = [
  {id: 'p1', title: '[]'},
  {id: 'p2', title: 'Welcome - VSCodium - Insiders'},
  {id: 'p3', title: '[c1]'},
];

describe('the titles of the live agents’ pages, for the display leftover close (card #3722)', () => {
  it('#3722: each open agent’s page, as the editor lists it now, gives its title, in the agents’ order, and none is none', () => {
    deepStrictEqual(
      [
        liveTitlesOf(
          ['local', 'c1'],
          new Map([
            ['local', 'p2'],
            ['c1', 'p3'],
          ]),
          LISTED,
        ),
        liveTitlesOf([], new Map(), LISTED),
      ],
      [['Welcome - VSCodium - Insiders', '[c1]'], []],
    );
  });

  it('#3722: an open agent whose remembered page the editor does not list makes the titles unknown, whichever other agents are told', () => {
    deepStrictEqual(
      liveTitlesOf(
        ['local', 'c1'],
        new Map([
          ['local', 'p1'],
          ['c1', 'gone'],
        ]),
        LISTED,
      ),
      undefined,
    );
  });

  it('#3722: an open agent with no remembered page makes the titles unknown', () => {
    deepStrictEqual(
      liveTitlesOf(['local', 'c1'], new Map([['local', 'p1']]), LISTED),
      undefined,
    );
  });

  /** The ports of a launch with the open agents `names`, of which `remembered` have a page; each look is noted. */
  function portsOf(
    names: string[],
    remembered: Map<string, string>,
  ): {ports: LiveAgentPorts; looks: string[]} {
    const looks: string[] = [];
    return {
      looks,
      ports: {
        names: () => names,
        remembered,
        findPage: name => {
          looks.push(name);
          return Promise.resolve();
        },
        lookMilliseconds: 50,
        listed: () => Promise.resolve(LISTED),
      },
    };
  }

  it('#3722: an open agent whose page cannot be told is looked for once in the launch, not at every pass, and the titles stay unknown', async () => {
    const {ports, looks} = portsOf(['local', 'c1'], new Map([['local', 'p1']]));
    const lookedFor = new Set<string>();
    const passes = [
      await liveTitlesOfAgents(ports, lookedFor),
      await liveTitlesOfAgents(ports, lookedFor),
      await liveTitlesOfAgents(ports, lookedFor),
    ];
    deepStrictEqual(
      [passes, looks],
      [[undefined, undefined, undefined], ['c1']],
    );
  });

  it('#3722: an agent whose page is remembered is not looked for, and one whose page is found by the look gives its title from that pass on', async () => {
    const remembered = new Map([['local', 'p1']]);
    const {ports, looks} = portsOf(['local', 'c1'], remembered);
    const lookedFor = new Set<string>();
    const first = await liveTitlesOfAgents(ports, lookedFor);
    remembered.set('c1', 'p3');
    const second = await liveTitlesOfAgents(ports, lookedFor);
    deepStrictEqual(
      [first, second, looks],
      [undefined, ['[]', '[c1]'], ['c1']],
    );
  });

  it('#3722: a look for an agent that does not answer holds the pass for the look’s bound only, whatever the look does after it', async () => {
    const {ports} = portsOf(['local', 'c1'], new Map([['local', 'p1']]));
    const started = Date.now();
    const titles = await liveTitlesOfAgents(
      {...ports, findPage: () => new Promise<void>(() => undefined)},
      new Set<string>(),
    );
    const heldMilliseconds = Date.now() - started;
    deepStrictEqual(
      [titles, heldMilliseconds >= 40, heldMilliseconds < 1000],
      [undefined, true, true],
    );
  });
});
