import {deepStrictEqual} from 'node:assert';
import {
  chosenUntilClosed,
  resolveBegan,
} from '../tests/acceptance/windows/pick-retry.ts';

const QUICK = {attempts: 3, settleMilliseconds: 30, pollMilliseconds: 5};

/** A pick that lists its row until the choice number in `closesAt` is made; with none it never closes. */
function pick(closesAt: number | undefined): {
  choose: () => Promise<void>;
  listsRow: () => Promise<boolean>;
  choices: () => number;
} {
  let choices = 0;
  return {
    choose: () => {
      choices += 1;
      return Promise.resolve();
    },
    listsRow: () =>
      Promise.resolve(closesAt === undefined || choices < closesAt),
    choices: () => choices,
  };
}

describe('the choice of a row of a quick pick that is made again while the row is listed (card #4802)', () => {
  it('card #4802: a pick that closes after the choice is chosen once', async () => {
    const shown = pick(1);
    deepStrictEqual(
      [
        await chosenUntilClosed(shown.choose, shown.listsRow, QUICK),
        shown.choices(),
      ],
      [1, 1],
    );
  });

  it('card #4802: a pick that still lists the row after a choice, a lost Enter, gets the choice again', async () => {
    const shown = pick(2);
    deepStrictEqual(
      [
        await chosenUntilClosed(shown.choose, shown.listsRow, QUICK),
        shown.choices(),
      ],
      [2, 2],
    );
  });

  it('card #4802: a pick that lists the row after every choice fails, naming the choices and how long each had', async () => {
    const shown = pick(undefined);
    const failure = await chosenUntilClosed(
      shown.choose,
      shown.listsRow,
      QUICK,
    ).then(
      () => 'given',
      (caught: unknown) =>
        caught instanceof Error ? caught.message : 'thrown',
    );
    deepStrictEqual(
      [failure, shown.choices()],
      ['the quick pick still lists the row after 3 choices of 30 ms each', 3],
    );
  });

  it('card #4802: a choice made again that finds the pick gone leaves the first choice as the one that took effect', async () => {
    let choices = 0;
    let open = true;
    const result = await chosenUntilClosed(
      () => {
        choices += 1;
        if (choices === 2) {
          open = false;
          return Promise.reject(new Error('no quick pick'));
        }
        return Promise.resolve();
      },
      () => Promise.resolve(open),
      QUICK,
    );
    deepStrictEqual([result, choices], [1, 2]);
  });

  it('card #4802: a first choice that fails is thrown as it is', async () => {
    const failure = await chosenUntilClosed(
      () => Promise.reject(new Error('no row')),
      () => Promise.resolve(true),
      QUICK,
    ).then(
      () => 'given',
      (caught: unknown) =>
        caught instanceof Error ? caught.message : 'thrown',
    );
    deepStrictEqual(failure, 'no row');
  });

  it('card #4802: a choice made again that fails while the pick still lists the row is thrown, not taken for the first choice', async () => {
    let choices = 0;
    const failure = await chosenUntilClosed(
      () => {
        choices += 1;
        return choices === 2
          ? Promise.reject(new Error('the quick pick is not ready'))
          : Promise.resolve();
      },
      () => Promise.resolve(true),
      QUICK,
    ).then(
      () => 'given',
      (caught: unknown) =>
        caught instanceof Error ? caught.message : 'thrown',
    );
    deepStrictEqual([failure, choices], ['the quick pick is not ready', 2]);
  });

  it('card #4884: a log that holds the start of a resolve says the choice took effect, and one without it does not', () => {
    deepStrictEqual(
      [
        resolveBegan([]),
        resolveBegan(['the containers could not be listed: exit status 1']),
        resolveBegan([
          'Dev Containers 0.1.0 in VSCodium - Insiders 1',
          'Resolving Remote',
        ]),
        resolveBegan(['Resolving Remote: 8775 ms']),
      ],
      [false, false, true, false],
    );
  });
});
