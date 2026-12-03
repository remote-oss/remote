import {deepStrictEqual} from 'node:assert';
import {outputChannel, type LogChannel} from '../../src/output.ts';

describe('the output channel of Remote - Tunnels (tunnels.package)', () => {
  it('creates the channel on the first look, named Remote - Tunnels, and returns the same one after', () => {
    const created: string[] = [];
    let channel: LogChannel | undefined;
    const look = outputChannel(name => {
      created.push(name);
      channel ??= {appendLine: () => undefined};
      return channel;
    });
    const first = look();
    const second = look();
    deepStrictEqual(
      [created, first === second],
      [['Remote - Tunnels'], [true]],
    );
  });
});
