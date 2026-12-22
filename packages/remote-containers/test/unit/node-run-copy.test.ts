import {deepStrictEqual, rejects} from 'node:assert';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {nodeRunCopyPorts} from '../../src/attach/node-run-copy.ts';

describe('the file system of the attach run copies (card #4637)', () => {
  let root = '';

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'run-copy-'));
  });

  afterEach(() => {
    rmSync(root, {recursive: true, force: true});
  });

  function portsOf(folder: string) {
    return nodeRunCopyPorts(
      folder,
      createLogger(new MemorySink(), {minimumLevel: () => 'debug'}),
    );
  }

  it('#4637 (c4637-node-exclusive): creating a file where one is already fails with EEXIST and leaves it as it was', async () => {
    const ports = portsOf(root);
    const file = path.join(root, 'copy.json');
    await ports.createFile(file, 'first');
    const second = await ports
      .createFile(file, 'second')
      .catch((caught: unknown) => (caught as NodeJS.ErrnoException).code);
    deepStrictEqual([second, readFileSync(file, 'utf8')], ['EEXIST', 'first']);
  });

  it('#4637 (c4637-node-folders): a folder is made with its parents, and one that exists is kept', async () => {
    const ports = portsOf(root);
    const nested = path.join(root, 'a', 'b');
    await ports.makeFolder(nested);
    await ports.makeFolder(nested);
    writeFileSync(path.join(nested, 'kept.json'), '{}');
    await ports.makeFolder(nested);
    deepStrictEqual(await ports.listFiles(nested), ['kept.json']);
  });

  it('#4637 (c4637-node-remove): a file is removed', async () => {
    const ports = portsOf(root);
    const file = path.join(root, 'gone.json');
    writeFileSync(file, '{}');
    await ports.removeFile(file);
    deepStrictEqual(await ports.listFiles(root), []);
  });

  it('#4637 (c4637-node-missing-folder): the listing of a folder that does not exist is empty', async () => {
    deepStrictEqual(await portsOf(root).listFiles(path.join(root, 'none')), []);
  });

  it('#4637 (c4637-node-listing-error): a listing that fails for another cause fails', async () => {
    const file = path.join(root, 'plain.txt');
    writeFileSync(file, 'x');
    await rejects(portsOf(root).listFiles(file));
  });

  it('#4637 (c4637-node-changed): the time a file last changed follows utimes', async () => {
    const ports = portsOf(root);
    const file = path.join(root, 'old.json');
    writeFileSync(file, '{}');
    utimesSync(file, 1_000, 2_000);
    deepStrictEqual(await ports.changedAt(file), 2_000_000);
  });

  it('#4637 (c4637-node-unique): two names are different', () => {
    const ports = portsOf(root);
    deepStrictEqual(ports.unique() !== ports.unique(), true);
  });

  it('#4637 (c4637-node-now): now is the clock’s time', () => {
    const before = Date.now();
    const now = portsOf(root).now();
    deepStrictEqual(now >= before && now <= Date.now(), true);
  });

  it('#4637 (c4637-node-folder): the ports name the folder they were given', () => {
    mkdirSync(path.join(root, 'x'));
    deepStrictEqual(portsOf(path.join(root, 'x')).folder, path.join(root, 'x'));
  });
});
