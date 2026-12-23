import {deepStrictEqual} from 'node:assert';
import {
  modeOfSettings,
  RDCTL_LIST_SETTINGS,
  RDCTL_START,
  rancherModeOf,
  rancherSettingsFileOf,
  rdctlPlacesOf,
  type RancherSources,
} from '../../src/engine/rancher.ts';

const NEVER_ABORTED = new AbortController().signal;

/** Sources that answer `live` for `rdctl list-settings` and `file` for the settings file, and say which they were asked. */
function sourcesOf(live: string | undefined, file: string | undefined) {
  const asked: string[] = [];
  const sources: RancherSources = {
    listSettings: () => {
      asked.push('rdctl');
      return Promise.resolve(live);
    },
    settingsFile: () => {
      asked.push('file');
      return Promise.resolve(file);
    },
  };
  return {sources, asked};
}

const MOBY = '{"containerEngine":{"name":"moby"}}';
const CONTAINERD = '{"containerEngine":{"name":"containerd"}}';

describe('what C2 knows of Rancher Desktop (card #5624, F-0202 6.4)', () => {
  it('F-0202 AC-65: the only arguments of rdctl that exist are list-settings and a start that names no setting', () => {
    deepStrictEqual(
      [[...RDCTL_LIST_SETTINGS], [...RDCTL_START]],
      [['list-settings'], ['start']],
    );
  });

  it('F-0202 AC-65: rdctl is where the installer puts it on each platform, and on Windows in the machine-wide folder and in the user’s local one', () => {
    deepStrictEqual(
      [
        rdctlPlacesOf('darwin', {}),
        rdctlPlacesOf('linux', {}),
        rdctlPlacesOf('win32', {
          ProgramFiles: 'C:\\Program Files',
          LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local',
        }),
        rdctlPlacesOf('win32', {LOCALAPPDATA: ''}),
      ],
      [
        [
          '/Applications/Rancher Desktop.app/Contents/Resources/resources/darwin/bin/rdctl',
        ],
        ['/opt/rancher-desktop/resources/resources/linux/bin/rdctl'],
        [
          'C:\\Program Files\\Rancher Desktop\\resources\\resources\\win32\\bin\\rdctl.exe',
          'C:\\Users\\u\\AppData\\Local\\Programs\\Rancher Desktop\\resources\\resources\\win32\\bin\\rdctl.exe',
        ],
        [],
      ],
    );
  });

  it('F-0202 AC-67: the settings file is in Rancher Desktop’s configuration folder of each platform', () => {
    deepStrictEqual(
      [
        rancherSettingsFileOf('linux', {}, '/home/u'),
        rancherSettingsFileOf('darwin', {}, '/Users/u'),
        rancherSettingsFileOf(
          'win32',
          {LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local'},
          'C:\\Users\\u',
        ),
        rancherSettingsFileOf('win32', {}, 'C:\\Users\\u'),
      ],
      [
        '/home/u/.config/rancher-desktop/settings.json',
        '/Users/u/Library/Preferences/rancher-desktop/settings.json',
        'C:\\Users\\u\\AppData\\Local\\rancher-desktop\\settings.json',
        undefined,
      ],
    );
  });

  it('F-0202 AC-65, AC-67: moby is dockerd and containerd is containerd, and any other value, no name, text that is not JSON and JSON that is not an object are no mode', () => {
    deepStrictEqual(
      [
        MOBY,
        CONTAINERD,
        '{"containerEngine":{"name":"docker"}}',
        '{"containerEngine":{}}',
        '{"containerEngine":"moby"}',
        '{"version":19}',
        'null',
        '5',
        '{not json',
        '',
      ].map(modeOfSettings),
      [
        'moby',
        'containerd',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      ],
    );
  });

  it('F-0202 AC-65: the running application’s answer is the mode, and the settings file is not read', async () => {
    const {sources, asked} = sourcesOf(MOBY, CONTAINERD);
    deepStrictEqual(
      [await rancherModeOf(sources, NEVER_ABORTED), asked],
      ['moby', ['rdctl']],
    );
  });

  it('F-0202 AC-65, AC-67: a stopped application, or an answer that names no mode, leaves the mode to the settings file', async () => {
    const seen: unknown[] = [];
    for (const live of [undefined, 'not json', '{"version":19}']) {
      seen.push(
        await rancherModeOf(sourcesOf(live, CONTAINERD).sources, NEVER_ABORTED),
      );
    }
    deepStrictEqual(seen, ['containerd', 'containerd', 'containerd']);
  });

  it('F-0202 AC-66: with no application answer and no file, an unreadable file or another value, the mode is not known', async () => {
    const seen: unknown[] = [];
    for (const file of [
      undefined,
      '{not json',
      '{"containerEngine":{"name":"podman"}}',
    ]) {
      seen.push(
        await rancherModeOf(sourcesOf(undefined, file).sources, NEVER_ABORTED),
      );
    }
    deepStrictEqual(seen, [undefined, undefined, undefined]);
  });
});
