import {deepStrictEqual} from 'node:assert';
import {indicatorGroups} from '../windows/activation-support.ts';
import {type GroupedQuickPickRow} from '../windows/renderer.ts';
import {guardAbsent} from './absent-support.ts';

/** The labels of the group that starts at the row `first`: up to the next row that opens a group. */
function groupFrom(
  rows: readonly GroupedQuickPickRow[],
  first: string,
): string[] {
  const start = rows.findIndex(each => each.label === first);
  const rest = rows.slice(start + 1);
  const next = rest.findIndex(each => each.separator !== undefined);
  return [
    first,
    ...rest.slice(0, next < 0 ? undefined : next).map(each => each.label),
  ];
}

describe('the remote indicator on a machine with no WSL (card #4290, F-6202)', function () {
  this.timeout(300_000);

  it('F-6202 AC-13, AC-18: the menu’s WSL group holds "Connect to WSL" and no row for a distro', async () => {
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
