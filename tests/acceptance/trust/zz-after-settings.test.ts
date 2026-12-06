import {deepStrictEqual} from 'node:assert';
import {readUserSettings} from '../windows/harness.ts';

describe('the user settings after a suite whose before() failed (card #4516)', () => {
  it('#4516 (before-fails-after): the suite before this one set remote.SSH.remotePlatform in its before(), which failed; the settings no longer hold it', () => {
    deepStrictEqual(
      'remote.SSH.remotePlatform' in
        (JSON.parse(readUserSettings() ?? '{}') as object),
      false,
    );
  });
});
