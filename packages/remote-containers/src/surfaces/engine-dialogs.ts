/**
 * @fileoverview The dialogs the first check shows before the window reloads: their texts, their buttons and where each
 * button goes. A button opens its destination directly.
 */

import type {FirstCheckOutcome} from '../engine/check-outcome.ts';
import type {ComposeRoute} from '../engine/compose-route.ts';

/** Turns an English template into the text for the display language. */
export type Translate = (template: string) => string;

/** Where the buttons of the dialogs go. */
export const ENGINE_LINKS = {
  install: 'https://docs.docker.com/engine/install/',
  licence:
    'https://www.docker.com/legal/docker-subscription-service-agreement/',
  permission: 'https://docs.docker.com/engine/install/linux-postinstall/',
  compose: 'https://docs.docker.com/compose/install/',
} as const;

/** The English template of each text of the dialogs, by its string id. */
export const ENGINE_TEMPLATES = {
  S061: 'Check the license for details.',
  S079: "Command not found: '{0}'.",
  S116: 'Dev Containers require Docker to run.',
  S132: 'Do you want to install Docker in WSL?',
  S103: "Current user does not have permission to run 'docker'.",
  S134: 'Docker Compose required',
  S135: 'Docker Compose returned an error.',
  S143: 'Docker returned an error.',
  S056: "Cannot connect to Docker daemon using 'ssh'.",
  S057: "Cannot connect to Docker daemon using 'ssh'. Make sure public/private keys are set up for connecting without keyboard interaction.",
  S145: 'Docker version 17.12.0 or later required on remote host.',
  S146: 'Docker version 17.12.0 or later required.',
  S197: 'Hostname must not start with a dash: {0}',
  S147: 'Documentation',
  S201: 'Ignore',
  S204: 'Install',
  S221: 'License',
  S225: 'Make sure public/private keys are set up for connecting without keyboard interaction.',
  S226: 'Make sure the Docker daemon is running.',
  S247: 'OK',
  S324: 'Show Log',
  S380: "Try adding the user to the 'docker' group.",
} as const;

/** What a button does when it is chosen. */
export type EngineButtonAction =
  | 'openInstall'
  | 'openLicence'
  | 'openPermission'
  | 'openCompose'
  | 'installInWSL'
  | 'ignore'
  | 'showLog'
  | 'close';

/** One button: its text, and what choosing it does. */
export interface EngineButton {
  label: string;
  action: EngineButtonAction;
}

/** A modal dialog: its icon, its message, its detail and its buttons, the primary one first. */
export interface EngineDialog {
  icon: 'error' | 'info';
  message: string;
  detail: string;
  buttons: readonly EngineButton[];
}

/** The destination of a button that opens an address. */
export const BUTTON_LINKS: Readonly<
  Record<
    Exclude<
      EngineButtonAction,
      'installInWSL' | 'ignore' | 'showLog' | 'close'
    >,
    string
  >
> = {
  openInstall: ENGINE_LINKS.install,
  openLicence: ENGINE_LINKS.licence,
  openPermission: ENGINE_LINKS.permission,
  openCompose: ENGINE_LINKS.compose,
};

/** Where the window the check runs for is, which decides the dialog of a Docker program that isn't there. */
export type MissingCliPlace = 'local' | 'windows' | 'wsl' | 'remote';

/**
 * Where a first check runs its Docker program: this machine, an SSH or Tunnels host, a WSL window's distro, or the
 * distro `executeInWSL` chooses for a local Windows window, whose missing program is still this Windows' to install.
 */
export type CheckHost = 'local' | 'remote' | 'distro' | 'settingsDistro';

/**
 * The check host of a plain window whose remote is `remoteName`: `wsl` a distro, `ssh-remote` and `tunnel` remote, any
 * other this machine. A container window of any kind, whatever host its engine is on, runs its first checks with this
 * machine's program.
 */
export function checkHostOf(remoteName: string | undefined): CheckHost {
  if (remoteName === 'wsl') {
    return 'distro';
  }
  if (remoteName === 'ssh-remote' || remoteName === 'tunnel') {
    return 'remote';
  }
  return 'local';
}

/**
 * The place of a check run on `host`: a WSL window's distro is `wsl`, a remote host `remote`, this machine and the
 * distro of `executeInWSL` `windows` on win32, and this machine `local` elsewhere.
 */
export function missingCliPlaceOf(
  host: CheckHost,
  platform: string,
): MissingCliPlace {
  if (host === 'distro') {
    return 'wsl';
  }
  if (host === 'remote') {
    return 'remote';
  }
  return platform === 'win32' || host === 'settingsDistro'
    ? 'windows'
    : 'local';
}

/**
 * The dialog for an outcome other than `passed`; `written` is the value of `dockerPath` as written, and `place` where
 * the window is, which picks the dialog of a program that isn't there.
 */
export function dialogOf(
  outcome: Exclude<FirstCheckOutcome, 'passed'>,
  written: string,
  translate: Translate,
  place: MissingCliPlace,
): EngineDialog {
  function text(templateId: keyof typeof ENGINE_TEMPLATES): string {
    return translate(ENGINE_TEMPLATES[templateId]);
  }
  const install: EngineButton = {label: text('S204'), action: 'openInstall'};
  const licence: EngineButton = {label: text('S221'), action: 'openLicence'};
  const licenceDetail = text('S061');
  if (outcome === 'permission') {
    return {
      icon: 'error',
      message: text('S103'),
      detail: text('S380'),
      buttons: [{label: text('S147'), action: 'openPermission'}],
    };
  }
  if (outcome === 'sshDenied') {
    return {
      icon: 'error',
      message: text('S056'),
      detail: text('S225'),
      buttons: [{label: text('S324'), action: 'showLog'}],
    };
  }
  if (outcome === 'sshTooMany') {
    return {
      icon: 'error',
      message: text('S057'),
      detail: '',
      buttons: [{label: text('S324'), action: 'showLog'}],
    };
  }
  if (outcome === 'engineError') {
    return {
      icon: 'error',
      message: text('S143'),
      detail: text('S226'),
      buttons: [{label: text('S324'), action: 'showLog'}],
    };
  }
  if (outcome === 'tooOld') {
    return {
      icon: 'error',
      message: text('S146'),
      detail: licenceDetail,
      buttons: [install, licence, {label: text('S201'), action: 'ignore'}],
    };
  }
  const notFound =
    written === 'docker' ? '' : text('S079').replace('{0}', written);
  if (place === 'remote') {
    return {
      icon: 'error',
      message: text('S145'),
      detail: notFound,
      buttons: [{label: text('S247'), action: 'close'}],
    };
  }
  if (place === 'windows' || place === 'wsl') {
    return {
      icon: 'info',
      message: text('S116'),
      detail: text('S132'),
      buttons: [
        place === 'windows' ? {...install, action: 'installInWSL'} : install,
      ],
    };
  }
  return {
    icon: 'error',
    message: text('S146'),
    detail: notFound === '' ? licenceDetail : `${notFound} ${licenceDetail}`,
    buttons: [install, licence],
  };
}

/** The dialog for a Docker host over `ssh` whose host name starts with a dash, which `ssh` would take for an option. */
export function dashHostDialogOf(
  host: string,
  translate: Translate,
): EngineDialog {
  return {
    icon: 'error',
    message: translate(ENGINE_TEMPLATES.S197).replace('{0}', host),
    detail: '',
    buttons: [{label: translate(ENGINE_TEMPLATES.S324), action: 'showLog'}],
  };
}

/**
 * The dialog for a Compose that cannot be used. The default program missing is the single line S134; any other program
 * missing adds S079 with the value as written. A program that exists but cannot run gives S135 alone.
 */
export function composeDialogOf(
  route: Extract<ComposeRoute, {kind: 'missing' | 'broken'}>,
  translate: Translate,
): EngineDialog {
  function text(templateId: keyof typeof ENGINE_TEMPLATES): string {
    return translate(ENGINE_TEMPLATES[templateId]);
  }
  if (route.kind === 'broken') {
    return {
      icon: 'error',
      message: '',
      detail: text('S135'),
      buttons: [{label: text('S324'), action: 'showLog'}],
    };
  }
  return {
    icon: 'error',
    message: text('S134'),
    detail: route.byDefault ? '' : text('S079').replace('{0}', route.written),
    buttons: [{label: text('S147'), action: 'openCompose'}],
  };
}
