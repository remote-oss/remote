import {deepStrictEqual} from 'node:assert';
import {readSetting, type SettingInspection} from 'lib-identifiers';
import {settings} from '../../src/identifiers.generated.ts';

const CURRENT_KEY = 'dev.containers.defaultExtensions';
const LEGACY_KEY = 'remote.containers.defaultExtensions';

/** What the editor reports for a key whose ids sit only in the folder's and the workspace's settings. */
const FOLDER_ONLY: SettingInspection = {
  defaultValue: [],
  workspaceFolderValue: ['a.folder'],
  workspaceValue: ['a.workspace'],
};

/** The default extensions read when the editor reports `inspections` for the keys, and `{}` for any other. */
function defaultExtensionsOf(
  inspections: Record<string, SettingInspection>,
): unknown {
  const host = {inspectSetting: (key: string) => inspections[key] ?? {}};
  return readSetting(host, settings.defaultExtensions);
}

describe('the default extensions read from the user settings only (card #5333, F-0505 AC-39)', () => {
  it('F-0505 AC-39: an id that only the folder and workspace settings hold, for either key, is not read; the user value is', () => {
    deepStrictEqual(
      [
        defaultExtensionsOf({
          [CURRENT_KEY]: FOLDER_ONLY,
          [LEGACY_KEY]: FOLDER_ONLY,
        }),
        defaultExtensionsOf({
          [CURRENT_KEY]: {...FOLDER_ONLY, globalValue: ['a.user']},
          [LEGACY_KEY]: FOLDER_ONLY,
        }),
        defaultExtensionsOf({
          [CURRENT_KEY]: FOLDER_ONLY,
          [LEGACY_KEY]: {...FOLDER_ONLY, globalValue: ['a.legacy']},
        }),
      ],
      [[], ['a.user'], ['a.legacy']],
    );
  });
});
