/**
 * @fileoverview Which engine provider is in use (F-0202 6.4 step 1, BR-14): decided from what the machine says before
 * any start, the first match winning. Only the provider in use is ever started.
 */

/** The providers a check can find in use. */
export type EngineProvider =
  'podman' | 'rancher' | 'dockerDesktopLinux' | 'dockerDesktop' | 'none';

/** What the decision reads. */
export interface ProviderFacts {
  /** `dev.containers.dockerPath` as written. */
  dockerPath: unknown;
  /** The name of the Docker CLI's current context; none for the default one or when it can't be read. */
  context: string | undefined;
  /** The address the Docker CLI talks to, from `DOCKER_HOST` or the current context. */
  endpoint: string | undefined;
  /** The `DOCKER_HOST` of the engine environment. */
  dockerHost: string | undefined;
  /** The client's platform, as `process.platform` names it. */
  platform: string;
  /** Whether Docker Desktop is installed at its standard location on this client. */
  desktopInstalled: boolean;
}

/** The program name that makes Podman the provider (step 1 (a)). */
const PODMAN_PROGRAM = 'podman';

/** The Docker context Rancher Desktop creates (step 1 (b)). */
const RANCHER_CONTEXT = 'rancher-desktop';

/** The folder Rancher Desktop keeps its socket in, on macOS and Linux, under the user's home (step 1 (b)). */
const RANCHER_SOCKET_FOLDER = /\/\.rd\//;

/** The pipe Rancher Desktop's context uses on Windows: it is Rancher's only when that context is the current one (step 1 (b)). */
const WINDOWS_PIPE = 'npipe:////./pipe/docker_engine';

/** The context Docker Desktop for Linux makes current (step 1 (b2)). */
const DESKTOP_LINUX_CONTEXT = 'desktop-linux';

/** Whether the written program is Podman: its file name, without a folder or an `.exe`. */
function namesPodman(dockerPath: unknown): boolean {
  if (typeof dockerPath !== 'string') {
    return false;
  }
  const name = dockerPath.split(/[\\/]/).at(-1) ?? '';
  return name.toLowerCase().replace(/\.exe$/, '') === PODMAN_PROGRAM;
}

/** Whether the context or the socket is Rancher Desktop's own (step 1 (b)). */
function pointsAtRancher(facts: ProviderFacts): boolean {
  const {context, endpoint, dockerHost, platform} = facts;
  return (
    context === RANCHER_CONTEXT ||
    [endpoint, dockerHost].some(
      address => address !== undefined && RANCHER_SOCKET_FOLDER.test(address),
    ) ||
    (platform === 'win32' &&
      dockerHost === undefined &&
      context !== undefined &&
      endpoint === WINDOWS_PIPE)
  );
}

/** The provider in use, step 1 of F-0202 6.4 in its order: Podman, Rancher Desktop, Docker Desktop for Linux, Docker Desktop. */
export function providerInUse(facts: ProviderFacts): EngineProvider {
  if (namesPodman(facts.dockerPath)) {
    return 'podman';
  }
  if (pointsAtRancher(facts)) {
    return 'rancher';
  }
  if (facts.platform === 'linux' && facts.context === DESKTOP_LINUX_CONTEXT) {
    return 'dockerDesktopLinux';
  }
  const hasDesktop = facts.platform === 'darwin' || facts.platform === 'win32';
  return hasDesktop && facts.desktopInstalled ? 'dockerDesktop' : 'none';
}
