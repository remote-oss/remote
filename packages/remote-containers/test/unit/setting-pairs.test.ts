import {deepStrictEqual} from 'node:assert';
import {readSetting, type SettingInspection} from 'lib-identifiers';
import {settings} from '../../src/identifiers.generated.ts';
import {settingEntries} from '../../src/extensions/extension-list.ts';
import {cacheVolumeOf} from '../../src/lifecycle/cache-volume.ts';

/** The settings that have a legacy twin, as the extension's table declares them. */
const PAIRS = Object.values(settings).filter(entry => 'legacyId' in entry);

/** The pairs whose replacement wins when both keys hold a value, and the three whose twin does (F-0102 BR-4). */
const REPLACEMENT_PAIRS = PAIRS.filter(entry => entry.winner === 'current');
const TWIN_PAIRS = PAIRS.filter(entry => entry.winner === 'legacy');

/** What the editor reports for the keys of `entry`: `current` for its key, `legacy` for its twin. */
function read(
  entry: (typeof PAIRS)[number],
  current: SettingInspection,
  legacy: SettingInspection,
): unknown {
  return readSetting(
    {
      inspectSetting: settingId =>
        settingId === entry.id
          ? {defaultValue: 'the default', ...current}
          : legacy,
    },
    entry,
  );
}

describe('the settings with a legacy twin, read through the table (card #3827, F-0102 AC-7, AC-8, AC-25)', () => {
  it('F-0102 3.2: the table declares the twins of the eleven settings the extension contributes them for', () => {
    deepStrictEqual(PAIRS.map(entry => entry.legacyId).sort(), [
      'remote.containers.cacheVolume',
      'remote.containers.copyGitConfig',
      'remote.containers.defaultExtensions',
      'remote.containers.dockerComposePath',
      'remote.containers.dockerPath',
      'remote.containers.dotfiles.installCommand',
      'remote.containers.dotfiles.repository',
      'remote.containers.dotfiles.targetPath',
      'remote.containers.gitCredentialHelperConfigLocation',
      'remote.containers.repositoryConfigurationPaths',
      'remote.containers.workspaceMountConsistency',
    ]);
  });

  it('F-0102 BR-4, F-1007 3.2: the twins of the three dotfiles settings are the ones that win', () => {
    deepStrictEqual(TWIN_PAIRS.map(entry => entry.id).sort(), [
      'dotfiles.installCommand',
      'dotfiles.repository',
      'dotfiles.targetPath',
    ]);
  });

  for (const entry of TWIN_PAIRS) {
    describe(`${entry.id} and ${entry.legacyId}, whose twin wins`, () => {
      it('F-0102 AC-7: the twin takes effect when only it holds a value', () => {
        deepStrictEqual(
          read(entry, {}, {globalValue: 'legacy value'}),
          'legacy value',
        );
      });

      it('F-0102 BR-4: the twin wins when both hold a value, and an empty twin or a null one does not count', () => {
        deepStrictEqual(
          [
            read(
              entry,
              {globalValue: 'current value'},
              {globalValue: 'legacy value'},
            ),
            read(entry, {globalValue: 'current value'}, {globalValue: ''}),
            read(entry, {globalValue: 'current value'}, {globalValue: null}),
          ],
          ['legacy value', 'current value', 'current value'],
        );
      });
    });
  }

  for (const entry of REPLACEMENT_PAIRS) {
    describe(`${entry.id} and ${entry.legacyId}`, () => {
      it('F-0102 AC-7: the twin takes effect when only it holds a value', () => {
        deepStrictEqual(
          read(entry, {}, {globalValue: 'legacy value'}),
          'legacy value',
        );
      });

      it('F-0102 AC-8, BR-4: the replacement wins when both hold a value, also when it equals the default or is empty', () => {
        deepStrictEqual(
          [
            read(
              entry,
              {globalValue: 'current value'},
              {globalValue: 'legacy value'},
            ),
            read(
              entry,
              {globalValue: 'the default'},
              {globalValue: 'legacy value'},
            ),
            read(entry, {globalValue: ''}, {globalValue: 'legacy value'}),
          ],
          ['current value', 'the default', ''],
        );
      });

      it('F-0102 BR-4: with neither holding a value the default of the replacement is the value', () => {
        deepStrictEqual(read(entry, {}, {}), 'the default');
      });

      it('F-0102 AC-25, BR-12: a value of the workspace or a folder is ignored, for the replacement and for the twin', () => {
        deepStrictEqual(
          read(
            entry,
            {workspaceValue: 'workspace value'},
            {workspaceFolderValue: 'folder value'},
          ),
          'the default',
        );
      });
    });
  }
});

describe('the effective values the extension takes from the pairs (rows moved from the readers they replace)', () => {
  function inspectionOf(
    values: Record<string, unknown>,
  ): (settingId: string) => SettingInspection {
    return settingId =>
      settingId in values ? {globalValue: values[settingId]} : {};
  }

  it('F-0419 AC-10: the deprecated cache-volume key counts when the current one is unset, per BR-8', () => {
    deepStrictEqual(
      cacheVolumeOf(
        readSetting(
          {
            inspectSetting: inspectionOf({
              'remote.containers.cacheVolume': false,
            }),
          },
          settings.cacheVolume,
        ),
      ),
      false,
    );
  });

  it('F-0419 AC-31: the current cache-volume key wins over the deprecated one, true over false and false over true', () => {
    function effective(current: boolean, legacy: boolean): boolean {
      return cacheVolumeOf(
        readSetting(
          {
            inspectSetting: inspectionOf({
              'dev.containers.cacheVolume': current,
              'remote.containers.cacheVolume': legacy,
            }),
          },
          settings.cacheVolume,
        ),
      );
    }
    deepStrictEqual(
      [effective(true, false), effective(false, true)],
      [true, false],
    );
  });

  it('F-0505 AC-27: the deprecated default-extensions key counts when the current one is unset', () => {
    deepStrictEqual(
      settingEntries(
        readSetting(
          {
            inspectSetting: inspectionOf({
              'remote.containers.defaultExtensions': ['x.y'],
            }),
          },
          settings.defaultExtensions,
        ),
      ),
      ['x.y'],
    );
  });

  it("F-0505 AC-28: the current default-extensions key wins, even when it's []", () => {
    function effective(current: string[]): string[] {
      return settingEntries(
        readSetting(
          {
            inspectSetting: inspectionOf({
              'dev.containers.defaultExtensions': current,
              'remote.containers.defaultExtensions': ['x.y'],
            }),
          },
          settings.defaultExtensions,
        ),
      );
    }
    deepStrictEqual([effective([]), effective(['y.z'])], [[], ['y.z']]);
  });
});
