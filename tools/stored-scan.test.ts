import {deepStrictEqual, throws} from 'node:assert';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {scanStored} from '../tests/acceptance/ssh-agents/stored-scan.ts';
import {makeUnreadable} from '../tests/acceptance/windows/unreadable.ts';

/** A scratch folder, removed when `body` ends. */
function inScratch(body: (folder: string) => void): void {
  const folder = mkdtempSync(path.join(tmpdir(), 'stored-scan-'));
  try {
    body(folder);
  } finally {
    rmSync(folder, {recursive: true, force: true});
  }
}

/** Skips the row of `context` for a superuser, who reads any file and lists any folder whatever its mode. */
function skipForSuperuser(context: Mocha.Context): void {
  if (process.getuid?.() === 0) {
    context.skip();
  }
}

describe('the scan of the files an extension stores (card #3109)', () => {
  it('#3109: a file in a folder of the folder is read and reported, which a scan that read the entries as files would miss', () => {
    inScratch(folder => {
      mkdirSync(path.join(folder, 'history'));
      writeFileSync(path.join(folder, 'history', 'entries.json'), 'host-a');
      writeFileSync(path.join(folder, 'other.json'), 'nothing');
      deepStrictEqual(
        {
          ...scanStored(folder, ['host-a']),
          read: scanStored(folder, ['host-a']).read.toSorted(),
        },
        {
          read: [path.join('history', 'entries.json'), 'other.json'],
          holding: [path.join('history', 'entries.json')],
        },
      );
    });
  });

  it('#3109: a folder that holds only folders and files without the text reports none and says how many it read', () => {
    inScratch(folder => {
      mkdirSync(path.join(folder, 'empty'));
      writeFileSync(path.join(folder, 'one'), 'x');
      deepStrictEqual(scanStored(folder, ['host-a']), {
        read: ['one'],
        holding: [],
      });
    });
  });

  it('#3109: a folder that is not there holds nothing', () => {
    deepStrictEqual(scanStored('/nonexistent/stored-scan-folder', ['host-a']), {
      read: [],
      holding: [],
    });
  });

  it('#3109: a file that cannot be read fails the scan with its path, instead of passing as nothing found', function () {
    skipForSuperuser(this);
    inScratch(folder => {
      const file = path.join(folder, 'locked');
      writeFileSync(file, 'host-a');
      const restore = makeUnreadable(file);
      try {
        throws(
          () => scanStored(folder, ['host-a']),
          (caught: Error) => caught.message.includes(file),
        );
      } finally {
        restore();
      }
    });
  });

  it('#3109: a folder that cannot be listed fails the scan with its path, instead of passing as no folder', function () {
    skipForSuperuser(this);
    inScratch(folder => {
      const locked = path.join(folder, 'locked');
      mkdirSync(locked);
      const restore = makeUnreadable(locked);
      try {
        throws(
          () => scanStored(locked, ['host-a']),
          (caught: Error) => caught.message.includes(locked),
        );
      } finally {
        restore();
      }
    });
  });

  it('#3257: a file that names only the host, or only its fingerprint, is not found by the host key, and a file that holds the key is', () => {
    inScratch(folder => {
      writeFileSync(path.join(folder, 'hint.json'), '{"host":"127.0.0.1"}');
      writeFileSync(
        path.join(folder, 'prompt'),
        'key fingerprint is SHA256:abcdef',
      );
      writeFileSync(
        path.join(folder, 'known'),
        '[127.0.0.1]:22 ssh-ed25519 AAAAkey',
      );
      deepStrictEqual(scanStored(folder, ['AAAAkey']).holding, ['known']);
    });
  });
});
