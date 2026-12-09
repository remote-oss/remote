/**
 * @fileoverview Core's link protection, set as a user sets it: the domain a link prompt asks about trusted from the
 * prompt's own "Configure Trusted Domains" pick, and the trusted domains emptied again from "Manage Trusted Domains".
 * Core keeps the domains in the editor's application storage, which outlives a window, so a row that trusts a domain
 * leaves it trusted for the rows after it until they empty the list.
 */

import {inWindow, waitFor} from './harness.ts';
import {runFromPalette} from './palette.ts';
import {
  answerDialog,
  chooseQuickPickItem,
  editorGroups,
  type EditorTab,
  waitForDialog,
} from './renderer.ts';

/** The label of the editor that "Manage Trusted Domains" opens. */
const TRUSTED_DOMAINS_TAB = 'Trusted Domains';

/** How long core may take to ask about a link once it is opened, in milliseconds. */
const PROMPT_MILLISECONDS = 30_000;

/** How long core may take to open or save the trusted domains' editor, in milliseconds. */
const EDITOR_MILLISECONDS = 30_000;

/** The trusted domains' tab of window `name`, when its editor shows one. */
async function trustedDomainsTab(name: string): Promise<EditorTab | undefined> {
  return (await editorGroups(name))
    .flat()
    .find(each => each.label === TRUSTED_DOMAINS_TAB);
}

/**
 * Trusts the domain of `url` from the link prompt window `name` shows once a link to it is opened: its "Configure
 * Trusted Domains" button, then the pick's "Trust <scheme>://<authority>" item. Core then opens the link, and asks
 * about that domain no more.
 */
export async function trustFromLinkPrompt(
  name: string,
  url: string,
): Promise<void> {
  await waitForDialog(name, PROMPT_MILLISECONDS);
  await answerDialog(name, 'Configure Trusted Domains');
  await chooseQuickPickItem(name, `Trust ${new URL(url).origin}`);
}

/**
 * Runs `title` from the palette of window `name`, a command that opens a link to `url`, and trusts the link's domain
 * from the prompt core shows for it: a file's rows that open links to that domain then meet no prompt.
 */
export async function trustedThrough(
  name: string,
  title: string,
  url: string,
): Promise<void> {
  await runFromPalette(name, title);
  await trustFromLinkPrompt(name, url);
}

/**
 * Empties the trusted domains of the editor of window `name`: "Manage Trusted Domains" opens them, the whole text
 * becomes an empty list, and the saved editor is closed. The domains core trusts by default stay trusted.
 */
export async function resetTrustedDomains(name: string): Promise<void> {
  await inWindow(name, 'workbench.action.manageTrustedDomain');
  await waitFor(
    `the ${TRUSTED_DOMAINS_TAB} editor of window ${name}`,
    async () => (await trustedDomainsTab(name))?.active === true,
    EDITOR_MILLISECONDS,
  );
  await inWindow(name, 'editor.action.selectAll');
  await inWindow(name, 'editor.action.insertSnippet', {snippet: '[]'});
  await inWindow(name, 'workbench.action.files.save');
  await waitFor(
    `the saved ${TRUSTED_DOMAINS_TAB} editor of window ${name}`,
    async () => (await trustedDomainsTab(name))?.dirty === false,
    EDITOR_MILLISECONDS,
  );
  await inWindow(name, 'workbench.action.closeActiveEditor');
}
