/**
 * @fileoverview The dotfiles clone through the host's SSH agent (card #5942, F-1007 AC-35): a repository named by an
 * `ssh://` URL on the run's Git server, which accepts one key. With that key in the run's agent the container's clone
 * succeeds and the install script sees `SSH_AUTH_SOCK`; with the agent empty the clone fails as any clone that cannot
 * be made does, with no notice, no target and a marker. The container's image holds the server's host key, so that
 * the clone's own `ssh` asks nothing.
 */

import {deepStrictEqual} from 'node:assert';
import {
  clearSettings,
  dotfilesWindows,
  fileIn,
  imageWith,
  mentions,
  MARKER,
  noticesOf,
  NO_NOTICES,
  runIn,
  setting,
} from '../containers/dotfiles-support.ts';
import {agentClear} from '../windows/harness.ts';
import {
  type GitSshServer,
  gitSshServer,
  withClientKey,
} from '../windows/git-ssh-server.ts';
import {RELAY_PATH} from './support.ts';

/** The repository of the server: an install script that writes its environment into the home. */
const ENVIRONMENT_FILES = {
  'install.sh': '#!/bin/sh\nenv > "$HOME/c1007-environment"\n',
};

describe('the dotfiles clone through the host’s SSH agent (card #5942, F-1007 AC-35)', function () {
  this.timeout(1_800_000);
  const windows = dotfilesWindows();
  let server: GitSshServer;
  let image = '';

  before(async () => {
    await agentClear();
    server = await gitSshServer();
    await server.repository('environment', ENVIRONMENT_FILES);
    image = await imageWith('git-agent', [
      'RUN apk add --no-cache git openssh-client-default',
      `RUN mkdir -p /root/.ssh && printf '%s\\n' '${server.knownHostsLine}' > /root/.ssh/known_hosts`,
    ]);
  });

  afterEach(clearSettings);

  after(async () => {
    await server.stop();
  });

  it('F-1007 AC-35 (c5713-agent-clone): with the server’s key in the run’s agent the ssh:// clone succeeds and the install script sees SSH_AUTH_SOCK', async () => {
    await setting('dotfiles.repository', server.urlFor('environment'));
    const {window, containerId, log} = await withClientKey(server, () =>
      windows.connected('c5713-agent-clone', {image}),
    );
    const environment =
      (await fileIn(containerId, '/root/c1007-environment')) ?? '';
    const socket = /^SSH_AUTH_SOCK=(.*)$/mu.exec(environment)?.[1] ?? '';
    deepStrictEqual(
      [
        mentions(log, "Cloning into '/root/dotfiles'"),
        RELAY_PATH.test(socket),
        await runIn(containerId, `[ -e /root/${MARKER} ] && echo marker`),
        await noticesOf(window),
      ],
      [true, true, 'marker', NO_NOTICES],
      `the log since the connect: ${log.join(' | ')}; the environment's agent line: ${socket}`,
    );
  });

  it('F-1007 AC-35 (c5713-agent-none): with the run’s agent holding no key the clone fails with no notice, no target and a marker, and the install script does not run', async () => {
    await agentClear();
    await setting('dotfiles.repository', server.urlFor('environment'));
    const {window, containerId, log} = await windows.connected(
      'c5713-agent-none',
      {image},
    );
    deepStrictEqual(
      [
        mentions(log, "Cloning into '/root/dotfiles'"),
        await runIn(
          containerId,
          `[ -e /root/dotfiles ] && echo target; [ -e /root/${MARKER} ] && echo marker; [ -e /root/c1007-environment ] && echo ran; true`,
        ),
        await noticesOf(window),
      ],
      [true, 'marker', NO_NOTICES],
      `the log since the connect: ${log.join(' | ')}`,
    );
  });
});
