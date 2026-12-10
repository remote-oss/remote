/**
 * @fileoverview The host's download tools in an install with the host's download on (F-2403 AC-16, AC-23): on the Ubuntu
 * 26.04 host, which starts with GNU wget alone (its curl stays in `/opt/fetch-off`), the tool the install uses when the
 * host has both, when it has curl alone, and what a `~/.wgetrc` naming a proxy that does not answer does when the
 * configuration files are used. The windows connect to the harness account and read the
 * request log of the download host from outside, so a Retry or a reload could not take the reader away.
 */

import {deepStrictEqual} from 'node:assert';
import {readFileSync} from 'node:fs';
import {
  appendScript,
  closeWindow,
  connected,
  onHost,
  onHostAs,
  openWindow,
  readUserSettings,
  recordLines,
  restoreUserSettings,
  userSettings,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {dismissals, freshHost} from '../windows/maintenance.ts';
import {PLATFORMS} from '../windows/tunnel-support.ts';

/** A `~/.wgetrc` that sends every download to a port nothing listens on. */
const WGETRC =
  'use_proxy = on\nhttp_proxy = http://127.0.0.1:9/\nno_proxy = none\n';

/** The dialog of a failed download with the host's download off, F-2403 AC-9. */
const DOWNLOAD_FAILED =
  'Could not establish connection to "harness": Downloading VS Code Server failed. Please try again later.';

/** The buttons of that dialog, in the order the product passes them. */
const DOWNLOAD_FAILED_BUTTONS = ['Close Remote', 'Retry', 'More Actions...'];

/** The requests of the download host so far, one text each: its time, the path and the user agent. */
function requests(): string[] {
  return readFileSync(variable('HARNESS_DOWNLOADS_LOG'), 'utf8')
    .split('\n')
    .filter(line => line !== '');
}

/** The user agents of the requests after the `mark`th, for the paths starting `prefix`. */
function agentsAfter(mark: number, prefix: string): string[] {
  return requests()
    .slice(mark)
    .filter(line => line.includes(` ${prefix}`))
    .map(line => line.split(' ').slice(3).join(' '));
}

/** What a window `name` on a fresh host, whose server comes from `source` with the host's download on, ends with. */
async function connectedFrom(
  name: string,
  source: string,
  settings: Readonly<Record<string, unknown>> = {},
): Promise<{outcome: string; buttons: string[]; agents: string[]}> {
  const saved = readUserSettings();
  try {
    await freshHost();
    await userSettings({
      ...PLATFORMS,
      'remote.SSH.serverDownloadUrlTemplate': `${variable('HARNESS_DOWNLOADS_HTTP')}/${source}/\${os}-\${arch}/\${commit}`,
      'remote.SSH.localServerDownload': 'off',
      'remote.SSH.useExecServer': false,
      ...settings,
    });
    const mark = requests().length;
    appendScript(dismissals(name));
    await openWindow('harness', name);
    // The connect's progress ends when the connect fails, before the failure dialog is built, so the end of the progress
    // says nothing: the window is connected when it is on the remote and a file it writes reaches the host.
    await waitFor(
      `${name} to connect or to show its dialog`,
      async () =>
        recordLines('failureDialog', name).length > 0 ||
        (await connected(name)),
      180_000,
    );
    const dialog = recordLines('failureDialog', name)[0]?.question;
    return {
      outcome: dialog ?? 'connected',
      buttons: recordLines('failureDialog', name)[0]?.buttons ?? [],
      agents: agentsAfter(mark, `/${source}/`),
    };
  } finally {
    await closeWindow(name).catch(() => undefined);
    restoreUserSettings(saved);
  }
}

/** Where the host keeps the wget it sets aside, and the file that says where wget was. */
const ASIDE = '/usr/local/share/wget-aside';

/**
 * Runs `steps` on a host that has the download tools `tools` names, and puts the host back after. The host starts with
 * wget alone: curl goes back from its copy outside every PATH, and wget goes aside when it is to be missing. The tools
 * are read from the host as the harness account before `steps` run, so a row never runs on another host than it says.
 */
async function withTools(
  tools: {curl: boolean; wget: boolean},
  steps: () => Promise<void>,
): Promise<void> {
  await onHostAs(
    'root',
    'sh',
    '-c',
    `mkdir -p ${ASIDE} && command -v wget > ${ASIDE}/path && ${tools.curl ? 'cp -p /opt/fetch-off/curl /usr/bin/curl' : 'true'} && ${tools.wget ? 'true' : `mv "$(cat ${ASIDE}/path)" ${ASIDE}/wget`}`,
  );
  try {
    deepStrictEqual(
      await onHost(
        'sh',
        '-c',
        'for tool in curl wget; do if command -v $tool >/dev/null; then echo $tool; fi; done',
      ),
      [...(tools.curl ? ['curl'] : []), ...(tools.wget ? ['wget'] : [])]
        .map(tool => `${tool}\n`)
        .join(''),
    );
    await steps();
  } finally {
    await onHostAs(
      'root',
      'sh',
      '-c',
      `if [ -e ${ASIDE}/wget ]; then mv ${ASIDE}/wget "$(cat ${ASIDE}/path)"; fi; rm -f /usr/bin/curl; true`,
    );
  }
}

describe('the host’s download tools on the Ubuntu 26.04 host (card #3868)', function () {
  this.timeout(600_000);

  afterEach(async () => {
    await onHost('sh', '-c', 'rm -f ~/.wgetrc ~/.curlrc').catch(
      () => undefined,
    );
  });

  it('F-2403 AC-23 (c3868-wget-first): on a host where wget and curl both run, the host downloads the server with wget and never with curl', async () => {
    await withTools({curl: true, wget: true}, async () => {
      const seen = await connectedFrom('c3868-wget-first', 'ok');
      deepStrictEqual(
        [seen.outcome, seen.agents.length > 0, seen.agents.every(isWget)],
        ['connected', true, true],
        `the user agents: ${JSON.stringify(seen.agents)}`,
      );
    });
  });

  it('F-2403 AC-23 (c3868-no-wget): on a host without wget, the host downloads the server with curl and connects', async () => {
    await withTools({curl: true, wget: false}, async () => {
      const seen = await connectedFrom('c3868-no-wget', 'ok');
      deepStrictEqual(
        [seen.outcome, seen.agents.length > 0, seen.agents.every(isCurl)],
        ['connected', true, true],
        `the user agents: ${JSON.stringify(seen.agents)}`,
      );
    });
  });

  it('F-2403 AC-23 (c3868-wget-fails): on a host where wget and curl both run, a failed wget download ends in the dialog of a failed download, and curl is not tried', async () => {
    await withTools({curl: true, wget: true}, async () => {
      const seen = await connectedFrom('c3868-wget-fails', 'busy');
      deepStrictEqual(
        [
          seen.outcome,
          seen.buttons,
          seen.agents.length > 0,
          seen.agents.every(isWget),
        ],
        [DOWNLOAD_FAILED, DOWNLOAD_FAILED_BUTTONS, true, true],
        `the user agents: ${JSON.stringify(seen.agents)}`,
      );
    });
  });

  it('F-2403 AC-16 (c3868-wgetrc-used): with a ~/.wgetrc naming a proxy that does not answer and the configuration files used, the download goes through the proxy and fails with the dialog of a failed download: the download host sees no request', async () => {
    await onHost('sh', '-c', `printf '%s' '${WGETRC}' > ~/.wgetrc`);
    const seen = await connectedFrom('c3868-wgetrc-used', 'ok', {
      'remote.SSH.useCurlAndWgetConfigurationFiles': true,
    });
    deepStrictEqual(
      [seen.outcome, seen.buttons, seen.agents],
      [DOWNLOAD_FAILED, DOWNLOAD_FAILED_BUTTONS, []],
    );
  });
});

/** Whether a user agent is curl's. */
function isCurl(agent: string): boolean {
  return agent.startsWith('curl/');
}

/** Whether a user agent is GNU wget's. */
function isWget(agent: string): boolean {
  return agent.startsWith('Wget/');
}
