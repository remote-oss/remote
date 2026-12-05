import {deepStrictEqual} from 'node:assert';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {warnWindowsBundledClient} from '../../src/connect/windows-client-notice.ts';
import type {NoticePort} from '../../src/surfaces/notice.ts';

const MESSAGE =
  'Failed to find a non-Windows SSH installed. Password prompts may not be displayed properly! Disable `remote.SSH.useLocalServer` if needed.';

const BUTTON = "Don't Show Again";

/** Waits until the pending promise callbacks have run. */
function settled(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve));
}

/** One run of the warning: what the notice showed, what was written, and what was logged. */
async function warned(
  answer: Promise<string | undefined>,
  write: () => Promise<void> = () => Promise.resolve(),
): Promise<{
  shown: Array<[string, readonly string[]]>;
  written: Array<[string, unknown]>;
  logged: string[];
}> {
  const shown: Array<[string, readonly string[]]> = [];
  const written: Array<[string, unknown]> = [];
  const sink = new MemorySink();
  const notice: NoticePort = {
    showInformation: () => Promise.resolve(undefined),
    showWarning: (message, buttons) => {
      shown.push([message, buttons]);
      return answer;
    },
    showError: () => Promise.resolve(undefined),
  };
  warnWindowsBundledClient({
    notice,
    writeUserSetting: (settingId, value) => {
      written.push([settingId, value]);
      return write();
    },
    translate: template => template,
    logger: createLogger(sink, {minimumLevel: () => 'info'}),
  });
  await settled();
  return {shown, written, logged: sink.lines.map(line => line.message)};
}

describe('the warning about the Windows-bundled ssh client (card #4300)', () => {
  it('F-2101.AC-22: it is a warning with the text of S074 and the one button of S039', async () => {
    const {shown} = await warned(Promise.resolve(undefined));
    deepStrictEqual(shown, [[MESSAGE, [BUTTON]]]);
  });

  it('F-2101.AC-22: the log says the warning is shown, so a missing toast can be told from a missing call', async () => {
    const {logged} = await warned(Promise.resolve(undefined));
    deepStrictEqual(logged, ['the Windows ssh client warning is shown']);
  });

  it('F-2101.AC-24: the button writes true to remote.SSH.suppressWindowsSshWarning in the user settings', async () => {
    const {written} = await warned(Promise.resolve(BUTTON));
    deepStrictEqual(written, [['remote.SSH.suppressWindowsSshWarning', true]]);
  });

  it('F-2101.AC-24: closing the warning writes nothing, so it returns at the next lookup', async () => {
    const {written} = await warned(Promise.resolve(undefined));
    deepStrictEqual(written, []);
  });

  it('F-2101.AC-22: a notice that fails is logged and never thrown', async () => {
    const {logged} = await warned(Promise.reject(new Error('no window')));
    deepStrictEqual(logged, [
      'the Windows ssh client warning is shown',
      'the Windows ssh client warning did not work: no window',
    ]);
  });

  it('F-2101.AC-24: a write that fails is logged and never thrown', async () => {
    const {logged} = await warned(Promise.resolve(BUTTON), () =>
      Promise.reject(new Error('read-only')),
    );
    deepStrictEqual(logged, [
      'the Windows ssh client warning is shown',
      'the Windows ssh client warning did not work: read-only',
    ]);
  });
});
