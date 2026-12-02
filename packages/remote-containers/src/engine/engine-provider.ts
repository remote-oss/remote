/**
 * @fileoverview Which engine provider the user already uses and which message a failed check shows when none is
 * (contracts §5.4): Podman when `dev.containers.dockerPath` names it, else Rancher Desktop when the Docker CLI's
 * context or `DOCKER_HOST` points at its own, else Docker Desktop when it is installed. Only the provider in use is
 * started without asking; a provider of a new kind is started or switched to only after the user picks it in a message.
 * Every answer here is a decision over facts the caller reads; nothing is started or written from this file.
 */

/** The engine providers a failed check may start or offer. */
export type EngineProvider =
  'podman' | 'rancher' | 'dockerDesktopLinux' | 'dockerDesktop';

/** What the provider in use is decided from. */
export interface ProviderFacts {
  /** The host's platform, a value of `process.platform`. */
  platform: string;
  /** `dev.containers.dockerPath` as the user's settings hold it, whatever it is. */
  dockerPath: unknown;
  /** The Docker CLI's current context, when it could be read. */
  context: string | undefined;
  /** `DOCKER_HOST` of the extension host's environment, when set. */
  dockerHost: string | undefined;
  /** Whether Docker Desktop is installed at its standard location, on macOS and Windows. */
  dockerDesktopInstalled: boolean;
  /** The name of the context Docker Desktop for Linux makes current while it runs. */
  linuxContext: string;
  /** The names a Rancher Desktop context has, and the parts its own socket or pipe address ends with. */
  rancherMarks: {contexts: readonly string[]; addresses: readonly string[]};
}

/** The program name a path ends with, without a folder and without `.exe`, in lower case. */
function programNameOf(value: unknown): string {
  if (typeof value !== 'string') {
    return '';
  }
  const last = value.trim().split(/[\\/]/).at(-1) ?? '';
  return last.replace(/\.exe$/i, '').toLowerCase();
}

/** Whether the current context or `DOCKER_HOST` is Rancher Desktop's own. */
function pointsAtRancher(facts: ProviderFacts): boolean {
  const {contexts, addresses} = facts.rancherMarks;
  const address = (facts.dockerHost ?? '').trim().toLowerCase();
  return (
    (facts.context !== undefined && contexts.includes(facts.context.trim())) ||
    (address !== '' && addresses.some(mark => address.endsWith(mark)))
  );
}

/**
 * The provider the user already uses, first match wins: Podman when `dockerPath` names it, else Rancher Desktop, else on
 * Linux Docker Desktop for Linux when its context is current, else on macOS and Windows Docker Desktop when it is
 * installed; none when no provider is in use.
 */
export function providerInUseOf(
  facts: ProviderFacts,
): EngineProvider | undefined {
  if (programNameOf(facts.dockerPath) === 'podman') {
    return 'podman';
  }
  if (pointsAtRancher(facts)) {
    return 'rancher';
  }
  if (facts.platform === 'linux') {
    return facts.context?.trim() === facts.linuxContext
      ? 'dockerDesktopLinux'
      : undefined;
  }
  return facts.dockerDesktopInstalled ? 'dockerDesktop' : undefined;
}

/** The kinds of message of the provider messages, each with the flag that "Don't Ask Again" stores for it. */
export type OfferKind =
  | 'offerDockerDesktopLinux'
  | 'offerRancher'
  | 'rancherContainerd'
  | 'offerPodman';

/** The state of Rancher Desktop on this host: not installed, or installed with the engine it is set to use. */
export type RancherState = 'absent' | 'dockerd' | 'containerd';

/** What the message is chosen from. */
export interface OfferFacts {
  /** The provider in use; a message is chosen only when none is. */
  provider: EngineProvider | undefined;
  /** Whether the failed check says that the daemon is not up. */
  daemonDown: boolean;
  /** Whether a Docker CLI is available at all (the first check ran its version query). */
  dockerCliAvailable: boolean;
  /** Whether Docker Desktop for Linux is installed, on a Linux host whose current context is not its own. */
  dockerDesktopLinuxInstalled: boolean;
  rancher: RancherState;
  podmanInstalled: boolean;
  /** The messages the user chose "Don't Ask Again" for. */
  dismissed: ReadonlySet<OfferKind>;
}

/** The message `kind`, or none when the user chose "Don't Ask Again" for it. */
function shownUnlessDismissed(
  kind: OfferKind,
  dismissed: ReadonlySet<OfferKind>,
): OfferKind | undefined {
  return dismissed.has(kind) ? undefined : kind;
}

/**
 * The message a failed check shows, for the first match in the order Rancher Desktop, then Podman, whose message the user has
 * not dismissed; none when a provider is in use or nothing matches, so the daemon-down dialog follows.
 */
export function offerOf(facts: OfferFacts): OfferKind | undefined {
  if (facts.provider !== undefined) {
    return undefined;
  }
  if (facts.daemonDown && facts.dockerDesktopLinuxInstalled) {
    return shownUnlessDismissed('offerDockerDesktopLinux', facts.dismissed);
  }
  if (facts.daemonDown && facts.rancher === 'dockerd') {
    return shownUnlessDismissed('offerRancher', facts.dismissed);
  }
  if (facts.daemonDown && facts.rancher === 'containerd') {
    return shownUnlessDismissed('rancherContainerd', facts.dismissed);
  }
  if (facts.podmanInstalled && !facts.dockerCliAvailable) {
    return shownUnlessDismissed('offerPodman', facts.dismissed);
  }
  return undefined;
}

/** The buttons of each message, in the order they are shown . */
export const OFFER_BUTTONS: Readonly<
  Record<OfferKind, readonly ['accept' | 'learnMore', 'notNow', 'dontAsk']>
> = {
  offerDockerDesktopLinux: ['accept', 'notNow', 'dontAsk'],
  offerRancher: ['accept', 'notNow', 'dontAsk'],
  rancherContainerd: ['learnMore', 'notNow', 'dontAsk'],
  offerPodman: ['accept', 'notNow', 'dontAsk'],
};

/** What answering a message does to its surroundings. */
export interface OfferPorts {
  /** Starts Rancher Desktop as the provider in use is started . */
  startRancher(): Promise<void>;
  /** Starts Docker Desktop for Linux through its unprivileged user service. */
  startDockerDesktopLinux(): Promise<void>;
  /** Writes `dev.containers.dockerPath` into the user's own settings, never a workspace's or folder's. */
  setUserDockerPath(value: string): Promise<void>;
  /** Opens the page that tells how to switch Rancher Desktop's engine. */
  openRancherPage(): Promise<void>;
  /** Stores the flag of a dismissed message for this user. */
  remember(kind: OfferKind): Promise<void>;
  /** Adds a line to the log. */
  report(line: string): void;
}

/** The answer the user gave: a button of the message, or none when it was closed. */
export type OfferAnswer =
  'accept' | 'learnMore' | 'notNow' | 'dontAsk' | undefined;

/** How the answer ended for the check: Podman is the engine from now on, or the check goes on as it did. */
export type OfferOutcome = 'started' | 'podman' | 'unchanged';

/**
 * Carries out the answer to the message `kind`. "Start Rancher Desktop" starts it, "Use Podman" sets the user's
 * `dockerPath` to `podman` and logs it, "Learn More" opens the page, "Don't Ask Again" stores the flag, and "Not Now" and
 * a closed message change nothing at all.
 */
export async function answerOffer(
  kind: OfferKind,
  answer: OfferAnswer,
  ports: OfferPorts,
): Promise<OfferOutcome> {
  if (answer === undefined || !OFFER_BUTTONS[kind].includes(answer)) {
    return 'unchanged';
  }
  switch (answer) {
    case 'accept':
      if (kind === 'offerPodman') {
        await ports.setUserDockerPath('podman');
        ports.report(
          'dev.containers.dockerPath set to podman in the user settings',
        );
        return 'podman';
      }
      await (kind === 'offerRancher'
        ? ports.startRancher()
        : ports.startDockerDesktopLinux());
      return 'started';
    case 'learnMore':
      await ports.openRancherPage();
      return 'unchanged';
    case 'dontAsk':
      await ports.remember(kind);
      return 'unchanged';
    default:
      return 'unchanged';
  }
}
