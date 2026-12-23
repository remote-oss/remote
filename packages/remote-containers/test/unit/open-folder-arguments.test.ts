import {deepStrictEqual} from 'node:assert';
import {folderArgumentsOf} from '../../src/open/open-folder-arguments.ts';

describe('the arguments of Open Folder in Container (card #5718, F-0109 6.7)', () => {
  it('F-0109 AC-36: an editor URI names its file system path and scheme, an object its path on this machine, and anything else no folder', () => {
    deepStrictEqual(
      [
        {scheme: 'file', fsPath: '/a', path: '/a'},
        {scheme: 'vscode-remote', fsPath: '/b'},
        {path: '/c'},
        {path: 5},
        {scheme: 'file'},
        'text',
        null,
        undefined,
      ].map(given => folderArgumentsOf(given, undefined).folder),
      [
        {scheme: 'file', fsPath: '/a'},
        {scheme: 'vscode-remote', fsPath: '/b'},
        {scheme: 'file', fsPath: '/c'},
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      ],
    );
  });

  it('F-0109 AC-31: forceReuseWindow wins over forceNewWindow in either place, and the options of an editor URI are only the second argument’s', () => {
    deepStrictEqual(
      [
        folderArgumentsOf({path: '/a'}, {forceNewWindow: true}),
        folderArgumentsOf({path: '/a', forceNewWindow: true}, undefined),
        folderArgumentsOf(
          {path: '/a', forceNewWindow: true},
          {forceReuseWindow: true},
        ),
        folderArgumentsOf(
          {scheme: 'file', fsPath: '/a', forceNewWindow: true},
          {},
        ),
        folderArgumentsOf(undefined, {forceNewWindow: 'yes', noRecentEntry: 1}),
      ].map(({options}) => options),
      [
        {target: 'new', noRecentEntry: false},
        {target: 'new', noRecentEntry: false},
        {target: 'current', noRecentEntry: false},
        {target: 'current', noRecentEntry: false},
        {target: 'current', noRecentEntry: false},
      ],
    );
  });

  it('F-0109 AC-31: noRecentEntry is read from the second argument and from the merged object', () => {
    deepStrictEqual(
      [
        folderArgumentsOf({path: '/a'}, {noRecentEntry: true}),
        folderArgumentsOf({path: '/a', noRecentEntry: true}, undefined),
        folderArgumentsOf({path: '/a'}, undefined),
      ].map(({options}) => options.noRecentEntry),
      [true, true, false],
    );
  });
});
