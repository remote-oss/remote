/**
 * @fileoverview The dialog of an unreachable Docker daemon in a window that already has a remote: the resolve's dialog
 * with Retry, Close Remote and More Actions..., in place of the local window's Show Log.
 */

import type {ErrorButton} from '../surfaces/choose.ts';
import type {Translate} from '../surfaces/engine-dialogs.ts';
import {failureText} from '../surfaces/failure-strings.ts';
import {CONTAINERS_DOCUMENTATION} from '../surfaces/recovery-presenter.ts';

/** How the check ended for its caller: the command may go on, or it must not. */
type CheckEnd = 'proceed' | 'stopped';

/** What the dialog and its quick pick need of a window that has a remote. */
export interface RemoteWindowPorts {
  /** The remote of the window that triggered the check (`ssh-remote`, `wsl`, …), none for a local one, read at each check. */
  remoteName(): string | undefined;
  /** Shows the modal error; resolves with the chosen button's label, or undefined. */
  showError(
    message: string,
    detail: string,
    buttons: readonly ErrorButton[],
  ): PromiseLike<string | undefined>;
  closeRemote(): PromiseLike<unknown>;
  openRecent(): PromiseLike<unknown>;
  /** Shows the quick pick; resolves with the chosen label, or undefined. */
  pick(
    placeholder: string,
    labels: readonly string[],
  ): PromiseLike<string | undefined>;
}

/** What the dialog's buttons and the pick's items reach. */
interface RemoteDialogUses {
  ports: RemoteWindowPorts;
  translate: Translate;
  openExternal(address: string): Promise<unknown>;
  /** Checks the daemon again, and shows what that finds. */
  again(): Promise<CheckEnd>;
}

/** The quick pick of More Actions...: Retry, Open Recent... and Open Documentation, which shows the pick again. */
async function moreActions(uses: RemoteDialogUses): Promise<CheckEnd> {
  const {ports, translate} = uses;
  const retry = failureText('S297', [], translate);
  const recent = failureText('S260', [], translate);
  const documentation = failureText('S256', [], translate);
  const chosen = await ports.pick(failureText('S272', [], translate), [
    retry,
    recent,
    documentation,
  ]);
  if (chosen === retry) {
    return uses.again();
  }
  if (chosen === recent) {
    await ports.openRecent();
  } else if (chosen === documentation) {
    await uses.openExternal(CONTAINERS_DOCUMENTATION);
    return moreActions(uses);
  }
  return 'stopped';
}

/**
 * Shows the dialog and does what its button does. Retry checks again, so the same dialog shows while the daemon is
 * unreachable; nothing lets the command go on before it answers.
 */
export async function remoteEngineErrorShown(
  uses: RemoteDialogUses,
): Promise<CheckEnd> {
  const {translate} = uses;
  const retry = failureText('S297', [], translate);
  const close = failureText('S076', [], translate);
  const more = failureText('S227', [], translate);
  const chosen = await uses.ports.showError(
    '',
    failureText('S144', [], translate),
    [{title: retry}, {title: close}, {title: more, isCloseAffordance: true}],
  );
  if (chosen === retry) {
    return uses.again();
  }
  if (chosen === close) {
    await uses.ports.closeRemote();
    return 'stopped';
  }
  return chosen === more ? moreActions(uses) : 'stopped';
}
