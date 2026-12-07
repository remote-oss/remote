import {deepStrictEqual} from 'node:assert';
import type {RecentEntry} from '../../src/index.ts';
import {
  parsedAddress,
  recordingRecentList,
} from '../../src/testing/recent-list-fake.ts';

/** A folder entry of the recent list, with the address `uri` and no label. */
function folderEntry(uri: string): RecentEntry {
  const {scheme, authority, path} = parsedAddress(uri);
  return {kind: 'folder', uri, scheme, authority, path, label: undefined};
}

describe('the recording recent list', () => {
  it('shows an added entry first and replaces the entry that has its address', async () => {
    const {list} = recordingRecentList([
      folderEntry('file:///a'),
      folderEntry('file:///b'),
    ]);
    await list.addEntry({
      type: 'folder',
      uri: 'file:///b',
      remoteAuthority: '',
      label: 'b!',
    });
    await list.addEntry({
      type: 'workspace',
      uri: 'vscode-remote://wsl+U/w%20x.code-workspace',
      remoteAuthority: 'wsl+U',
      label: 'w',
    });
    deepStrictEqual(
      (await list.entries()).map(entry => [
        entry.kind,
        entry.uri,
        entry.scheme,
        entry.authority,
        entry.path,
        entry.label,
      ]),
      [
        [
          'workspace',
          'vscode-remote://wsl+U/w%20x.code-workspace',
          'vscode-remote',
          'wsl+U',
          '/w x.code-workspace',
          'w',
        ],
        ['folder', 'file:///b', 'file', '', '/b', 'b!'],
        ['folder', 'file:///a', 'file', '', '/a', undefined],
      ],
    );
  });

  it('removes the entry that has the address, and does nothing for an address it does not hold', async () => {
    const {list} = recordingRecentList([folderEntry('file:///a')]);
    await list.remove('file:///absent');
    const afterAbsent = (await list.entries()).map(entry => entry.uri);
    await list.remove('file:///a');
    deepStrictEqual(
      [afterAbsent, (await list.entries()).map(entry => entry.uri)],
      [['file:///a'], []],
    );
  });

  it('records the calls in order with their arguments', async () => {
    const {list, calls} = recordingRecentList([]);
    const entry = {
      type: 'folder' as const,
      uri: 'file:///a',
      remoteAuthority: '',
      label: 'a',
    };
    await list.entries();
    await list.addEntry(entry);
    await list.remove('file:///a');
    deepStrictEqual(calls, [
      {method: 'entries'},
      {method: 'addEntry', entry},
      {method: 'remove', uri: 'file:///a'},
    ]);
  });
});
