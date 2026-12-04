/**
 * @fileoverview A measurement of what a window shows while the CLI fetches the server on the CLI-source editor, on a
 * host with nothing and on a host that has the CLI but no server folder for the commit (card #4011): the texts of the
 * notifications, the toast's steps and the download notification, each with its time, and what the host holds before and
 * after. It asserts nothing and prints one line per fact.
 */

import {readFileSync} from 'node:fs';
import {
  closeWindow,
  connectedWithin,
  connectionLog,
  onHostAs,
  openWindow,
  recordLines,
  userSettings,
} from '../windows/harness.ts';
import {closeAllButLocal, DATA_FOLDER} from '../windows/maintenance.ts';
import {notifications} from '../windows/renderer.ts';
import {PLATFORMS} from '../windows/tunnel-support.ts';
import {freshExecHost} from './exec-layout.ts';

/** What the host holds in its data folder and in the CLI's server folder, as one line. */
async function hostHolds(): Promise<string> {
  const listed = await onHostAs(
    'harness',
    'sh',
    '-c',
    `ls -1 '${DATA_FOLDER}' | tr '\\n' ' '; echo; ls -1 '${DATA_FOLDER}/bin' 2>&1 | tr '\\n' ' '; echo; ls -1 '${DATA_FOLDER}/cli/servers' 2>&1 | tr '\\n' ' '`,
  );
  return listed.replace(/\n/gu, ' | ');
}

/** The download host's requests so far, one line each: the time, the path and the user agent. */
function downloadsLogged(): string[] {
  const file = process.env.HARNESS_DOWNLOADS_LOG ?? '';
  try {
    return readFileSync(file, 'utf8')
      .split('\n')
      .filter(line => line !== '');
  } catch {
    return [];
  }
}

/** The files over 5 MB on the host, by size, outside the proc and sys trees. */
function bigFilesOnHost(): Promise<string> {
  return onHostAs(
    'harness',
    'sh',
    '-c',
    "find /home /tmp /var/tmp -xdev -type f -size +5M -exec ls -l {} + 2>/dev/null | awk '{print $5, $9}' | head -20; true",
  );
}

/** Connects a window named `name`, sampling its notifications every 200 ms, and prints what it saw. */
async function measured(state: string, name: string): Promise<void> {
  const started = Date.now();
  const mark = connectionLog().length;
  const requestsBefore = downloadsLogged().length;
  const samples: string[] = [];
  const agentLines: string[] = [];
  let agentSeen = 0;
  const sampling = {active: true};
  const sampler = (async () => {
    while (sampling.active) {
      const texts = await notifications(name).catch(() => []);
      const line = JSON.stringify(texts);
      if (samples.at(-1)?.slice(10) !== line) {
        samples.push(`${String(Date.now() - started).padStart(6)} ms ${line}`);
      }
      const agentLog = await onHostAs(
        'harness',
        'sh',
        '-c',
        `cat '${DATA_FOLDER}'/cli/agent-host-*.log 2>/dev/null; true`,
      ).catch(() => '');
      const lines = agentLog.split('\n').filter(line => line !== '');
      for (const line of lines.slice(agentSeen)) {
        agentLines.push(
          `${String(Date.now() - started).padStart(6)} ms ${line.slice(0, 200)}`,
        );
      }
      agentSeen = lines.length;
      await new Promise(resolve => {
        setTimeout(resolve, 100);
      });
    }
  })();
  await openWindow('harness', name);
  try {
    await connectedWithin(name, 180_000);
  } finally {
    sampling.active = false;
    await sampler;
    const lines = recordLines(undefined, name)
      .filter(line =>
        ['progress', 'downloadProgress', 'progressEnd'].includes(line.surface),
      )
      .map(
        line =>
          `${String(line.time - started).padStart(6)} ms ${line.surface} ${line.question}`,
      );
    console.log(
      [
        `S045-MEASURE ${state}: notifications seen`,
        ...samples,
        `S045-MEASURE ${state}: record lines`,
        ...lines,
        `S045-MEASURE ${state}: agent-host log (path ${DATA_FOLDER}/cli/agent-host-*.log), each line with the time it was first seen`,
        ...agentLines,
        `S045-MEASURE ${state}: connection log`,
        ...connectionLog()
          .slice(mark)
          .filter(line => /S045RAW|unpack|server result|Progress:/iu.test(line))
          .map(line => line.slice(0, 220)),
        `S045-MEASURE ${state}: download host requests`,
        ...downloadsLogged()
          .slice(requestsBefore)
          .map(line => line.slice(0, 200)),
        `S045-MEASURE ${state}: files over 5 MB on the host: ${(await bigFilesOnHost()).replace(/\n/gu, ' | ')}`,
        `S045-MEASURE ${state}: host after: ${await hostHolds()}`,
      ].join('\n'),
    );
    await closeWindow(name).catch(() => undefined);
  }
}

describe('what a window shows while the CLI fetches the server (card #4011, measurement)', function () {
  this.timeout(900_000);

  it('S045-MEASURE: a fresh host, then the CLI present with its server folder removed', async () => {
    await freshExecHost();
    await userSettings({...PLATFORMS});
    console.log(`S045-MEASURE fresh: host before: ${await hostHolds()}`);
    await measured('fresh', 's045-measure-fresh');
    await closeAllButLocal();
    await onHostAs(
      'harness',
      'sh',
      '-c',
      `pkill -f '${DATA_FOLDER.replace('/.', '/[.]')}/' || true`,
    );
    await onHostAs(
      'harness',
      'sh',
      '-c',
      `sleep 2; rm -rf '${DATA_FOLDER}/cli/servers' '${DATA_FOLDER}/cli/lru.json' '${DATA_FOLDER}/bin'`,
    );
    console.log(`S045-MEASURE cli-only: host before: ${await hostHolds()}`);
    await measured('cli-only', 's045-measure-cli-only');
  });
});
