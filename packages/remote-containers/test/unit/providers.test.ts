import {deepStrictEqual} from 'node:assert';
import {
  type EngineProvider,
  providerInUse,
  type ProviderFacts,
} from '../../src/engine/providers.ts';

const NONE: ProviderFacts = {
  dockerPath: undefined,
  context: undefined,
  endpoint: undefined,
  dockerHost: undefined,
  platform: 'linux',
  desktopInstalled: false,
};

/** The provider for the facts of `NONE` with `changes`. */
function providerOf(changes: Partial<ProviderFacts>): EngineProvider {
  return providerInUse({...NONE, ...changes});
}

describe('the provider in use (F-0202 6.4 step 1, BR-14)', () => {
  it('F-0202 AC-64 (c5622-podman-in-use): a dockerPath that names podman is Podman, by its file name with or without a folder or .exe, whatever else is there', () => {
    deepStrictEqual(
      [
        'podman',
        '/usr/bin/podman',
        'C:\\Program Files\\RedHat\\Podman\\podman.exe',
        'PODMAN.EXE',
      ].map(dockerPath =>
        providerOf({
          dockerPath,
          context: 'rancher-desktop',
          platform: 'darwin',
          desktopInstalled: true,
        }),
      ),
      ['podman', 'podman', 'podman', 'podman'],
    );
  });

  it('F-0202 AC-64: a dockerPath that is not podman, or not text, is not Podman', () => {
    deepStrictEqual(
      ['docker', 'podman-compose', '/opt/podman/bin/docker', 5, null].map(
        dockerPath => providerOf({dockerPath}),
      ),
      ['none', 'none', 'none', 'none', 'none'],
    );
  });

  it('F-0202 AC-64: the context rancher-desktop, a socket under .rd in the context or in DOCKER_HOST, and Windows’s pipe of a current named context are Rancher Desktop, before Docker Desktop', () => {
    const desktop = {platform: 'darwin', desktopInstalled: true};
    deepStrictEqual(
      [
        providerOf({...desktop, context: 'rancher-desktop'}),
        providerOf({
          ...desktop,
          endpoint: 'unix:///Users/u/.rd/docker.sock',
        }),
        providerOf({
          ...desktop,
          dockerHost: 'unix:///home/u/.rd/docker.sock',
          endpoint: 'unix:///home/u/.rd/docker.sock',
        }),
        providerOf({
          platform: 'win32',
          desktopInstalled: true,
          context: 'other',
          endpoint: 'npipe:////./pipe/docker_engine',
        }),
      ],
      ['rancher', 'rancher', 'rancher', 'rancher'],
    );
  });

  it('F-0202 AC-64: Windows’s pipe is Docker Desktop’s with the default context or a DOCKER_HOST, and a socket outside .rd is nobody’s', () => {
    deepStrictEqual(
      [
        providerOf({
          platform: 'win32',
          desktopInstalled: true,
          endpoint: 'npipe:////./pipe/docker_engine',
        }),
        providerOf({
          platform: 'win32',
          desktopInstalled: true,
          context: 'other',
          dockerHost: 'npipe:////./pipe/docker_engine',
          endpoint: 'npipe:////./pipe/docker_engine',
        }),
        providerOf({
          platform: 'darwin',
          endpoint: 'unix:///var/run/docker.sock',
          dockerHost: 'unix:///home/u/.rdx/docker.sock',
        }),
      ],
      ['dockerDesktop', 'dockerDesktop', 'none'],
    );
  });

  it('F-0202 AC-64: on Linux the context desktop-linux is Docker Desktop for Linux, and on no other platform', () => {
    deepStrictEqual(
      ['linux', 'darwin', 'win32'].map(platform =>
        providerOf({platform, context: 'desktop-linux'}),
      ),
      ['dockerDesktopLinux', 'none', 'none'],
    );
  });

  it('F-0202 AC-64: an installed Docker Desktop is the provider on macOS and Windows only, and none is in use when nothing matches', () => {
    deepStrictEqual(
      [
        providerOf({platform: 'darwin', desktopInstalled: true}),
        providerOf({platform: 'win32', desktopInstalled: true}),
        providerOf({platform: 'linux', desktopInstalled: true}),
        providerOf({platform: 'darwin', desktopInstalled: false}),
      ],
      ['dockerDesktop', 'dockerDesktop', 'none', 'none'],
    );
  });
});
