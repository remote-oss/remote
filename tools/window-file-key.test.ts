import {deepStrictEqual} from 'node:assert';
import {createHash} from 'node:crypto';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {windowNames} from '../tests/acceptance/windows/harness.ts';
import {TemporaryWorkspace} from './temporary-workspace.ts';
import {windowFileKey} from './window-file-key.ts';

/**
 * Whether `key` holds a character a Windows file name refuses: `"`, `*`, `/`, `:`, `<`, `>`, `?`, `\\`, `|` or a
 * control character.
 */
function holdsRefused(key: string): boolean {
  for (const character of key) {
    if (
      (character.codePointAt(0) ?? 0) < 0x20 ||
      '"*/:<>?\\|'.includes(character)
    ) {
      return true;
    }
  }
  return false;
}

/** The first 16 hex digits of the SHA-256 of `name`. */
function hashOf(name: string): string {
  return createHash('sha256').update(name, 'utf8').digest('hex').slice(0, 16);
}

describe('the key a launch names its per-window files by (card #3053)', () => {
  it('a name of at most 200 bytes is its own key', () => {
    deepStrictEqual(
      [windowFileKey('w1'), windowFileKey('a'.repeat(200))],
      ['w1', 'a'.repeat(200)],
    );
  });

  it('a name of 201 bytes is its first 180 bytes, a mark and the name hash, of 197 bytes', () => {
    const name = 'a'.repeat(201);
    const key = windowFileKey(name);
    deepStrictEqual(
      [
        Buffer.byteLength(key, 'utf8'),
        key === `${'a'.repeat(180)}~${hashOf(name)}`,
      ],
      [197, true],
    );
  });

  it('a 300-character name gives a key of at most 197 bytes', () => {
    const name = 'x'.repeat(300);
    deepStrictEqual(
      Buffer.byteLength(windowFileKey(name), 'utf8') <= 197,
      true,
    );
  });

  it('two long names with the same first 180 bytes give different keys', () => {
    const first = `${'b'.repeat(180)}1${'c'.repeat(20)}`;
    const second = `${'b'.repeat(180)}2${'d'.repeat(20)}`;
    const keys = [windowFileKey(first), windowFileKey(second)];
    deepStrictEqual(
      [
        keys[0] === keys[1],
        keys.every(key => Buffer.byteLength(key, 'utf8') <= 197),
      ],
      [false, true],
    );
  });

  it('a multi-byte name is cut on a character boundary, and at the boundary it stays its own key', () => {
    // 'é' is 2 bytes, so 180 bytes fall inside the 90th 'é' of this name: the prefix is 'a' and 89 of them, 179 bytes.
    deepStrictEqual(
      [windowFileKey('é'.repeat(100)), windowFileKey(`a${'é'.repeat(100)}`)],
      ['é'.repeat(100), `a${'é'.repeat(89)}~d47b400859695062`],
    );
  });
  it('#5328: a name holding a character a Windows file name refuses is a key with each such character as _, a mark and the name hash', () => {
    const name = '${containerEnv:M}';
    deepStrictEqual(windowFileKey(name), `\${containerEnv_M}~${hashOf(name)}`);
  });

  it('#5328: each of " * / : < > ? \\ | and the control characters makes a key, no key holds one, and two names that differ in one have two keys', () => {
    const names = [
      'a"b',
      'a*b',
      'a/b',
      'a:b',
      'a<b',
      'a>b',
      'a?b',
      'a\\b',
      'a|b',
      'a\u0000b',
      'a\tb',
      'a\u001fb',
    ];
    const keys = names.map(windowFileKey);
    deepStrictEqual(
      {
        keys: keys.map(
          (key, index) => key === `a_b~${hashOf(names[index] ?? '')}`,
        ),
        holding: keys.filter(holdsRefused),
        distinct: new Set(keys).size,
      },
      {
        keys: names.map(() => true),
        holding: [],
        distinct: names.length,
      },
    );
  });

  it('#5328: a name of the other punctuation, a space, a dot and a letter beyond ASCII is its own key', () => {
    const name = " %{}$!#&'()+,;=@[]^`~é. ";
    deepStrictEqual(windowFileKey(name), name);
  });

  it('#5328: a long name holding a refused character is cut after the character is replaced, at 197 bytes', () => {
    const name = `${':'.repeat(150)}${'z'.repeat(100)}`;
    deepStrictEqual(
      windowFileKey(name),
      `${'_'.repeat(150)}${'z'.repeat(30)}~${hashOf(name)}`,
    );
  });
});

describe('the windows read back from per-window files named by their key (card #3053)', () => {
  let workspace: TemporaryWorkspace;
  let before: string | undefined;

  beforeEach(() => {
    workspace = new TemporaryWorkspace('window-names');
    before = process.env.REMOTE_OSS_ACCEPTANCE_WINDOWS;
    process.env.REMOTE_OSS_ACCEPTANCE_WINDOWS = path.join(
      workspace.root,
      'agent',
      'pids',
    );
  });

  afterEach(() => {
    if (before === undefined) {
      delete process.env.REMOTE_OSS_ACCEPTANCE_WINDOWS;
    } else {
      process.env.REMOTE_OSS_ACCEPTANCE_WINDOWS = before;
    }
    workspace.remove();
  });

  it('a window of a long name is its full name, read from the file beside its key, and a short one is its name', () => {
    const longName = 'w'.repeat(300);
    const key = `${'w'.repeat(180)}~67460a0f88beb83d`;
    mkdirSync(path.join(workspace.root, 'agent'), {recursive: true});
    for (const file of [`${key}.events.jsonl`, 'short.events.jsonl']) {
      writeFileSync(path.join(workspace.root, 'agent', file), '');
    }
    writeFileSync(path.join(workspace.root, 'agent', `${key}.name`), longName);
    deepStrictEqual(windowNames().sort(), ['short', longName]);
  });

  it('#5328: a window whose name Windows refuses is its full name, read from the file beside its key', () => {
    const name = '${containerEnv:M}';
    const key = windowFileKey(name);
    mkdirSync(path.join(workspace.root, 'agent'), {recursive: true});
    writeFileSync(
      path.join(workspace.root, 'agent', `${key}.events.jsonl`),
      '',
    );
    writeFileSync(path.join(workspace.root, 'agent', `${key}.name`), name);
    deepStrictEqual(windowNames(), [name]);
  });
});
