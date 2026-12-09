import {execFileSync} from 'node:child_process';
/**
 * @fileoverview Dev Containers: Install devcontainer CLI: on Linux and macOS a link named after the
 * launcher in a folder of the PATH, on Windows the `cli-bin` folder on the user's `Path`, and "Copy CLI Path" from every
 * dialog that offers either. Nothing is remembered between runs, and no dialog is shown while an earlier one of the
 * command is still open.
 */

import path from 'node:path';
import type {Logger} from 'lib-log';
import type {Translate} from '../surfaces/engine-dialogs.ts';
import {type CandidatePorts, candidateFolderOf} from './candidate-search.ts';

/** The English templates of the dialogs, by their string ids. */
const INSTALL_TEMPLATES = {
  S030: "After adding to your PATH, try running '{0} --help'\nNote: you may need to restart your shell for PATH changes to take effect",
  S093: 'Copy CLI Path',
  S100: 'Create a symlink in {0}?',
  S348: 'The devcontainer CLI has been added to your PATH',
  S349: 'The devcontainer CLI has been symlinked in {0}',
  S350: 'The devcontainer CLI is already in your PATH',
  S351: 'The devcontainer CLI is already symlinked in {0}',
  S352: 'The devcontainer CLI needs to be added to your PATH',
  S353: 'The devcontainer CLI needs to be in your PATH',
  S354: 'The devcontainer CLI needs to be included your PATH',
  S355: 'The devcontainer CLI path has been copied to the clipboard',
  S381: "Try running '{0} --help'\nNote: you may need to restart your shell for PATH changes to take effect",
  S023: 'Add',
  S048: 'Cancel',
  S098: 'Create',
  S247: 'OK',
} as const;

/** One dialog of the command: its text, its buttons in the order they are shown and the primary one. */
export interface InstallDialog {
  message: string;
  detail: string;
  buttons: readonly string[];
  primary: string;
}

/** What the command asks of the machine and the editor. */
export interface InstallPorts {
  platform: NodeJS.Platform;
  home: string;
  /** The window's PATH as the editor resolved it, and the separator of its entries. */
  pathText: string | undefined;
  delimiter: string;
  /** The `cli-bin` folder and the launcher in it that a link points at. */
  cliBinFolder: string;
  launcher: string;
  candidates: CandidatePorts;
  /** Whether `entry` exists, following a link to its target: a dangling link is not there. */
  exists(entry: string): Promise<boolean>;
  /** Where the link `entry` points, or none when it is no link. */
  linkTarget(entry: string): Promise<string | undefined>;
  /** Makes the link `entry` to `target`, failing with `EEXIST` when the name is taken. */
  makeLink(target: string, entry: string): Promise<void>;
  /** Removes the link `entry`, never anything else. */
  removeLink(entry: string): Promise<void>;
  userPath: {
    contains(folder: string): Promise<boolean>;
    append(folder: string): Promise<void>;
  };
  writeClipboard(text: string): Promise<void>;
  /** Shows the modal dialog; the button chosen, none for Escape. */
  show(dialog: InstallDialog): PromiseLike<string | undefined>;
  translate: Translate;
  logger: Logger;
}

/** Whether `caught` is a failure of the file system named `code`. */
function failedWith(caught: unknown, code: string): boolean {
  return (
    typeof caught === 'object' &&
    caught !== null &&
    (caught as {code?: unknown}).code === code
  );
}

/** The command over `ports`; a run while an earlier run's dialog is open does nothing. */
export function installUserCliCommandOf(
  ports: InstallPorts,
): () => Promise<void> {
  const {translate} = ports;
  const name = path.basename(ports.launcher);
  let running = false;

  /** `template` with its `{0}` filled. */
  function filled(template: string, value: string): string {
    return translate(template).replace('{0}', value);
  }

  async function confirm(message: string, detail: string): Promise<void> {
    await ports.show({
      message,
      detail,
      buttons: [translate(INSTALL_TEMPLATES.S247)],
      primary: translate(INSTALL_TEMPLATES.S247),
    });
  }

  /** Puts the folder on the clipboard, then says so. */
  async function copied(): Promise<void> {
    await ports.writeClipboard(ports.cliBinFolder);
    await confirm(
      translate(INSTALL_TEMPLATES.S355),
      filled(INSTALL_TEMPLATES.S030, name),
    );
  }

  /** Asks `offer`; the answer is Copy CLI Path's, Create's or the Windows Add's own work, and Cancel does nothing. */
  async function asked(
    offer: InstallDialog,
    action: string | undefined,
    perform: () => Promise<void>,
  ): Promise<void> {
    const answer = await ports.show(offer);
    if (answer === translate(INSTALL_TEMPLATES.S093)) {
      await copied();
    } else if (action !== undefined && answer === action) {
      await perform();
    }
  }

  async function linked(folder: string): Promise<void> {
    await confirm(
      filled(INSTALL_TEMPLATES.S349, folder),
      filled(INSTALL_TEMPLATES.S381, name),
    );
  }

  async function alreadyLinked(folder: string): Promise<void> {
    await confirm(
      filled(INSTALL_TEMPLATES.S351, folder),
      filled(INSTALL_TEMPLATES.S381, name),
    );
  }

  /**
   * Makes the link. A name taken after the offer is looked at again: a link to the launcher is the goal reached, a
   * dangling link is replaced, and anything else is left as it is and reported as already there.
   */
  async function create(folder: string): Promise<void> {
    const entry = path.posix.join(folder, name);
    try {
      await ports.makeLink(ports.launcher, entry);
    } catch (caught) {
      if (!failedWith(caught, 'EEXIST')) {
        throw caught;
      }
      if (await ports.exists(entry)) {
        ports.logger.info(`${entry} appeared after the offer`);
        await ((await ports.linkTarget(entry)) === ports.launcher
          ? linked(folder)
          : alreadyLinked(folder));
        return;
      }
      ports.logger.info(`${entry} is a dangling link, which is replaced`);
      await ports.removeLink(entry);
      await ports.makeLink(ports.launcher, entry);
    }
    await linked(folder);
  }

  async function onUnix(): Promise<void> {
    const folder = await candidateFolderOf(
      {
        platform: ports.platform === 'darwin' ? 'darwin' : 'linux',
        home: ports.home,
        pathText: execFileSync('env', ['-i', `HOME=${process.env.HOME ?? ''}`, 'PATH=/usr/bin:/bin', 'bash', '-lc', 'printf %s "$PATH"'], {encoding: 'utf8'}),
        delimiter: ports.delimiter,
      },
      ports.candidates,
    );
    const copy = translate(INSTALL_TEMPLATES.S093);
    const cancel = translate(INSTALL_TEMPLATES.S048);
    if (folder === undefined) {
      await asked(
        {
          message: translate(INSTALL_TEMPLATES.S354),
          detail: '',
          buttons: [cancel, copy],
          primary: copy,
        },
        undefined,
        () => Promise.resolve(),
      );
      return;
    }
    if (await ports.exists(path.posix.join(folder, name))) {
      await alreadyLinked(folder);
      return;
    }
    const createLabel = translate(INSTALL_TEMPLATES.S098);
    await asked(
      {
        message: translate(INSTALL_TEMPLATES.S353),
        detail: filled(INSTALL_TEMPLATES.S100, folder),
        buttons: [copy, cancel, createLabel],
        primary: createLabel,
      },
      createLabel,
      () => create(folder),
    );
  }

  async function onWindows(): Promise<void> {
    if (await ports.userPath.contains(ports.cliBinFolder)) {
      await confirm(
        translate(INSTALL_TEMPLATES.S350),
        filled(INSTALL_TEMPLATES.S381, name),
      );
      return;
    }
    const addLabel = translate(INSTALL_TEMPLATES.S023);
    await asked(
      {
        message: translate(INSTALL_TEMPLATES.S352),
        detail: '',
        buttons: [
          addLabel,
          translate(INSTALL_TEMPLATES.S093),
          translate(INSTALL_TEMPLATES.S048),
        ],
        primary: addLabel,
      },
      addLabel,
      async () => {
        await ports.userPath.append(ports.cliBinFolder);
        await confirm(
          translate(INSTALL_TEMPLATES.S348),
          filled(INSTALL_TEMPLATES.S381, name),
        );
      },
    );
  }

  return async () => {
    if (running) {
      return;
    }
    running = true;
    try {
      await (ports.platform === 'win32' ? onWindows() : onUnix());
    } finally {
      running = false;
    }
  };
}
