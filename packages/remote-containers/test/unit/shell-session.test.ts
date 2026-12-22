import {deepStrictEqual} from 'node:assert';
import {openShell} from '../../src/diagnostics/shell-session.ts';
import {scriptedHost} from './test-connection.fixture.ts';

const NEVER = new AbortController().signal;

describe('a shell kept open on an engine host (F-1202)', () => {
  it('F-1202 BR-4: a shell that does not end when its input ends is killed once the close bound passes', async () => {
    const scripted = scriptedHost({kind: 'silent'});
    const session = await openShell(scripted.host, [], NEVER, {
      closeMilliseconds: 20,
    });
    await session.close();
    deepStrictEqual(scripted.killed, 1);
  });

  it('F-1202 BR-4: a shell that has already ended is not killed when it is closed', async () => {
    const scripted = scriptedHost({kind: 'ends', status: 0, stderr: ''});
    const session = await openShell(scripted.host, [], NEVER);
    await new Promise(resolve => setImmediate(resolve));
    await session.close();
    deepStrictEqual(scripted.killed, 0);
  });

  it('F-1202 BR-4: a shell that ends when its input ends is not killed', async () => {
    const scripted = scriptedHost({kind: 'answers'});
    const session = await openShell(scripted.host, [], NEVER);
    await session.close();
    deepStrictEqual(scripted.killed, 0);
  });
});
