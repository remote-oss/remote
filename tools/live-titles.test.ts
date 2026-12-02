import {deepStrictEqual} from 'node:assert';
import {liveTitlesOf} from '../tests/acceptance/windows/display.ts';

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
});
