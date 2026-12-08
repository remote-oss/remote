import {deepStrictEqual} from 'node:assert';
import {
  icaclsArguments,
  writeAccessOf,
} from '../tests/acceptance/windows/write-access.ts';

describe('a folder that cannot be written (card #3414)', () => {
  it('#3414: on Windows the denial is an entry for every user in the folder’s access list, taken away by its own removal', () => {
    deepStrictEqual(
      [
        icaclsArguments('C:\\run\\a30', true),
        icaclsArguments('C:\\run\\a30', false),
      ],
      [
        ['C:\\run\\a30', '/deny', '*S-1-1-0:(OI)(CI)(WD,AD)'],
        ['C:\\run\\a30', '/remove:d', '*S-1-1-0'],
      ],
    );
  });

  it('#3414: elsewhere the denial is the folder’s mode, 0555, and giving access back makes it 0755', () => {
    const changes: Array<[string, number]> = [];
    const access = writeAccessOf('/run/a30', 'linux', (folder, mode) => {
      changes.push([folder, mode]);
    });
    access.deny();
    access.allow();
    deepStrictEqual(changes, [
      ['/run/a30', 0o555],
      ['/run/a30', 0o755],
    ]);
  });
});
