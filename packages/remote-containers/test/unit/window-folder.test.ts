import {deepStrictEqual} from 'node:assert';
import {devContainerPayloadOf} from '../../src/authority/payload.ts';
import {hostFolderOfAuthority} from '../../src/open/window-folder.ts';

/** The payload of a folder on the SSH host, as a window nested in that host opens it. */
const PAYLOAD = devContainerPayloadOf({
  kind: 'folder',
  hostPath: '/home/u/p',
  localDocker: false,
  configFile: {
    $mid: 1,
    path: '/home/u/p/.devcontainer/devcontainer.json',
    scheme: 'vscode-fileHost',
  },
});

describe('the host folder of a dev container window', () => {
  it('F-1302 AC-4: a window nested in an SSH host gives the folder of its own payload, as a local window does', () => {
    deepStrictEqual(
      [
        hostFolderOfAuthority(`dev-container+${PAYLOAD}`),
        hostFolderOfAuthority(`dev-container+${PAYLOAD}@ssh-remote+devbox`),
      ],
      ['/home/u/p', '/home/u/p'],
    );
  });

  it('F-1302 AC-4: another window gives no folder', () => {
    deepStrictEqual(
      [
        hostFolderOfAuthority('ssh-remote+devbox'),
        hostFolderOfAuthority(undefined),
      ],
      [undefined, undefined],
    );
  });
});
