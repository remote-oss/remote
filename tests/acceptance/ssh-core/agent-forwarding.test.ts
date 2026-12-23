import {deepStrictEqual} from 'node:assert';
import {execFile, spawn} from 'node:child_process';
import {existsSync, readFileSync, rmSync} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {
  agentAdd,
  closeWindow,
  connectedWithin,
  fingerprintOf,
  inWindow,
  newKeyPair,
  nextEmptyWindow,
  noHelperWithin,
  reloadWindow,
  onHost,
  onHostAs,
  openWindow,
  recordLines,
  runShellTask,
  terminalNames,
  userSettings,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {hostBlock, writeConfig} from '../windows/config-keywords-support.ts';
import {freshHost, INSTALL_MILLISECONDS} from '../windows/maintenance.ts';
import {statusItemText} from '../windows/renderer.ts';
import {contributionsNow, ownContributions} from '../windows/x11-support.ts';
import {
  listedKeys,
  printedAfter,
  settledShell,
  windowWithTerminal,
} from '../windows/terminal-support.ts';
import {keepingSettings} from '../windows/tunnel-support.ts';
import {
  hostLinks,
  LINK_PATTERN,
  serverSessionSocket,
  settledBarItems,
} from '../windows/agent-links.ts';
import {
  NO_SECOND_AGENT,
  skipOnWindows,
  skipWhereNoLocalServer,
} from '../windows/client-skips.ts';

const execFileAsync = promisify(execFile);

/** The line that gives ssh an agent of its own: it forwards a named agent only when it has one. */
const OWN_AGENT = 'IdentityAgent $HARNESS_AGENT_SOCKET';

/** The alias that forwards the run's agent. */
const FORWARDING = 'agentfwd';

/** The alias with no ForwardAgent. */
const PLAIN = 'harness';

/** The account whose login shell sets TMPDIR, and the alias that forwards the agent to it. */
const TMPDIR_USER = 'harness-tmpdir';
const TMPDIR_ALIAS = 'agentfwd-tmpdir';

/** The alias with ForwardAgent no. */
const FORWARD_NO = 'agentfwd-no';

/** What `ssh-add -l` prints with no agent in reach. */
const NO_AGENT = 'Could not open a connection to your authentication agent.';

/** The surfaces that would show the user something. */
const SHOWN_SURFACES = [
  'notice',
  'failureDialog',
  'inputBox',
  'hostPick',
  'mitigationPick',
];

/** The key of the run that the agent holds in the rows that list it. */
function keyFile(): string {
  return path.join(variable('HARNESS_RUN_FOLDER'), 'id_second');
}

/** Opens window `name` on `alias` on a host with no server, with a terminal, and waits for the connect. */
async function connectedOn(alias: string, name: string): Promise<void> {
  await freshHost();
  await onHostAs('root', 'sh', '-c', `rm -f ${LINK_PATTERN}`);
  await openWindow(alias, name);
  await connectedWithin(name, INSTALL_MILLISECONDS);
  await inWindow(name, 'workbench.action.terminal.new');
  await settledShell(name);
}

describe('F-2311, SSH agent forwarding into the remote environment (card coverage-99)', function () {
  this.timeout(300_000);

  after(async () => {
    // The next file's rows start a server of their own, not one a forwarding session started.
    await freshHost();
  });

  it('F-2311 AC-2 (c99-link): a window on a host entry with ForwardAgent yes has, within 2 s of the indicator reading SSH: agentfwd, a link owned by the remote user that points at the socket sshd gave the session, whatever its shape, with no terminal opened', async () => {
    await agentAdd(keyFile(), {confirm: false});
    await freshHost();
    await onHost('sh', '-c', `rm -f ${LINK_PATTERN}`);
    await openWindow(FORWARDING, 'c99-link');
    try {
      await statusItemText(
        'c99-link',
        'status.host',
        `SSH: ${FORWARDING}`,
        INSTALL_MILLISECONDS,
      );
      let links: string[] = [];
      await waitFor(
        'the agent link',
        async () => {
          links = await hostLinks();
          return links.length > 0;
        },
        2000,
      ).catch(() => undefined);
      const target = (
        await onHost('readlink', links[0]?.split(' ')[1] ?? '').catch(() => '')
      ).trim();
      deepStrictEqual(
        {
          owners: links.map(link => link.split(' ')[0]),
          single: links.length,
          sameAsServer: target === (await serverSessionSocket()),
        },
        {
          owners: ['harness'],
          single: 1,
          sameAsServer: true,
        },
        `${links.join(',')} -> ${target}`,
      );
    } finally {
      await closeWindow('c99-link').catch(() => undefined);
    }
  });

  it('F-2311 AC-4 (c99-task): a shell task of the window prints SSH_AUTH_SOCK as the link and ssh-add -l lists the key', async () => {
    await agentAdd(keyFile(), {confirm: false});
    await connectedOn(FORWARDING, 'c99-task');
    try {
      const written = '/home/harness/c99-task.txt';
      await onHost('rm', '-f', written);
      const exit = await runShellTask(
        'c99-task',
        `{ echo "$SSH_AUTH_SOCK"; ssh-add -l; } > ${written} 2>&1`,
      );
      const [socket = '', ...listed] = (await onHost('cat', written))
        .trim()
        .split('\n');
      deepStrictEqual(
        {
          exit,
          isLink: /^\/tmp\/vscode-ssh-auth-sock-\d+$/.test(socket),
          listsKey: listed.join('\n').includes(await fingerprintOf(keyFile())),
        },
        {exit: 0, isLink: true, listsKey: true},
      );
    } finally {
      await closeWindow('c99-task').catch(() => undefined);
    }
  });

  it('F-2311 AC-7 (c99-silent): the connect of a window with ForwardAgent shows no notification, dialog, input, pick, status item or terminal of this feature, against a plain window’s; the other 18 scenarios are covered by convergence: no UI call but the hidden link terminal (guard rows of forwarding-silent.test.ts)', async () => {
    await connectedOn(FORWARDING, 'c99-silent');
    try {
      const items = await settledBarItems('c99-silent');
      const terminals = await terminalNames('c99-silent');
      await windowWithTerminal('c99-silent-base', PLAIN);
      await connectedWithin('c99-silent-base', INSTALL_MILLISECONDS);
      const baseItems = await settledBarItems('c99-silent-base');
      const baseTerminals = await terminalNames('c99-silent-base');
      await closeWindow('c99-silent-base');
      deepStrictEqual(
        {
          shown: recordLines(undefined, 'c99-silent')
            .map(line => line.surface)
            .filter(surface => SHOWN_SURFACES.includes(surface)),
          extraItems: items.filter(item => !baseItems.includes(item)),
          terminals,
        },
        {shown: [], extraItems: [], terminals: baseTerminals},
      );
    } finally {
      await closeWindow('c99-silent').catch(() => undefined);
      await closeWindow('c99-silent-base').catch(() => undefined);
    }
  });

  it('F-2311 AC-10 (c99-setting-off): with the setting false on a host with no server, there is no link, the extension contributes no SSH_AUTH_SOCK, and a new terminal has the socket of the session that started the server', async () => {
    await keepingSettings(async () => {
      await userSettings({'remote.SSH.enableAgentForwarding': false});
      await connectedOn(FORWARDING, 'c99-setting-off');
      try {
        const socket = await printedAfter(
          'c99-setting-off',
          'SOCK',
          '$SSH_AUTH_SOCK',
        );
        deepStrictEqual(
          {
            links: await hostLinks(),
            sessionSocket: socket === (await serverSessionSocket()),
            contributed: ownContributions(
              await contributionsNow('c99-setting-off'),
            ).filter(entry => entry.startsWith('SSH_AUTH_SOCK')),
          },
          {links: [], sessionSocket: true, contributed: []},
          socket,
        );
      } finally {
        await closeWindow('c99-setting-off').catch(() => undefined);
      }
    });
  });

  /** A window on `alias` on a fresh server has no link, shows nothing, and `ssh-add -l` in its new terminal says no agent is reachable. */
  async function noAgent(alias: string, label: string): Promise<void> {
    await connectedOn(alias, label);
    try {
      deepStrictEqual(
        {
          links: await hostLinks(),
          listed: await listedKeys(label),
          shown: recordLines(undefined, label)
            .map(line => line.surface)
            .filter(surface => SHOWN_SURFACES.includes(surface)),
        },
        {links: [], listed: NO_AGENT.replaceAll(' ', '_'), shown: []},
      );
    } finally {
      await closeWindow(label).catch(() => undefined);
    }
  }

  it('F-2311 AC-11 (c99-no-forward): with ForwardAgent unset there is no link and ssh-add -l in a new terminal on a fresh server prints that no agent is reachable', async () => {
    await noAgent(PLAIN, 'c99-no-forward');
  });

  it('F-2311 AC-11 (c99-forward-no): with ForwardAgent no there is no link and ssh-add -l in a new terminal on a fresh server prints that no agent is reachable', async () => {
    await noAgent(FORWARD_NO, 'c99-forward-no');
  });

  it('F-2311 AC-12 (c99-agent-refused): with ForwardAgent yes and a key whose authorized_keys line refuses agent forwarding, the window connects with no link, no agent in a new terminal and nothing shown', async () => {
    const key = path.join(variable('HARNESS_RUN_FOLDER'), 'c99-refused-key');
    for (const file of [key, `${key}.pub`]) {
      rmSync(file, {force: true});
    }
    await newKeyPair(key);
    const publicKey = readFileSync(`${key}.pub`, 'utf8').trim();
    const keys = '/home/harness/.ssh/authorized_keys';
    await agentAdd(keyFile(), {confirm: false});
    await onHostAs(
      'root',
      'sh',
      '-c',
      `printf '%s\\n' 'no-agent-forwarding ${publicKey}' >> ${keys}`,
    );
    try {
      const file = writeConfig('c99-agent-refused', [
        hostBlock(
          'c99-agent-refused',
          [
            `IdentityFile ${key}`,
            `IdentityAgent ${variable('HARNESS_AGENT_SOCKET')}`,
            'ForwardAgent yes',
          ],
          ['IdentityFile', 'IdentityAgent', 'ForwardAgent'],
        ),
      ]);
      await keepingSettings(async () => {
        await userSettings({'remote.SSH.configFile': file});
        await noAgent('c99-agent-refused', 'c99-agent-refused');
      });
    } finally {
      await onHostAs(
        'root',
        'sh',
        '-c',
        `grep -v -F '${publicKey}' ${keys} > /tmp/c99-keys; cat /tmp/c99-keys > ${keys}; rm -f /tmp/c99-keys`,
      );
    }
  });

  // ssh takes IdentityAgent over SSH_AUTH_SOCK and asks to forward only when it has a reachable agent: measured on OpenSSH 10.2p1 in #5135 comment 7563866943; the runner's `ssh -V` is OpenSSH_9.6p1 Ubuntu-3ubuntu13.20, OpenSSL 3.0.13 30 Jan 2024 (job 148689114287). The client reads no SSH_AUTH_SOCK of the local machine (the guard row local-agent-socket.test.ts), so the window's own variable cannot change the plan.
  it('F-2311 AC-12 (c99-agent-unreachable): with ForwardAgent yes and an IdentityAgent naming no agent, the window connects with no link, no agent in a new terminal and nothing shown; the editor’s own SSH_AUTH_SOCK form is covered by convergence: IdentityAgent precedence + no local read (guard row)', async () => {
    const dead = path.join(
      variable('HARNESS_RUN_FOLDER'),
      'c99-dead-agent.sock',
    );
    rmSync(dead, {force: true});
    const file = writeConfig('c99-agent-unreachable', [
      hostBlock(
        'c99-agent-unreachable',
        [`IdentityAgent ${dead}`, 'ForwardAgent yes'],
        ['IdentityAgent', 'ForwardAgent'],
      ),
    ]);
    await keepingSettings(async () => {
      await userSettings({'remote.SSH.configFile': file});
      await noAgent('c99-agent-unreachable', 'c99-agent-unreachable');
    });
  });

  it('F-2311 AC-6 (c99-contributions): the extension\u2019s own section of the environment contributions lists SSH_AUTH_SOCK with the number of the link', async () => {
    await connectedOn(FORWARDING, 'c99-contributions');
    try {
      const link = (await hostLinks())[0]?.split(' ')[1] ?? '';
      deepStrictEqual(
        ownContributions(await contributionsNow('c99-contributions')).filter(
          entry => entry.startsWith('SSH_AUTH_SOCK'),
        ),
        [`SSH_AUTH_SOCK=${link}`],
      );
    } finally {
      await closeWindow('c99-contributions').catch(() => undefined);
    }
  });

  /** What a new terminal of a window on the forwarding alias lists first, when the server was started by a session that has ended and the setting is `setting`. */
  async function listedAfterEndedSession(
    setting: boolean,
    label: string,
  ): Promise<string> {
    await agentAdd(keyFile(), {confirm: false});
    await freshHost();
    await onHost('sh', '-c', `rm -f ${LINK_PATTERN}`);
    await windowWithTerminal(`${label}-first`, FORWARDING);
    await connectedWithin(`${label}-first`, INSTALL_MILLISECONDS);
    await closeWindow(`${label}-first`);
    await noHelperWithin(60_000);
    await userSettings({'remote.SSH.enableAgentForwarding': setting});
    await windowWithTerminal(label, FORWARDING);
    try {
      await connectedWithin(label, INSTALL_MILLISECONDS);
      return await listedKeys(label);
    } finally {
      await closeWindow(label).catch(() => undefined);
    }
  }

  it('F-2311 AC-14 (c99-ended-true): on a server started by a session that has ended, with the setting true a new terminal lists the agent’s keys', async () => {
    await keepingSettings(async () => {
      deepStrictEqual(
        (await listedAfterEndedSession(true, 'c99-ended-true')).includes(
          await fingerprintOf(keyFile()),
        ),
        true,
      );
    });
  });

  it('F-2311 AC-14 (c99-ended-false): on a server started by a session that has ended, with the setting false ssh-add -l prints that the agent socket does not exist', async () => {
    await keepingSettings(async () => {
      deepStrictEqual(
        await listedAfterEndedSession(false, 'c99-ended-false'),
        'Error_connecting_to_agent:_No_such_file_or_directory',
      );
    });
  });

  it('F-2311 AC-17 (c99-reload): with the local server off, a reload makes a new link with a new name and the previous link stays', async () => {
    await keepingSettings(async () => {
      await userSettings({
        'remote.SSH.useLocalServer': false,
        'remote.SSH.remotePlatform': {[FORWARDING]: 'linux'},
      });
      await connectedOn(FORWARDING, 'c99-reload');
      try {
        const before = await hostLinks();
        await reloadWindow('c99-reload');
        await waitFor(
          'a second link',
          async () => (await hostLinks()).length > before.length,
          INSTALL_MILLISECONDS,
        ).catch(() => undefined);
        const after = await hostLinks();
        const [first = '', second = ''] = await Promise.all(
          [...before, ...after.filter(link => !before.includes(link))].map(
            async link =>
              (await onHost('readlink', link.split(' ')[1] ?? '')).trim(),
          ),
        );
        deepStrictEqual(
          {
            count: after.length,
            keepsFirst: before.every(link => after.includes(link)),
            newSocket: second !== '' && second !== first,
          },
          {count: 2, keepsFirst: true, newSocket: true},
          `${before.join(',')} -> ${after.join(',')}`,
        );
      } finally {
        await closeWindow('c99-reload').catch(() => undefined);
      }
    });
  });

  it('F-2311 AC-20 (c99-tmpdir): for an account whose login shell sets TMPDIR to a folder of its own, the link is still created in /tmp', async () => {
    await freshHost(TMPDIR_USER);
    await onHostAs('root', 'sh', '-c', `rm -f ${LINK_PATTERN}`);
    await windowWithTerminal('c99-tmpdir', TMPDIR_ALIAS, TMPDIR_USER);
    try {
      await connectedWithin('c99-tmpdir', INSTALL_MILLISECONDS, TMPDIR_USER);
      await waitFor(
        'the agent link',
        async () => (await hostLinks()).length > 0,
        10_000,
      ).catch(() => undefined);
      deepStrictEqual(
        {
          terminalTmpdir: await printedAfter('c99-tmpdir', 'TMP', '$TMPDIR'),
          owners: (await hostLinks()).map(link => link.split(' ')[0]),
          inHomeTmp: (
            await onHostAs(
              TMPDIR_USER,
              'sh',
              '-c',
              `ls /home/${TMPDIR_USER}/tmp 2>/dev/null | grep vscode-ssh-auth-sock || true`,
            )
          ).trim(),
        },
        {
          terminalTmpdir: `/home/${TMPDIR_USER}/tmp`,
          owners: [TMPDIR_USER],
          inHomeTmp: '',
        },
      );
    } finally {
      await closeWindow('c99-tmpdir').catch(() => undefined);
    }
  });

  it('F-2311 AC-21 (c99-links-stay): the link of a window that closed is still in /tmp', async () => {
    await connectedOn(FORWARDING, 'c99-links-stay');
    const before = await hostLinks();
    await closeWindow('c99-links-stay');
    await noHelperWithin(60_000);
    deepStrictEqual(
      {before: before.length, after: await hostLinks()},
      {before: 1, after: before},
    );
  });

  /** The paths of the host's agent links, each with the socket it points to, as `<path> -> <socket>`. */
  async function linkTargets(): Promise<string[]> {
    return Promise.all(
      (await hostLinks()).map(async link => {
        const linkPath = link.split(' ')[1] ?? '';
        return `${linkPath} -> ${(await onHost('readlink', linkPath).catch(() => '')).trim()}`;
      }),
    );
  }

  /** What `SSH_AUTH_SOCK` is in a new terminal of window `name`. */
  async function socketOfNewTerminal(name: string): Promise<string> {
    await inWindow(name, 'workbench.action.terminal.new');
    return printedAfter(name, 'SOCK', '$SSH_AUTH_SOCK');
  }

  /**
   * The lines a shell task of window `name` prints: its `SSH_AUTH_SOCK`, then what `ssh-add -l` lists. The window may be
   * an empty one, which no terminal helper can tell from another empty window.
   */
  async function taskSees(name: string): Promise<string[]> {
    const written = `/home/harness/${name}-task.txt`;
    await onHost('rm', '-f', written);
    await runShellTask(
      name,
      `{ echo "$SSH_AUTH_SOCK"; ssh-add -l; } > ${written} 2>&1`,
    );
    return (await onHost('cat', written)).trim().split('\n');
  }

  it('F-2311 AC-15 (c134-own-link): a second window of the host has a link name of its own pointing at the same socket, a shell task of it has that link, and after the first window closes a task of it still lists the keys', async function () {
    skipWhereNoLocalServer(this);
    await agentAdd(keyFile(), {confirm: false});
    await connectedOn(FORWARDING, 'c134-a');
    let second = '';
    try {
      const firstSocket = await printedAfter(
        'c134-a',
        'SOCK',
        '$SSH_AUTH_SOCK',
      );
      second = await nextEmptyWindow(() =>
        inWindow('c134-a', 'opensshremotes.openEmptyWindowOnCurrentHost'),
      );
      await waitFor(
        'the second window to be connected',
        async () =>
          (await windowState(second).catch(() => undefined))?.remoteName ===
          'ssh-remote',
        INSTALL_MILLISECONDS,
      );
      await waitFor(
        'a link for the second window',
        async () => (await hostLinks()).length >= 2,
        30_000,
      ).catch(() => undefined);
      const targets = await linkTargets();
      const [secondSocket = ''] = await taskSees(second);
      await closeWindow('c134-a');
      const [, ...keys] = await taskSees(second);
      deepStrictEqual(
        {
          links: targets.length,
          sameSocket: new Set(targets.map(entry => entry.split(' -> ')[1]))
            .size,
          firstOwn: targets.some(entry => entry.startsWith(`${firstSocket} `)),
          secondOwn:
            secondSocket !== firstSocket &&
            targets.some(entry => entry.startsWith(`${secondSocket} `)),
          keys: keys.join('\n').includes(await fingerprintOf(keyFile())),
        },
        {links: 2, sameSocket: 1, firstOwn: true, secondOwn: true, keys: true},
        `${targets.join(',')}; ${firstSocket}; ${secondSocket}`,
      );
    } finally {
      await closeWindow(second).catch(() => undefined);
      await closeWindow('c134-a').catch(() => undefined);
    }
  });

  it('F-2311 AC-18 (c134-setting-off): with the setting true at connect and then false, nothing is shown and new terminals keep the link until a reload with the local server running, after which they get a new link name, the connect’s link stays and the agent lists the keys', async function () {
    skipWhereNoLocalServer(this);
    await agentAdd(keyFile(), {confirm: false});
    await keepingSettings(async () => {
      await userSettings({'remote.SSH.enableAgentForwarding': true});
      await connectedOn(FORWARDING, 'c134-off');
      try {
        const connect = await socketOfNewTerminal('c134-off');
        await userSettings({'remote.SSH.enableAgentForwarding': false});
        await new Promise(resolve => setTimeout(resolve, 3000));
        const changed = await socketOfNewTerminal('c134-off');
        await reloadWindow('c134-off');
        await connectedWithin('c134-off', INSTALL_MILLISECONDS);
        await inWindow('c134-off', 'workbench.action.terminal.new');
        const reloaded = await printedAfter(
          'c134-off',
          'SOCK',
          '$SSH_AUTH_SOCK',
        );
        const keys = await listedKeys('c134-off');
        const targets = await linkTargets();
        deepStrictEqual(
          {
            keptUntilReload: changed === connect,
            newName:
              reloaded !== connect &&
              reloaded.startsWith('/tmp/vscode-ssh-auth-sock-'),
            both: [connect, reloaded].map(link =>
              targets.some(entry => entry.startsWith(`${link} `)),
            ),
            keys: keys.includes(await fingerprintOf(keyFile())),
            shown: recordLines(undefined, 'c134-off')
              .map(line => line.surface)
              .filter(surface => SHOWN_SURFACES.includes(surface)),
          },
          {
            keptUntilReload: true,
            newName: true,
            both: [true, true],
            keys: true,
            shown: [],
          },
          `${connect} ${changed} ${reloaded} ${targets.join(',')}`,
        );
      } finally {
        await closeWindow('c134-off').catch(() => undefined);
      }
    });
  });

  it('F-2311 AC-19 (c99-other-agent): ForwardAgent set to another agent’s socket path, and to $HARNESS_OTHER_AGENT_SOCKET, gives a new terminal only that agent’s keys, and nothing is shown', async function () {
    skipOnWindows(this, NO_SECOND_AGENT);
    const socket = variable('HARNESS_OTHER_AGENT_SOCKET');
    const otherKey = path.join(variable('HARNESS_RUN_FOLDER'), 'c99-other-key');
    for (const file of [socket, otherKey, `${otherKey}.pub`]) {
      rmSync(file, {force: true});
    }
    const otherAgent = spawn('ssh-agent', ['-D', '-a', socket], {
      stdio: 'ignore',
    });
    try {
      await waitFor(
        'the other agent’s socket',
        () => existsSync(socket),
        10_000,
      );
      await newKeyPair(otherKey);
      await execFileAsync('ssh-add', [otherKey], {
        env: {...process.env, SSH_AUTH_SOCK: socket},
      });
      await agentAdd(keyFile(), {confirm: false});
      const file = writeConfig('c99-other-agent', [
        hostBlock(
          'c99-other-path',
          [`ForwardAgent ${socket}`, OWN_AGENT],
          ['ForwardAgent', 'IdentityAgent'],
        ),
        hostBlock(
          'c99-other-name',
          ['ForwardAgent $HARNESS_OTHER_AGENT_SOCKET', OWN_AGENT],
          ['ForwardAgent', 'IdentityAgent'],
        ),
      ]);
      const other = await fingerprintOf(otherKey);
      const own = await fingerprintOf(keyFile());
      const seen: Array<[string, boolean, boolean, string[]]> = [];
      for (const alias of ['c99-other-path', 'c99-other-name']) {
        await keepingSettings(async () => {
          await userSettings({'remote.SSH.configFile': file});
          await connectedOn(alias, alias);
          try {
            const listed = await listedKeys(alias);
            seen.push([
              alias,
              listed.includes(other),
              listed.includes(own),
              recordLines(undefined, alias)
                .map(line => line.surface)
                .filter(surface => SHOWN_SURFACES.includes(surface)),
            ]);
          } finally {
            await closeWindow(alias).catch(() => undefined);
          }
        });
      }
      deepStrictEqual(seen, [
        ['c99-other-path', true, false, []],
        ['c99-other-name', true, false, []],
      ]);
    } finally {
      otherAgent.kill();
      rmSync(socket, {force: true});
    }
  });
});
