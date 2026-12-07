/**
 * @fileoverview A recent list for the tests of a family extension: it keeps its entries in memory and records each
 * call it gets, in order.
 */

import type {RecentEntry, RecentList} from '../recent/recent-list.ts';

/** The editor's parse of an address text: its scheme, authority and decoded path, and the text. */
export function parsedAddress(text: string) {
  const url = new URL(text);
  return {
    scheme: url.protocol.slice(0, -1),
    authority: url.host,
    path: decodeURIComponent(url.pathname),
    toString: () => text,
  };
}

/** A call the fake got: the method and its argument. */
export type RecentListCall =
  | {method: 'entries'}
  | {method: 'add'; entry: Parameters<RecentList['add']>[0]}
  | {method: 'remove'; uri: string};

/** The fake list and the calls it got. */
export interface RecordingRecentList {
  list: RecentList;
  calls: RecentListCall[];
}

/**
 * A list over `initial`, in the editor's order. `add` puts the entry first and replaces one with the same address;
 * `remove` of an address the list does not hold resolves and changes nothing, as the editor's command does.
 */
export function recordingRecentList(
  initial: RecentEntry[],
): RecordingRecentList {
  let held = [...initial];
  const calls: RecentListCall[] = [];
  const list: RecentList = {
    entries: () => {
      calls.push({method: 'entries'});
      return Promise.resolve([...held]);
    },
    // eslint-disable-next-line id-length -- the list's method is named add, as the editor's command is
    add: entry => {
      calls.push({method: 'add', entry});
      const {scheme, authority, path} = parsedAddress(entry.uri);
      const added: RecentEntry = {
        kind: entry.type,
        uri: entry.uri,
        scheme,
        authority,
        path,
        label: entry.label,
      };
      held = [added, ...held.filter(each => each.uri !== entry.uri)];
      return Promise.resolve();
    },
    remove: uri => {
      calls.push({method: 'remove', uri});
      held = held.filter(each => each.uri !== uri);
      return Promise.resolve();
    },
  };
  return {list, calls};
}
