import {deepStrictEqual} from 'node:assert';
import {indicatorGroups} from '../windows/activation-support.ts';
import {type GroupedQuickPickRow} from '../windows/renderer.ts';
import {guardAbsent} from './absent-support.ts';

/** The labels of the group that holds the row `first`: from it to the row before the next one that carries a group's label. */
function groupFrom(
  rows: readonly GroupedQuickPickRow[],
  first: string,
): string[] {
  const start = rows.findIndex(each => each.label === first);
  const rest = rows.slice(start + 1);
  const next = rest.findIndex(
    each => each.separator !== undefined && each.separator !== '',
  );
  return [
    first,
    ...rest.slice(0, next < 0 ? undefined : next).map(each => each.label),
  ];
}

describe('the remote indicator on a machine with no WSL (card #4290, F-6101)', function () {
  this.timeout(300_000);

  it('F-6101 AC-13, F-6202 AC-18 (wsl-absent-indicator): the menu’s WSL group holds "Connect to WSL" and no other row', async () => {
    guardAbsent();
    deepStrictEqual(
      groupFrom(
        await indicatorGroups('local', 'Connect to WSL'),
        'Connect to WSL',
      ),
      ['Connect to WSL'],
    );
  });
});
