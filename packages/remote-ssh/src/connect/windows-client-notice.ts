/**
 * @fileoverview The warning that the only ssh client found is the one Windows bundles: it names the risk to password
 * prompts, offers "Don't Show Again", and stores that answer as `true` in the user's setting that silences it.
 */

import type {Logger} from 'lib-log';
import {settings} from '../identifiers.generated.ts';
import type {NoticePort} from '../surfaces/notice.ts';
import {ownText} from '../surfaces/own-strings.ts';
import type {Translate} from '../surfaces/strings.ts';

/** What the warning is made from. */
export interface WindowsClientNoticeDependencies {
  notice: NoticePort;
  /** Sets the key in the user's settings. */
  writeUserSetting: (settingId: string, value: unknown) => Promise<void>;
  translate: Translate;
  logger: Logger;
}

/**
 * Shows the warning and, when "Don't Show Again" is taken, stores `true` in `remote.SSH.suppressWindowsSshWarning`;
 * closing the warning stores nothing. The connect does not wait for it: a failure of the notice or of the write is
 * logged, never thrown.
 */
export function warnWindowsBundledClient(
  dependencies: WindowsClientNoticeDependencies,
): void {
  const {notice, writeUserSetting, translate, logger} = dependencies;
  const message = ownText({id: 'S074', values: []}, translate);
  const button = ownText({id: 'S039', values: []}, translate);
  void (async () => {
    try {
      logger.info('the Windows ssh client warning is shown');
      const taken = await notice.showWarning(message, [button]);
      if (taken === button) {
        await writeUserSetting(settings.suppressWindowsSshWarning.id, true);
      }
    } catch (caught) {
      logger.warn(
        `the Windows ssh client warning did not work: ${(caught as Error).message}`,
      );
    }
  })();
}
