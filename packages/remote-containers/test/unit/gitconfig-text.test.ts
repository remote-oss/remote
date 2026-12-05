import {deepStrictEqual} from 'node:assert';
import {
  allowListTarget,
  withoutCoreEditor,
} from '../../src/personalization/gitconfig-text.ts';

describe('the main file on its way into the container (card containers-181, F-1001)', () => {
  it('F-1001 BR-12 (c181-copy-part): the core.editor key goes, and a core section that held only it goes with its header', () => {
    deepStrictEqual(
      withoutCoreEditor(
        '[user]\n\tname = A\n[core]\n\teditor = vim\n[alias]\n\tco = checkout\n',
      ),
      '[user]\n\tname = A\n[alias]\n\tco = checkout\n',
    );
  });

  it('F-1001 AC-31 (c181-copy-part): a core section with other keys keeps them, and the host-path keys stay verbatim', () => {
    const keys = [
      'sequence.editor',
      'gpg.program',
      'core.pager',
      'core.excludesFile',
      'core.hooksPath',
      'commit.template',
      'safe.directory',
      'http.sslCAInfo',
    ];
    const text = `[core]\n\tpager = less\n\teditor = vim\n\texcludesFile = ~/.ignore\n\thooksPath = /h\n[sequence]\n\teditor = ed\n[gpg]\n\tprogram = /usr/bin/gpg\n[commit]\n\ttemplate = /t\n[safe]\n\tdirectory = /d\n[http]\n\tsslCAInfo = /ca\n`;
    deepStrictEqual(
      [withoutCoreEditor(text), keys.length],
      [text.replace('\teditor = vim\n', ''), 8],
    );
  });

  it('F-1001 BR-12 (c181-copy-part): comments, blank lines, odd indentation and CRLF line ends stay byte for byte, and only the editor line goes', () => {
    const text =
      '# top\r\n[core]\r\n  ; note\r\n    editor=vim\r\n\r\n\tpager = less\r\n\r\n[user]\r\n\tname = A\r\n';
    deepStrictEqual(
      withoutCoreEditor(text),
      '# top\r\n[core]\r\n  ; note\r\n\r\n\tpager = less\r\n\r\n[user]\r\n\tname = A\r\n',
    );
  });

  it('F-1001 BR-12 (c181-copy-part): a key in any letter case, a section header in any letter case, several core sections, and a value that goes on over lines, are each handled', () => {
    deepStrictEqual(
      withoutCoreEditor(
        '[CORE]\n\tEditor = vim \\\n\t  -u NONE\n[core]\n\tautocrlf = false\n\teditor = ed\n[core]\n\teditor = nano\n',
      ),
      '[core]\n\tautocrlf = false\n',
    );
  });

  it('F-1001 BR-12 (c181-copy-part): an editor key in another section, a subsection named core, a key that only starts with editor, and a file without a last line end are kept', () => {
    const text =
      '[sequence]\n\teditor = ed\n[core "x"]\n\teditor = vim\n[core]\n\teditorial = yes';
    deepStrictEqual(withoutCoreEditor(text), text);
  });

  it('F-1001 BR-12 (c181-copy-part): a core section left with only a comment loses its header and keeps the comment, and a file with no core editor is returned as it is', () => {
    deepStrictEqual(
      [
        withoutCoreEditor('[core]\n\t# why\n\teditor = vim\n'),
        withoutCoreEditor('[user]\n\tname = A\n'),
        withoutCoreEditor(''),
      ],
      ['\t# why\n', '[user]\n\tname = A\n', ''],
    );
  });

  it('F-1001 BR-12 (c181-copy-part): a key on the header line is recognized: the line becomes the bare header, and the section goes when no key is left', () => {
    deepStrictEqual(
      [
        withoutCoreEditor('[core] editor = vim\n[user]\n\tname = A\n'),
        withoutCoreEditor('[Core]\teditor = vim\r\n\tpager = less\r\n'),
        withoutCoreEditor('[core] editor = vi\\\n m\n[user]\n\tname = A\n'),
        withoutCoreEditor('[core] pager = less\n\teditor = vim\n'),
        withoutCoreEditor('[core] # note\n\teditor = vim\n'),
        withoutCoreEditor('[core] editor = vim'),
      ],
      [
        '[user]\n\tname = A\n',
        '[Core]\r\n\tpager = less\r\n',
        '[user]\n\tname = A\n',
        '[core] pager = less\n',
        '',
        '',
      ],
    );
  });

  it('F-1001 BR-12 (c181-copy-part): an editor key in the last line without a line end goes, and the section with it', () => {
    deepStrictEqual(
      withoutCoreEditor('[user]\n\tname = A\n[core]\n\teditor = vim'),
      '[user]\n\tname = A\n',
    );
  });
});

describe('where the allow-list file goes in the container (card containers-181, F-1001 6.12)', () => {
  const POSIX = {
    hostHome: '/home/me',
    remoteHome: '/home/vscode',
    windows: false,
  };

  it('F-1001 AC-22 (c181-copy-part): a file under the host home goes to the same place under the remote home', () => {
    deepStrictEqual(
      [
        allowListTarget({...POSIX, hostFile: '/home/me/.ssh/allowed_signers'}),
        allowListTarget({...POSIX, hostFile: '/home/me/r5/allowed_signers'}),
      ],
      ['/home/vscode/.ssh/allowed_signers', '/home/vscode/r5/allowed_signers'],
    );
  });

  it('F-1001 6.12 (c181-copy-part): a file outside the host home climbs out of the remote home, and the steps above / stop there', () => {
    deepStrictEqual(
      [
        allowListTarget({
          ...POSIX,
          hostFile: '/workspaces/F-1001/signers/allowed_signers',
        }),
        allowListTarget({
          hostHome: '/a/b/c/d',
          remoteHome: '/home/vscode',
          windows: false,
          hostFile: '/x/allowed_signers',
        }),
        allowListTarget({
          hostHome: '/a/b/c/d/e/f/g',
          remoteHome: '/home/vscode',
          windows: false,
          hostFile: '/allowed_signers',
        }),
      ],
      [
        '/workspaces/F-1001/signers/allowed_signers',
        '/x/allowed_signers',
        '/allowed_signers',
      ],
    );
  });

  it('F-1001 AC-25 (c181-copy-part): a Windows host path under the profile maps with its separators turned, and one on another drive has no target', () => {
    const windows = {
      hostHome: 'C:\\Users\\me',
      remoteHome: '/home/vscode',
      windows: true,
    };
    deepStrictEqual(
      [
        allowListTarget({
          ...windows,
          hostFile: 'C:\\Users\\me\\.ssh\\allowed_signers',
        }),
        allowListTarget({...windows, hostFile: 'D:\\keys\\allowed_signers'}),
      ],
      ['/home/vscode/.ssh/allowed_signers', undefined],
    );
  });
});
