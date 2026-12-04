/**
 * @fileoverview The host-key keywords of the ssh configuration and what a window asks and writes under them (F-2305): a
 * key that is already known asks nothing, `StrictHostKeyChecking` yes, accept-new and off, `UserKnownHostsFile` none or
 * at a path that is missing, `UpdateHostKeys`, `NoHostAuthenticationForLocalhost`, and a changed key in terminal mode.
 */

import {deepStrictEqual} from 'node:assert';
import {execFileSync} from 'node:child_process';
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import path from 'node:path';
import {
  ASK_WITHOUT,
  connectWith,
  freshKnown,
} from '../windows/config-keywords-support.ts';
import {
  onHostAs,
  readUserSettings,
  recordLines,
  restoreUserSettings,
  variable,
} from '../windows/harness.ts';

const HOST_KEY_FILE = '/etc/ssh/ssh_host_ed25519_key.pub';

/** The lines of `file` that are not empty; none when it is missing. */
function linesOf(file: string): string[] {
  return existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter(line => line.trim() !== '')
    : [];
}

/** The key of the host as a known-hosts line for the key alias `alias`: its type and key. */
async function hostLine(alias: string): Promise<string> {
  const [type, key] = (await onHostAs('harness', 'cat', HOST_KEY_FILE))
    .trim()
    .split(/\s+/);
  return `${alias} ${type ?? ''} ${key ?? ''}`;
}

/** The questions window `name` was asked, held or answered: the picks and the masked inputs. */
function asked(name: string): string[] {
  return [
    ...recordLines('pick', name),
    ...recordLines('maskedInput', name),
  ].map(line => line.question);
}

/** The keywords of an entry that asks about the key: the file of known hosts `known`, the mode `mode` and the key alias. */
function keyLines(
  alias: string,
  known: string,
  mode: string,
  more: readonly string[] = [],
): string[] {
  return [
    `UserKnownHostsFile ${known}`,
    `StrictHostKeyChecking ${mode}`,
    `HostKeyAlias ${alias}`,
    'HashKnownHosts no',
    ...more,
  ];
}

/** A known-hosts file of the run for row `alias` that holds a key that is not the host's. */
function changedKnown(alias: string): string {
  const folder = variable('HARNESS_RUN_FOLDER');
  const other = path.join(folder, `${alias}.other`);
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', other]);
  const [type, key] = readFileSync(`${other}.pub`, 'utf8').split(/\s+/);
  const known = path.join(folder, `${alias}.known`);
  writeFileSync(known, `${alias} ${type ?? ''} ${key ?? ''}\n`);
  return known;
}

/** The failure dialog of a refused key with no reason, which F-2601 shows for the alias `alias`. */
function refused(alias: string): string {
  return `Could not establish connection to "${alias}".`;
}

describe('host-key keywords in a window (card #3862, F-2305)', function () {
  this.timeout(600_000);

  let saved: string | undefined;

  before(() => {
    saved = readUserSettings();
  });

  after(() => {
    restoreUserSettings(saved);
  });

  it('F-2305 AC-15 (c3862-known-user): a key that the known-hosts file holds asks nothing, connects, and leaves the file as it was', async () => {
    const alias = 'c3862-known-user';
    const known = freshKnown(alias);
    writeFileSync(known, `${await hostLine(alias)}\n`);
    const before = readFileSync(known, 'utf8');
    const outcome = await connectWith(
      alias,
      keyLines(alias, known, 'ask'),
      'connects',
      shown => shown,
      {without: ASK_WITHOUT},
    );
    deepStrictEqual(
      {
        connected: outcome.connected,
        asked: asked(alias),
        toasts: outcome.toasts,
        known: readFileSync(known, 'utf8') === before,
      },
      {connected: true, asked: [], toasts: [], known: true},
    );
  });

  it('F-2305 AC-15 (c3862-known-global): a key that only the GlobalKnownHostsFile holds asks nothing, connects, and leaves the user’s file empty', async () => {
    const alias = 'c3862-known-global';
    const known = freshKnown(alias);
    const global = path.join(variable('HARNESS_RUN_FOLDER'), `${alias}.global`);
    writeFileSync(global, `${await hostLine(alias)}\n`);
    const outcome = await connectWith(
      alias,
      keyLines(alias, known, 'ask', [`GlobalKnownHostsFile ${global}`]),
      'connects',
      shown => shown,
      {without: ASK_WITHOUT},
    );
    deepStrictEqual(
      {
        connected: outcome.connected,
        asked: asked(alias),
        known: linesOf(known),
      },
      {connected: true, asked: [], known: []},
    );
  });

  it('F-2305 AC-21 (c3862-strict-yes): an unknown key with StrictHostKeyChecking yes asks nothing and ends at once in the failure dialog with no reason', async () => {
    const alias = 'c3862-strict-yes';
    const known = freshKnown(alias);
    const outcome = await connectWith(
      alias,
      keyLines(alias, known, 'yes'),
      'fails',
      shown => shown,
      {without: ASK_WITHOUT},
    );
    deepStrictEqual(
      {
        connected: outcome.connected,
        asked: asked(alias),
        dialog: outcome.dialog,
        known: linesOf(known),
      },
      {connected: false, asked: [], dialog: refused(alias), known: []},
    );
  });

  it('F-2305 AC-21 (c3862-known-none): UserKnownHostsFile none asks nothing and ends at once in the failure dialog with no reason', async () => {
    const alias = 'c3862-known-none';
    const outcome = await connectWith(
      alias,
      keyLines(alias, 'none', 'ask'),
      'fails',
      shown => shown,
      {without: ASK_WITHOUT},
    );
    deepStrictEqual(
      {
        connected: outcome.connected,
        asked: asked(alias),
        dialog: outcome.dialog,
      },
      {connected: false, asked: [], dialog: refused(alias)},
    );
  });

  /** An unknown key under StrictHostKeyChecking `mode` asks nothing, the window connects and ssh has written the key. */
  async function acceptedWithoutAsking(mode: string): Promise<void> {
    const alias = `c3862-${mode}`;
    const known = freshKnown(alias);
    const line = await hostLine(alias);
    const outcome = await connectWith(
      alias,
      keyLines(alias, known, mode),
      'connects',
      shown => shown,
      {without: ASK_WITHOUT},
    );
    deepStrictEqual(
      {
        connected: outcome.connected,
        asked: asked(alias),
        written: linesOf(known).map(each => each.split(/\s+/).slice(0, 3)),
      },
      {
        connected: true,
        asked: [],
        written: [line.split(/\s+/)],
      },
    );
  }

  it('F-2305 AC-22 (c3862-accept-new): an unknown key with StrictHostKeyChecking accept-new asks nothing, the window connects and ssh has written the key', () =>
    acceptedWithoutAsking('accept-new'));

  it('F-2305 AC-22 (c3862-off): an unknown key with StrictHostKeyChecking off asks nothing, the window connects and ssh has written the key', () =>
    acceptedWithoutAsking('off'));

  it('F-2305 AC-23 (c3862-path): the key a user accepts is written to the UserKnownHostsFile that the host names, created when it was missing, and not to ~/.ssh/known_hosts', async () => {
    const alias = 'c3862-path';
    const known = path.join(variable('HARNESS_RUN_FOLDER'), `${alias}.known`);
    const own = path.join(homedir(), '.ssh', 'known_hosts');
    const ownBefore = existsSync(own) ? readFileSync(own, 'utf8') : undefined;
    const line = await hostLine(alias);
    const outcome = await connectWith(
      alias,
      keyLines(alias, known, 'ask'),
      'connects',
      shown => shown,
      {
        without: ASK_WITHOUT,
        script: [
          {surface: 'pick', match: 'fingerprint', answer: 'yes', window: alias},
        ],
      },
    );
    deepStrictEqual(
      {
        connected: outcome.connected,
        written: linesOf(known).map(each => each.split(/\s+/).slice(0, 3)),
        ownUnchanged:
          (existsSync(own) ? readFileSync(own, 'utf8') : undefined) ===
          ownBefore,
      },
      {connected: true, written: [line.split(/\s+/)], ownUnchanged: true},
    );
  });

  /** UpdateHostKeys `mode` with a known key shows no host-key question, notice or dialog. */
  async function updatedWithoutAsking(mode: string): Promise<void> {
    const alias = `c3862-update-${mode}`;
    const known = freshKnown(alias);
    writeFileSync(known, `${await hostLine(alias)}\n`);
    const outcome = await connectWith(
      alias,
      keyLines(alias, known, 'ask', [`UpdateHostKeys ${mode}`]),
      'connects',
      shown => shown,
      {without: ASK_WITHOUT},
    );
    deepStrictEqual(
      {
        connected: outcome.connected,
        asked: asked(alias),
        toasts: outcome.toasts,
        dialog: outcome.dialog,
      },
      {connected: true, asked: [], toasts: [], dialog: undefined},
    );
  }

  it('F-2305 AC-26 (c3862-update-yes): UpdateHostKeys yes with a known key shows no host-key question, notice or dialog', () =>
    updatedWithoutAsking('yes'));

  it('F-2305 AC-26 (c3862-update-ask): UpdateHostKeys ask with a known key shows no host-key question, notice or dialog', () =>
    updatedWithoutAsking('ask'));

  it('F-2305 AC-27 (c3862-localhost): NoHostAuthenticationForLocalhost yes at 127.0.0.1 (no HostKeyAlias, which ssh then honours instead) asks nothing, connects and writes nothing to the known-hosts file', async () => {
    const alias = 'c3862-localhost';
    const known = freshKnown(alias);
    const outcome = await connectWith(
      alias,
      [
        `UserKnownHostsFile ${known}`,
        'StrictHostKeyChecking ask',
        'HashKnownHosts no',
        'NoHostAuthenticationForLocalhost yes',
      ],
      'connects',
      shown => shown,
      {without: ASK_WITHOUT},
    );
    deepStrictEqual(
      {
        connected: outcome.connected,
        asked: asked(alias),
        known: linesOf(known),
      },
      {connected: true, asked: [], known: []},
    );
  });

  it('F-2305 AC-19 (c3862-changed-no-terminal): a changed key with StrictHostKeyChecking no in terminal mode ends in the failure dialog that says port forwarding is disabled', async () => {
    const alias = 'c3862-changed-no-terminal';
    const known = changedKnown(alias);
    const before = readFileSync(known, 'utf8');
    const outcome = await connectWith(
      alias,
      keyLines(alias, known, 'no'),
      'fails',
      shown => shown,
      {
        without: ASK_WITHOUT,
        settings: {
          'remote.SSH.useLocalServer': false,
          'remote.SSH.remotePlatform': {[alias]: 'linux'},
        },
      },
    );
    deepStrictEqual(
      {
        connected: outcome.connected,
        asked: asked(alias),
        dialog: outcome.dialog,
        known: readFileSync(known, 'utf8') === before,
      },
      {
        connected: false,
        asked: [],
        dialog: `Could not establish connection to "${alias}": Port forwarding is disabled.`,
        known: true,
      },
    );
  });
});
