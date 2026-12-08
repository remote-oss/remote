import {deepStrictEqual} from 'node:assert';
import path from 'node:path';
import {writeAttachConfiguration} from '../../src/attach/config-writer.ts';
import {fakePortsOf} from './configuration-edit.fixture.ts';

const STORAGE = '/store';

/** A file below the storage folder, as the client's path module writes it. */
function stored(...segments: string[]): string {
  return path.join(STORAGE, ...segments);
}

/** Editor ports whose disk holds `files`, with `tabs` open as documents, recording what is written. */
function portsOf(
  files: Record<string, string>,
  tabs: Record<string, string> = {},
): ReturnType<typeof fakePortsOf> {
  return fakePortsOf({
    files,
    tabs: Object.fromEntries(
      Object.entries(tabs).map(([file, text]) => [file, {text, dirty: false}]),
    ),
  });
}

/** The change the rows make: the text, trimmed, with an exclamation mark. */
function trimmedBang(current: string): string {
  return `${current.trim()}!`;
}

describe('the attach file writer (card containers-206, brief-attach §5)', () => {
  it('F-0809 (c206-writer-files): the image’s file and the name’s file are written below the storage through the seam, the image’s with its reference encoded', async () => {
    const image = portsOf({});
    const name = portsOf({});
    const results = [
      await writeAttachConfiguration(
        STORAGE,
        {image: 'ghcr.io/o/i:1'},
        trimmedBang,
        image.ports,
        'diskUnlessOpen',
      ),
      await writeAttachConfiguration(
        STORAGE,
        {name: 'web'},
        trimmedBang,
        name.ports,
        'diskUnlessOpen',
      ),
    ];
    deepStrictEqual(
      [results, image.calls, name.calls],
      [
        [
          {kind: 'written', durable: true},
          {kind: 'written', durable: true},
        ],
        [
          `write ${stored('imageConfigs', '.u1.tmp')} "{}!"`,
          `rename ${stored('imageConfigs', '.u1.tmp')} ${stored('imageConfigs', 'ghcr.io%2fo%2fi%3a1.json')}`,
        ],
        [
          `write ${stored('nameConfigs', '.u1.tmp')} "{}!"`,
          `rename ${stored('nameConfigs', '.u1.tmp')} ${stored('nameConfigs', 'web.json')}`,
        ],
      ],
    );
  });

  it('F-0809 (c206-writer-existing): a file that exists is changed from its text, and an empty one starts from {}', async () => {
    const existing = portsOf({
      [stored('nameConfigs', 'web.json')]: '{"a": 1}\n',
    });
    const empty = portsOf({[stored('nameConfigs', 'web.json')]: '  \n'});
    await writeAttachConfiguration(
      STORAGE,
      {name: 'web'},
      trimmedBang,
      existing.ports,
      'diskUnlessOpen',
    );
    await writeAttachConfiguration(
      STORAGE,
      {name: 'web'},
      trimmedBang,
      empty.ports,
      'diskUnlessOpen',
    );
    deepStrictEqual(
      [existing.calls[1], empty.calls[1]],
      [
        `write ${stored('nameConfigs', '.u1.tmp')} "{\\"a\\": 1}!"`,
        `write ${stored('nameConfigs', '.u1.tmp')} "{}!"`,
      ],
    );
  });

  it('F-0809 (c206-writer-open): an attach file a editorTab holds is edited in the buffer, not written', async () => {
    const scene = portsOf(
      {[stored('nameConfigs', 'web.json')]: '{"a": 1}'},
      {[stored('nameConfigs', 'web.json')]: '{"a": 2}'},
    );
    const result = await writeAttachConfiguration(
      STORAGE,
      {name: 'web'},
      trimmedBang,
      scene.ports,
      'diskUnlessOpen',
    );
    deepStrictEqual(
      [result, scene.calls],
      [
        {kind: 'inBuffer', durable: false},
        [`edit ${stored('nameConfigs', 'web.json')} "{\\"a\\": 2}!"`],
      ],
    );
  });

  it('F-0809 (c206-writer-bad-name): a name that is empty, a dot, a path, an absolute path or an encoded slash is refused, whichever kind of file, and nothing is written', async () => {
    const refusedNames = [
      '',
      '.',
      '..',
      '../x',
      'a/b',
      '/etc/passwd',
      'a\\b',
      'x%2fy',
      'x%2Fy',
      'a\0b',
      'a:b',
      'web:stream',
    ];
    const outcomes: unknown[] = [];
    const logs: string[] = [];
    for (const name of refusedNames) {
      const scene = portsOf({});
      outcomes.push(
        await writeAttachConfiguration(
          STORAGE,
          {name},
          trimmedBang,
          scene.ports,
          'diskUnlessOpen',
        ),
      );
      logs.push(...scene.calls);
    }
    const imageScene = portsOf({});
    for (const image of ['', '.', '..', 'x%2fy']) {
      outcomes.push(
        await writeAttachConfiguration(
          STORAGE,
          {image},
          trimmedBang,
          imageScene.ports,
          'diskUnlessOpen',
        ),
      );
    }
    deepStrictEqual(
      [outcomes, logs, imageScene.calls],
      [
        Array<unknown>(refusedNames.length + 4).fill({
          kind: 'refused',
          reason: 'badName',
        }),
        [],
        [],
      ],
    );
  });

  it('card #4496: the policy given is the one applied: a tab holding the file unchanged is saved under diskOrSaveUnlessDirty and left unsaved under diskUnlessOpen', async () => {
    const file = stored('nameConfigs', 'web.json');
    const saving = portsOf({[file]: '{}'}, {[file]: '{}'});
    const leaving = portsOf({[file]: '{}'}, {[file]: '{}'});
    const results = [
      await writeAttachConfiguration(
        STORAGE,
        {name: 'web'},
        trimmedBang,
        saving.ports,
        'diskOrSaveUnlessDirty',
      ),
      await writeAttachConfiguration(
        STORAGE,
        {name: 'web'},
        trimmedBang,
        leaving.ports,
        'diskUnlessOpen',
      ),
    ];
    deepStrictEqual(results, [
      {kind: 'saved', durable: true},
      {kind: 'inBuffer', durable: false},
    ]);
  });
});
