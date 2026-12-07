import {deepStrictEqual} from 'node:assert';
import {BASE_PLACEHOLDERS, OVERRIDE_POLICIES} from '../../src/index.ts';

describe('override policies', () => {
  it('remote-wsl reads its template from the default profile, takes no base URL, and refuses empty values', () => {
    deepStrictEqual(OVERRIDE_POLICIES['remote-wsl'], {
      settingKey: 'remote.WSL.serverDownloadUrlTemplate',
      layers: ['defaultProfileUser'],
      acceptsBaseUrl: false,
      placeholders: BASE_PLACEHOLDERS,
      refusesEmptyValues: true,
    });
  });

  it('remote-ssh and remote-containers leave an empty value as today', () => {
    deepStrictEqual(
      [
        OVERRIDE_POLICIES['remote-ssh']?.refusesEmptyValues,
        OVERRIDE_POLICIES['remote-containers']?.refusesEmptyValues,
      ],
      [false, false],
    );
  });
});
