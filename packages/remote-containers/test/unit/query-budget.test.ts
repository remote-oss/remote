import {deepStrictEqual} from 'node:assert';
import {type QueryBudget, queryBudget} from '../../src/engine/query-budget.ts';
import type {BoxCounter} from '../../src/engine/pausable-timer.ts';
import {boxesOf} from './boxes.fixture.ts';

/** A clock and timers that a row moves by hand. */
function surroundings(): {
  now: number;
  timers: Array<{milliseconds: number; callback: () => void; stopped: boolean}>;
  setTimer: (milliseconds: number, callback: () => void) => () => void;
} {
  const scene = {
    now: 0,
    timers: [] as Array<{
      milliseconds: number;
      callback: () => void;
      stopped: boolean;
    }>,
    setTimer: (milliseconds: number, callback: () => void) => {
      const timer = {milliseconds, callback, stopped: false};
      scene.timers.push(timer);
      return () => {
        timer.stopped = true;
      };
    },
  };
  return scene;
}

/** A budget of 60 000 ms over the timers and the clock of `scene`, that waits out `boxes`. */
function budgetOver(
  scene: ReturnType<typeof surroundings>,
  boxes: BoxCounter | undefined,
): QueryBudget {
  return queryBudget(60_000, scene.setTimer, () => scene.now, boxes);
}

describe('the budget of the queries of one attempt (card #3784)', () => {
  it('card #3784: a query takes what it used from the budget, and the next has the rest', () => {
    const scene = surroundings();
    const budget = budgetOver(scene, undefined);
    const first = budget.timerFor(() => undefined);
    scene.now = 25_000;
    first();
    budget.timerFor(() => undefined);
    deepStrictEqual(
      [scene.timers.map(timer => timer.milliseconds), budget.spent()],
      [[60_000, 35_000], false],
    );
  });

  it('card #3784: the timer that runs out spends the budget and calls what it was armed with, once', () => {
    const scene = surroundings();
    const budget = budgetOver(scene, undefined);
    const calls: string[] = [];
    budget.timerFor(() => calls.push('ended'));
    scene.now = 60_000;
    scene.timers[0]?.callback();
    deepStrictEqual([calls, budget.spent()], [['ended'], true]);
  });

  it('card #3784: a box open stops the clock and the timer starts again with what was left when the last closes', () => {
    const scene = surroundings();
    const boxes = boxesOf();
    const budget = budgetOver(scene, boxes.counter);
    budget.timerFor(() => undefined);
    scene.now = 10_000;
    boxes.change(2);
    scene.now = 40_000;
    boxes.change(1);
    boxes.change(0);
    deepStrictEqual(
      [
        scene.timers.map(timer => [timer.milliseconds, timer.stopped]),
        budget.spent(),
      ],
      [
        [
          [60_000, true],
          [50_000, false],
        ],
        false,
      ],
    );
  });

  it('card #3784: a query armed while a box is open starts its timer when the box closes', () => {
    const scene = surroundings();
    const boxes = boxesOf(1);
    const budget = budgetOver(scene, boxes.counter);
    budget.timerFor(() => undefined);
    const before = scene.timers.length;
    boxes.change(0);
    deepStrictEqual(
      [before, scene.timers.map(timer => timer.milliseconds)],
      [0, [60_000]],
    );
  });

  it('card #3784: a box that closes after the budget ran out starts no timer', () => {
    const scene = surroundings();
    const boxes = boxesOf();
    const budget = budgetOver(scene, boxes.counter);
    budget.timerFor(() => undefined);
    scene.now = 60_000;
    scene.timers[0]?.callback();
    boxes.change(1);
    boxes.change(0);
    deepStrictEqual(
      scene.timers.map(timer => timer.milliseconds),
      [60_000],
    );
  });
});
