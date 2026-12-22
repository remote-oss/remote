import {deepStrictEqual} from 'node:assert';
import {ownExtensionsOf} from '../tests/acceptance/windows/own-extensions.ts';

describe('ownExtensionsOf (card #3448)', () => {
  it('#3448: the folders of our publisher are found among the others', () => {
    deepStrictEqual(
      ownExtensionsOf([
        'dracula-theme.theme-dracula-2.25.1-universal',
        'remote-oss.remote-explorer-0.1.1',
        'remote-oss.remote-ssh-0.1.0',
      ]),
      ['remote-oss.remote-explorer-0.1.1', 'remote-oss.remote-ssh-0.1.0'],
    );
  });

  it('#3448: a list of other publishers has none of ours', () => {
    deepStrictEqual(
      ownExtensionsOf(['redhat.vscode-yaml-2.1.2026112008-universal']),
      [],
    );
  });

  it('#3448: no folder gives none', () => {
    deepStrictEqual(ownExtensionsOf([]), []);
  });

  it('#3448: a publisher that only starts like ours is not ours', () => {
    deepStrictEqual(ownExtensionsOf(['remote-oss-extra.thing-1.0.0']), []);
  });
});
