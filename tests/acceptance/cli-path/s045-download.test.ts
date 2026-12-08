/**
 * @fileoverview The notification of the server's download on the CLI-source editor (card #4015, #4011 part D): while
 * the agent host supervisor fetches the server before the first `serve` answers, a notification of its own,
 * "Downloading VS Code Server...", shows with a percentage that moves, apart from the "Setting up SSH Host" toast, and
 * is gone when the window has connected.
 */

import {
  closeWindow,
  connectedWithin,
  onHostAs,
  openWindow,
  recordLines,
  userSettings,
  variable,
} from '../windows/harness.ts';
import {closeAllButLocal, DATA_FOLDER} from '../windows/maintenance.ts';
import {
  centreNotifications,
  notificationPercent,
  notificationProgress,
  notifications,
} from '../windows/renderer.ts';
import {PLATFORMS} from '../windows/tunnel-support.ts';
import {freshExecHost} from './exec-layout.ts';
import {deepStrictEqual} from 'node:assert';

/** The download notification's message, and the toast every step of the setup shares. */
const DOWNLOAD_NOTIFICATION = 'Downloading VS Code Server...';
const SETUP_TOAST = 'Setting up SSH Host';

/** The stage after the server is in place. */
const TUNNEL_STAGE = 'Setting up SSH tunnel';

/** The steps the setup toast shows that belong to the server's download and install. */
const DOWNLOAD_STEPS = [
  'Downloading VS Code Server',
  'Installing VS Code Server',
];

/** What one look at the window showed. */
interface Sample {
  /** The download notification's bar: its percentage, `indeterminate` for a bar with no value, or `none` when it is not shown. */
  download: number | 'indeterminate' | 'none';
  /** The setup toast's messages. */
  setup: string[];
  /** Whether the stage "Setting up SSH tunnel" has begun. */
  tunnel: boolean;
}

/** One look at window `name`. */
async function lookAt(name: string): Promise<Sample> {
  const toast = await notificationProgress(name, DOWNLOAD_NOTIFICATION).catch(
    () => undefined,
  );
  const percent = await notificationPercent(name, DOWNLOAD_NOTIFICATION).catch(
    () => undefined,
  );
  return {
    download: toast === undefined ? 'none' : (percent ?? 'indeterminate'),
    setup: (await notifications(name).catch(() => [])).filter(text =>
      text.startsWith(SETUP_TOAST),
    ),
    tunnel: recordLines('progress', name).some(
      line => line.question === TUNNEL_STAGE,
    ),
  };
}

/** Connects window `name`, looking at it every 50 ms until it has connected; the looks, and the centre once it has. */
async function connectLooking(name: string) {
  const samples: Sample[] = [];
  const looking = {active: true};
  const looper = (async () => {
    while (looking.active) {
      samples.push(await lookAt(name));
      await new Promise(resolve => {
        setTimeout(resolve, 50);
      });
    }
  })();
  await openWindow('harness', name);
  try {
    await connectedWithin(name, 180_000);
  } finally {
    looking.active = false;
    await looper;
  }
  const centre = (await centreNotifications(name)).map(each => each.message);
  await closeWindow(name).catch(() => undefined);
  return {samples, centre};
}

/** What the shell command `script` prints on the host. */
async function hostOutput(script: string): Promise<string> {
  return onHostAs('harness', 'sh', '-c', script);
}

/** The size in bytes of the host's logs under the data folder that match `pattern`, together. */
async function bytesOf(pattern: string): Promise<number> {
  return Number(
    (await hostOutput(`cat '${DATA_FOLDER}'/${pattern} | wc -c`)).trim(),
  );
}

/** What the host's logs matching `pattern` gained after their first `bytes` bytes. */
async function logSince(pattern: string, bytes: number): Promise<string> {
  return hostOutput(
    `cat '${DATA_FOLDER}'/${pattern} | tail -c +${String(bytes + 1)}`,
  );
}

/** Whether a look shows the download notification. */
function showsDownload(sample: Sample): boolean {
  return sample.download !== 'none';
}

/** Whether a setup message names a step of the server's download or install. */
function namesDownloadStep(message: string): boolean {
  return DOWNLOAD_STEPS.some(step => message.includes(step));
}

describe('the notification of the server download on the CLI-source editor (card #4015, F-2403)', function () {
  this.timeout(900_000);

  let fresh: Awaited<ReturnType<typeof connectLooking>>;
  let cliOnly: Awaited<ReturnType<typeof connectLooking>>;
  let otherCommit: Awaited<ReturnType<typeof connectLooking>>;
  let givenFolders: string;
  let supervisorLog: string;
  let serveLog: string;
  let foldersAfter: string;

  before(async () => {
    await freshExecHost();
    await userSettings({...PLATFORMS});
    fresh = await connectLooking('c4011-fresh');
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
      `sleep 2; rm -rf '${DATA_FOLDER}/cli/servers' '${DATA_FOLDER}/bin'`,
    );
    cliOnly = await connectLooking('c4011-cli-only');
    await closeAllButLocal();
    await onHostAs(
      'harness',
      'sh',
      '-c',
      `pkill -f '${DATA_FOLDER.replace('/.', '/[.]')}/' || true`,
    );
    const earlier = `${DATA_FOLDER}/cli/servers/Insiders-${variable('HARNESS_EARLIER_SERVER_COMMIT')}`;
    await onHostAs(
      'harness',
      'sh',
      '-c',
      `sleep 2; rm -rf '${DATA_FOLDER}/cli/servers'; mkdir -p '${earlier}' && wget -q -O - '${variable('HARNESS_EARLIER_SERVER_URL')}' | tar xz -C '${earlier}' --strip-components=1`,
    );
    givenFolders = await hostOutput(`ls '${DATA_FOLDER}/cli/servers'`);
    const supervisorBytes = await bytesOf('cli/agent-host-*.log');
    otherCommit = await connectLooking('c4011-other-commit');
    supervisorLog = await logSince('cli/agent-host-*.log', supervisorBytes);
    // Each start of the CLI's serve rewrites its log, so what it holds is the run of this connect.
    serveLog = await hostOutput(`cat '${DATA_FOLDER}'/.cli.*.log`);
    foldersAfter = await hostOutput(`ls '${DATA_FOLDER}/cli/servers'`);
  });

  it('F-2403 AC-3 (c4011-percent): while the CLI path fetches the server on a fresh host, a notification "Downloading VS Code Server..." shows with a percentage below 100 at some look, and not as a step of the "Setting up SSH Host" toast', () => {
    deepStrictEqual(
      fresh.samples.some(
        sample => typeof sample.download === 'number' && sample.download < 100,
      ),
      true,
      JSON.stringify(
        fresh.samples.filter(sample => sample.download !== 'none'),
      ),
    );
  });

  it('F-2403 AC-8 (c4011-only): on a host with the CLI and no server folder, the only progress notification is "Downloading VS Code Server..." with its percentages: the setup toast shows no download or install step', () => {
    deepStrictEqual(
      [
        cliOnly.samples.some(
          sample =>
            typeof sample.download === 'number' && sample.download < 100,
        ),
        cliOnly.samples
          .flatMap(sample => sample.setup)
          .filter(namesDownloadStep),
      ],
      [true, []],
      JSON.stringify(
        cliOnly.samples.filter(sample => sample.download !== 'none'),
      ),
    );
  });

  it('F-2403 AC-27 (c4011-other-commit): on a host whose CLI folder holds another commit\'s server, "Downloading VS Code Server..." shows, before the window has connected and before the tunnel stage begins, for the download of the client commit that the supervisor log names, and is gone once its percentages reach 100, not after a background download', () => {
    const earlier = variable('HARNESS_EARLIER_SERVER_COMMIT');
    const client = variable('HARNESS_CLIENT_COMMIT');
    const downloaded = [
      ...supervisorLog.matchAll(/info Downloading server ([0-9a-f]{40})/gu),
    ].map(match => match[1]);
    const firstTunnel = otherCommit.samples.findIndex(sample => sample.tunnel);
    const lastShown = otherCommit.samples.findLastIndex(showsDownload);
    deepStrictEqual(
      [
        givenFolders.split('\n').filter(name => name.startsWith('Insiders-')),
        downloaded,
        supervisorLog.includes(
          `debug Using commit ${client} instead of the latest release`,
        ),
        foldersAfter.includes(`Insiders-${client}`),
        serveLog.includes('info Server started'),
        serveLog.includes('Downloading server'),
        otherCommit.samples.some(
          sample =>
            typeof sample.download === 'number' && sample.download < 100,
        ),
        firstTunnel > lastShown && lastShown >= 0,
        otherCommit.samples.slice(firstTunnel).some(showsDownload),
      ],
      [
        [`Insiders-${earlier}`],
        [client],
        true,
        true,
        true,
        false,
        true,
        true,
        false,
      ],
      JSON.stringify([
        givenFolders,
        supervisorLog,
        serveLog,
        otherCommit.samples.filter(
          sample => showsDownload(sample) || sample.tunnel,
        ),
      ]),
    );
  });

  it('F-2403 AC-4 (c4011-closed): once the window has connected the download notification is closed and the notification centre holds no entry of it', () => {
    deepStrictEqual(
      [fresh.centre, cliOnly.centre, otherCommit.centre].map(centre =>
        centre.filter(
          message =>
            message.startsWith(DOWNLOAD_NOTIFICATION) ||
            message.startsWith(SETUP_TOAST),
        ),
      ),
      [[], [], []],
    );
  });
});
