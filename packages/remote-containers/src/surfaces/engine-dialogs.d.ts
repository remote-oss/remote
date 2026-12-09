/**
 * @fileoverview The dialogs the first check shows before the window reloads: their texts, their buttons and where each
 * button goes. A button opens its destination directly.
 */
import type { FirstCheckOutcome } from '../engine/check-outcome.ts';
import type { ComposeRoute } from '../engine/compose-route.ts';
/** Turns an English template into the text for the display language. */
export type Translate = (template: string) => string;
/** Where the buttons of the dialogs go. */
export declare const ENGINE_LINKS: {
    readonly install: "https://docs.docker.com/engine/install/";
    readonly licence: "https://www.docker.com/legal/docker-subscription-service-agreement/";
    readonly permission: "https://docs.docker.com/engine/install/linux-postinstall/";
    readonly compose: "https://docs.docker.com/compose/install/";
};
/** The English template of each text of the dialogs, by its string id. */
export declare const ENGINE_TEMPLATES: {
    readonly S061: "Check the license for details.";
    readonly S079: "Command not found: '{0}'.";
    readonly S116: "Dev Containers require Docker to run.";
    readonly S132: "Do you want to install Docker in WSL?";
    readonly S103: "Current user does not have permission to run 'docker'.";
    readonly S134: "Docker Compose required";
    readonly S135: "Docker Compose returned an error.";
    readonly S143: "Docker returned an error.";
    readonly S056: "Cannot connect to Docker daemon using 'ssh'.";
    readonly S057: "Cannot connect to Docker daemon using 'ssh'. Make sure public/private keys are set up for connecting without keyboard interaction.";
    readonly S145: "Docker version 17.12.0 or later required on remote host.";
    readonly S146: "Docker version 17.12.0 or later required.";
    readonly S197: "Hostname must not start with a dash: {0}";
    readonly S147: "Documentation";
    readonly S201: "Ignore";
    readonly S204: "Install";
    readonly S221: "License";
    readonly S225: "Make sure public/private keys are set up for connecting without keyboard interaction.";
    readonly S226: "Make sure the Docker daemon is running.";
    readonly S247: "OK";
    readonly S324: "Show Log";
    readonly S380: "Try adding the user to the 'docker' group.";
};
/** What a button does when it is chosen. */
export type EngineButtonAction = 'openInstall' | 'openLicence' | 'openPermission' | 'openCompose' | 'installInWSL' | 'ignore' | 'showLog' | 'close';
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
export declare const BUTTON_LINKS: Readonly<Record<Exclude<EngineButtonAction, 'installInWSL' | 'ignore' | 'showLog' | 'close'>, string>>;
/** Where the window the check runs for is, which decides the dialog of a Docker program that isn't there. */
export type MissingCliPlace = 'local' | 'windows' | 'wsl' | 'remote';
/** Where a first check runs its Docker program: this machine, an SSH or Tunnels host, or a WSL distro. */
export type CheckHost = 'local' | 'remote' | 'distro';
/**
 * The check host of a plain window whose remote is `remoteName`: `wsl` a distro, `ssh-remote` and `tunnel` remote, any
 * other this machine. A container window of any kind, whatever host its engine is on, runs its first checks with this
 * machine's program.
 */
export declare function checkHostOf(remoteName: string | undefined): CheckHost;
/**
 * The place of a check run on `host`: a distro is `wsl`, a remote host `remote`, this machine `windows` on win32 and
 * `local` elsewhere.
 */
export declare function missingCliPlaceOf(host: CheckHost, platform: string): MissingCliPlace;
/**
 * The dialog for an outcome other than `passed`; `written` is the value of `dockerPath` as written, and `place` where
 * the window is, which picks the dialog of a program that isn't there.
 */
export declare function dialogOf(outcome: Exclude<FirstCheckOutcome, 'passed'>, written: string, translate: Translate, place: MissingCliPlace): EngineDialog;
/** The dialog for a Docker host over `ssh` whose host name starts with a dash, which `ssh` would take for an option. */
export declare function dashHostDialogOf(host: string, translate: Translate): EngineDialog;
/**
 * The dialog for a Compose that cannot be used. The default program missing is the single line S134; any other program
 * missing adds S079 with the value as written. A program that exists but cannot run gives S135 alone.
 */
export declare function composeDialogOf(route: Extract<ComposeRoute, {
    kind: 'missing' | 'broken';
}>, translate: Translate): EngineDialog;
