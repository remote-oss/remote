import {deepStrictEqual} from 'node:assert';
import path from 'node:path';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {writeBackOf} from '../../src/attach/write-back.ts';
import {fakePortsOf} from './configuration-edit.fixture.ts';

const STORAGE = '/storage';
const NAME_FILE = path.join(STORAGE, 'nameConfigs', 'web.json');
const IMAGE_FILE = path.join(STORAGE, 'imageConfigs', 'alpine%3alatest.json');
const CONTAINER = {image: 'alpine:latest', name: 'web'};

/**
 * Write-back over a profile that keeps what is written: the files by path, the lines the sink got, and the editor's
 * calls; `tabs` are the documents editor tabs hold.
 */
function profileOf(
  files: Record<string, string> = {},
  tabs: Record<string, {text: string; dirty: boolean}> = {},
): {
  files: Record<string, string>;
  writes: ReturnType<typeof writeBackOf>;
  lines: MemorySink;
  calls: string[];
} {
  const held = {...files};
  const {ports, calls} = fakePortsOf({files: held, tabs});
  const pending = new Map<string, string>();
  const sink = new MemorySink();
  return {
    files: held,
    lines: sink,
    calls,
    writes: writeBackOf({
      storage: STORAGE,
      exists: file => Promise.resolve(file in held),
      edit: {
        ...ports,
        fileSystem: {
          ...ports.fileSystem,
          writeFile: (uri, text) => {
            pending.set(uri.fsPath, text);
            return Promise.resolve();
          },
          rename: (from, target) => {
            held[target.fsPath] = pending.get(from.fsPath) ?? '';
            pending.delete(from.fsPath);
            return Promise.resolve();
          },
        },
      },
      logger: createLogger(sink, {minimumLevel: () => 'info'}),
    }),
  };
}

describe('what an attached window writes into its attach file (card #3829, F-0602 BR-7, BR-8, BR-12)', () => {
  it('F-0602 AC-13, BR-8 (c3829-folder-made): a folder opened with no file made the image file with the folder, and the same folder again writes nothing', async () => {
    const {files, writes} = profileOf();
    const first = await writes.folder(CONTAINER, '/tmp');
    const second = await writes.folder(CONTAINER, '/tmp');
    deepStrictEqual(
      [first, second, JSON.parse(files[IMAGE_FILE] ?? 'null')],
      ['written', 'unchanged', {workspaceFolder: '/tmp'}],
    );
  });

  it('F-0602 AC-13, AC-14, BR-17 (c3829-folder-replaced): a folder replaces the earlier one, and the comments, the other keys and their order stay', async () => {
    const {files, writes} = profileOf({
      [IMAGE_FILE]:
        '{\n  // where to start\n  "workspaceFolder": "/root",\n  "remoteUser": "root", /* kept */\n  "forwardPorts": [3000]\n}\n',
    });
    await writes.folder(CONTAINER, '/tmp');
    deepStrictEqual(
      files[IMAGE_FILE],
      '{\n  // where to start\n  "workspaceFolder": "/tmp",\n  "remoteUser": "root", /* kept */\n  "forwardPorts": [3000]\n}\n',
    );
  });

  it('F-0602 BR-1, BR-6, Q-1 (c3829-name-midway): a write goes to the name file once it exists, decided at the time of the write, and the image file is left as it was', async () => {
    const {files, writes} = profileOf({[IMAGE_FILE]: '{"remoteUser": "a"}'});
    await writes.folder(CONTAINER, '/one');
    files[NAME_FILE] = '{\n}';
    await writes.folder(CONTAINER, '/two');
    deepStrictEqual(
      [JSON.parse(files[IMAGE_FILE] ?? ''), JSON.parse(files[NAME_FILE] ?? '')],
      [{remoteUser: 'a', workspaceFolder: '/one'}, {workspaceFolder: '/two'}],
    );
  });

  it('F-0602 AC-15, BR-12 (c3829-settings): the settings saved are copied whole into the file, and a key saved away is removed from it; the other keys stay', async () => {
    const {files, writes} = profileOf({
      [IMAGE_FILE]: '{"remoteUser": "root", "settings": {"old": 1}}',
    });
    await writes.settings(CONTAINER, '{"editor.fontSize": 14, "a.b": true}');
    const both = JSON.parse(files[IMAGE_FILE] ?? '') as unknown;
    await writes.settings(CONTAINER, '// only one\n{"editor.fontSize": 14}');
    deepStrictEqual(
      [both, JSON.parse(files[IMAGE_FILE] ?? '')],
      [
        {
          remoteUser: 'root',
          settings: {'editor.fontSize': 14, 'a.b': true},
        },
        {remoteUser: 'root', settings: {'editor.fontSize': 14}},
      ],
    );
  });

  it('F-0602 BR-12 (c3829-settings-same): the same settings written twice change nothing, and a text with no object is refused with a line in the log', async () => {
    const {files, writes, lines} = profileOf();
    await writes.settings(CONTAINER, '{"a.b": 1}');
    const before = files[IMAGE_FILE];
    const again = await writes.settings(CONTAINER, '{"a.b": 1}');
    const broken = await writes.settings(CONTAINER, '[1');
    deepStrictEqual(
      [again, broken, files[IMAGE_FILE] === before, lines.lines.length],
      ['unchanged', 'failed', true, 1],
    );
  });

  it('F-0602 7.E2 (c3829-not-object): an attach file that holds no JSON object is refused, not overwritten, and the refusal is a line in the log', async () => {
    const {files, writes, lines} = profileOf({[IMAGE_FILE]: '[1, 2]'});
    const outcome = await writes.folder(CONTAINER, '/tmp');
    deepStrictEqual(
      [outcome, files[IMAGE_FILE], lines.lines.length],
      ['refused', '[1, 2]', 1],
    );
  });

  it('F-0602 BR-7 (c3829-order): writes asked for one after the other are applied in that order, so the last folder is the one kept', async () => {
    const {files, writes} = profileOf();
    await Promise.all(
      ['/a', '/b', '/c'].map(folder => writes.folder(CONTAINER, folder)),
    );
    deepStrictEqual(JSON.parse(files[IMAGE_FILE] ?? ''), {
      workspaceFolder: '/c',
    });
  });

  it('F-0602 AC-45 (card #4496): settings saved while a tab holds the name file unchanged go through the tab and are saved', async () => {
    const {calls, writes} = profileOf(
      {[NAME_FILE]: '{\n}'},
      {[NAME_FILE]: {text: '{\n}', dirty: false}},
    );
    const outcome = await writes.settings(CONTAINER, '{"editor.fontSize": 17}');
    deepStrictEqual(
      [outcome, calls.filter(call => /^(edit|save|write)/.test(call))],
      [
        'written',
        [
          `edit ${NAME_FILE} ${JSON.stringify('{\n  "settings": {\n    "editor.fontSize": 17\n  }\n}')}`,
          `save ${NAME_FILE}`,
        ],
      ],
    );
  });

  it("F-0602 AC-45 (card #4496): settings saved while a tab holds the user's unsaved changes to the name file wait in the tab, unsaved, with a warning", async () => {
    const {calls, lines, writes} = profileOf(
      {[NAME_FILE]: '{\n}'},
      {[NAME_FILE]: {text: '{\n}', dirty: true}},
    );
    const outcome = await writes.settings(CONTAINER, '{"editor.fontSize": 17}');
    deepStrictEqual(
      [
        outcome,
        calls.some(call => call.startsWith('save')),
        lines.lines.map(line => `${line.level} ${line.message}`),
      ],
      [
        'pending',
        false,
        [`warn the settings of ${NAME_FILE} is in its open editor, unsaved`],
      ],
    );
  });

  it('F-0602 BR-8 (card #4496): a folder written while a tab holds the name file unchanged is saved too', async () => {
    const {calls, writes} = profileOf(
      {[NAME_FILE]: '{\n}'},
      {[NAME_FILE]: {text: '{\n}', dirty: false}},
    );
    const outcome = await writes.folder(CONTAINER, '/work');
    deepStrictEqual(
      [outcome, calls.filter(call => call.startsWith('save'))],
      ['written', [`save ${NAME_FILE}`]],
    );
  });
});
