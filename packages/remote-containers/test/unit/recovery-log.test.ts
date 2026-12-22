import {deepStrictEqual} from 'node:assert';
import {MemoryFiles} from 'lib-state/testing/memory-files';
import {
  leaveRecoveryLog,
  takeRecoveryLog,
} from '../../src/volumes/recovery-log.ts';
import {
  handoffFolderOf,
  recoveryLogHandoffsOn,
  writeRawHandoff,
} from './handoff-kinds.fixture.ts';

const LOG_FILE = '/logs/dev-containers-attempt-20261101T120000.log';

describe('the attempt log left for a Recovery Container window (card #5094, F-0410 AC-16)', () => {
  it('F-0410 AC-16: a left log is taken once for its volume, and its file is gone', async () => {
    const files = new MemoryFiles();
    const handoffs = recoveryLogHandoffsOn(files);
    await leaveRecoveryLog(handoffs, 'r-volume', LOG_FILE);
    deepStrictEqual(
      [
        takeRecoveryLog(handoffs, 'r-volume'),
        takeRecoveryLog(handoffs, 'r-volume'),
        files.names(handoffFolderOf('recovery-log')),
      ],
      [LOG_FILE, undefined, []],
    );
  });

  it("F-0410 AC-16: another volume's log is not taken", async () => {
    const handoffs = recoveryLogHandoffsOn(new MemoryFiles());
    await leaveRecoveryLog(handoffs, 'a-volume', LOG_FILE);
    deepStrictEqual(
      [
        takeRecoveryLog(handoffs, 'b-volume'),
        takeRecoveryLog(handoffs, 'a-volume'),
      ],
      [undefined, LOG_FILE],
    );
  });

  it('F-0410 AC-16: a log not taken within five minutes has expired', async () => {
    const files = new MemoryFiles();
    const handoffs = recoveryLogHandoffsOn(files);
    await leaveRecoveryLog(handoffs, 'r-volume', LOG_FILE);
    files.clock += 5 * 60 * 1000 + 1;
    deepStrictEqual(takeRecoveryLog(handoffs, 'r-volume'), undefined);
  });

  it('contracts: a file of another shape is dropped', () => {
    const files = new MemoryFiles();
    writeRawHandoff(
      files,
      'recovery-log',
      'r-volume',
      JSON.stringify({storedAt: 1000, value: {logFile: 3}}),
    );
    deepStrictEqual(
      takeRecoveryLog(recoveryLogHandoffsOn(files), 'r-volume'),
      undefined,
    );
  });

  it('contracts: a stored value that is no object is dropped', () => {
    const files = new MemoryFiles();
    writeRawHandoff(
      files,
      'recovery-log',
      'r-volume',
      JSON.stringify({storedAt: 1000, value: null}),
    );
    deepStrictEqual(
      takeRecoveryLog(recoveryLogHandoffsOn(files), 'r-volume'),
      undefined,
    );
  });
});
