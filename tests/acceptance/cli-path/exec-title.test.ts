/**
 * @fileoverview When an SSH window on the CLI path, on a fresh host and an alias no window resolved before, shows its
 * host in the title: once its port to the host's program is open, before the server's download, ahead of the indicator.
 */

import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  connectedWithin,
  readUserSettings,
  restoreUserSettings,
  userSettings,
} from '../windows/harness.ts';
import {hostBlock, writeConfig} from '../windows/config-keywords-support.ts';
import {INSTALL_MILLISECONDS} from '../windows/maintenance.ts';
import {titleSamples} from '../windows/title-samples.ts';
import {DOWNLOAD_NOTIFICATION, freshExecHost} from './exec-layout.ts';

describe('the label of an SSH window on the CLI path (card #3821, F-2502)', function () {
  this.timeout(600_000);

  it('F-2502 AC-36 (c3821-exec-title): on the CLI path on a fresh host, a never-resolved alias opens with no suffix, gains the host in its title once the window’s port is open and before the server’s download notification, and only then does the indicator read the host', async () => {
    await freshExecHost();
    const alias = 'c3821-exec-host';
    const before = readUserSettings();
    await userSettings({
      'remote.SSH.configFile': writeConfig(alias, [hostBlock(alias, [])]),
      'remote.SSH.remotePlatform': {[alias]: 'linux'},
    });
    const name = 'c3821-exec-title';
    try {
      const {samples, transitions} = await titleSamples(alias, name);
      await connectedWithin(name, INSTALL_MILLISECONDS);
      const titled = samples.findIndex(sample =>
        sample.title.includes(`SSH: ${alias}`),
      );
      const indicated = samples.findIndex(
        sample => sample.indicator === `SSH: ${alias}`,
      );
      const downloading = samples.findIndex(sample =>
        sample.shown.some(text => text.startsWith(DOWNLOAD_NOTIFICATION)),
      );
      deepStrictEqual(
        {
          opening: [
            samples[0]?.title.includes('[SSH') ?? true,
            samples[0]?.indicator,
          ],
          downloadSeen: downloading >= 0,
          titledBeforeDownload: titled >= 0 && titled <= downloading,
          indicatorWhenTitled: samples[titled]?.indicator,
          indicatorAfterTitle: indicated > titled,
        },
        {
          opening: [false, 'Opening Remote...'],
          downloadSeen: true,
          titledBeforeDownload: true,
          indicatorWhenTitled: 'Opening Remote...',
          indicatorAfterTitle: true,
        },
        transitions(),
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
      restoreUserSettings(before);
    }
  });
});
