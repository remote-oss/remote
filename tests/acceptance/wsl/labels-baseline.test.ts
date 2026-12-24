/**
 * @fileoverview The local window before any connect to WSL (F-6205 AC-1, card #2388): it runs first in its launch, since
 * a connect of an earlier file leaves its formatters in the profile's cache.
 */

import {deepStrictEqual} from 'node:assert';
import {cachedLabelAuthorities} from '../windows/global-state.ts';
import {rememberPage, statusItem} from '../windows/renderer.ts';

describe('the local window before any connect to WSL (card #2388, F-6205)', function () {
  this.timeout(120_000);

  before(() => rememberPage('local'));

  it('F-6205 AC-1 (w31-local-baseline): a local window that has never connected to WSL shows only the remote icon in its indicator, and the profile’s cached formatters hold none of WSL’s', async () => {
    const indicator = await statusItem('local', 'status.host');
    deepStrictEqual(
      [
        indicator.text,
        cachedLabelAuthorities().filter(authority =>
          authority.startsWith('wsl+'),
        ),
      ],
      ['', []],
    );
  });
});
