/**
 * @fileoverview What a window shows while it reloads and connects, sampled until a row asks for it: the clone rows of the
 * local launches and of the SSH host's share it.
 */

import {
  dialogOf,
  notificationLinks,
  notificationProgress,
  statusBarText,
  titlesSeen,
  toastsSeen,
  watchTitles,
  watchToasts,
  windowTitle,
} from './renderer.ts';

/** What a window shows while it reloads and connects: its titles, indicators, connecting messages, link and dialogs. */
export interface Sampled {
  titles: string[];
  hosts: string[];
  /** The messages of the connecting toast, each kind sorted, as the page recorded them when it drew them. */
  messages: string[];
  /** Each state of the connecting toast as the page drew it, in order, as `message | bar`. */
  bars: string[];
  links: string[];
  dialogs: string[];
}

/**
 * Samples window `name` every 80 ms, with a recorder in its page for the connecting toast and the titles, until the
 * returned function is called, which reads the title and the status bar label of the window once more and gives what it
 * saw, each kind sorted.
 */
export function sampledWindow(name: string): () => Promise<Sampled> {
  const titles = new Set<string>();
  const hosts = new Set<string>();
  const links = new Set<string>();
  const dialogs = new Set<string>();
  const watch = {done: false};
  const sampling = (async () => {
    while (!watch.done) {
      await watchToasts(name, 'Connecting to Dev Container').catch(
        () => undefined,
      );
      await watchTitles(name).catch(() => undefined);
      titles.add(await windowTitle(name).catch(() => ''));
      hosts.add(await statusBarText(name, 'status.host').catch(() => ''));
      const toast = await notificationProgress(
        name,
        'Connecting to Dev Container',
      ).catch(() => undefined);
      if (toast !== undefined) {
        if (toast.message.endsWith(': Cloning Repository')) {
          links.add(
            JSON.stringify(
              await notificationLinks(
                name,
                'Connecting to Dev Container',
              ).catch(() => []),
            ),
          );
        }
      }
      const dialog = await dialogOf(name).catch(() => undefined);
      if (dialog !== undefined) {
        dialogs.add(dialog.message);
      }
      await new Promise(resolve => setTimeout(resolve, 80));
    }
  })();
  return async () => {
    watch.done = true;
    await sampling;
    const bars = await toastsSeen(name).catch(() => []);
    for (const title of await titlesSeen(name).catch(() => [])) {
      titles.add(title);
    }
    // A loop that was past its reads when the connect ended has not seen the final title and label: once more, now.
    titles.add(await windowTitle(name).catch(() => ''));
    hosts.add(await statusBarText(name, 'status.host').catch(() => ''));
    titles.delete('');
    hosts.delete('');
    return {
      titles: [...titles].sort(),
      hosts: [...hosts].sort(),
      messages: [
        ...new Set(bars.map(state => state.split(' | ')[0] ?? '')),
      ].sort(),
      bars,
      links: [...links],
      dialogs: [...dialogs],
    };
  };
}
