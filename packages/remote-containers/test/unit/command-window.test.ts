import {deepStrictEqual} from 'node:assert';
import {
  admitsWindow,
  type WindowManifest,
} from '../../src/open/command-window.ts';
import {SHIPPED_MANIFEST} from './shipped-manifest.ts';

/** A manifest whose one command, `command`, has the palette clause `when`. */
function manifestOf(when: string | undefined): WindowManifest {
  return {
    contributes: {
      menus: {
        commandPalette: [
          {command: 'command', ...(when === undefined ? {} : {when})},
        ],
      },
    },
  };
}

/** Whether a window with each remote name is offered the command whose clause is `when`. */
function offeredBy(
  when: string,
  remoteNames: ReadonlyArray<string | undefined>,
): boolean[] {
  return remoteNames.map(name =>
    admitsWindow(manifestOf(when), 'command', name),
  );
}

const WINDOWS = [
  undefined,
  'ssh-remote',
  'tunnel',
  'wsl',
  'dev-container',
  'attached-container',
] as const;

describe('which windows a command is offered in', () => {
  it('reads a regular expression on the remote name, with the trailing question mark taking the local window in', () => {
    deepStrictEqual(
      [
        offeredBy('remoteName =~ /^(ssh-remote|tunnel)?$/', WINDOWS),
        offeredBy('remoteName =~ /^dev-container$/', WINDOWS),
      ],
      [
        [true, true, true, false, false, false],
        [false, false, false, false, true, false],
      ],
    );
  });

  it('reads the bare name, its negation, and equality and inequality with a word', () => {
    deepStrictEqual(
      [
        offeredBy('remoteName', WINDOWS),
        offeredBy('!remoteName', WINDOWS),
        offeredBy('remoteName == ssh-remote', WINDOWS),
        offeredBy('remoteName != ssh-remote', WINDOWS),
      ],
      [
        [false, true, true, true, true, true],
        [true, false, false, false, false, false],
        [false, true, false, false, false, false],
        [true, false, true, true, true, true],
      ],
    );
  });

  it('counts every term about anything else as true, whatever its form, so only the remote name decides', () => {
    deepStrictEqual(
      offeredBy(
        '!hideConnectCommands && workspaceFolderCount != 0 && workspaceFolderCount == 2 && !virtualWorkspace && !remote-containers:standingDown && remoteName =~ /^tunnel$/ && canReopen =~ /x/',
        WINDOWS,
      ),
      [false, false, true, false, false, false],
    );
  });

  it('reads parentheses, and with them and without them and binds tighter than or', () => {
    deepStrictEqual(
      [
        offeredBy('remoteName == tunnel || remoteName == wsl', WINDOWS),
        offeredBy(
          'remoteName == ssh-remote || remoteName == tunnel && remoteName == wsl',
          WINDOWS,
        ),
        offeredBy(
          '(remoteName == ssh-remote || remoteName == tunnel) && remoteName == tunnel',
          WINDOWS,
        ),
        offeredBy(
          '!(remoteName == ssh-remote || remoteName == tunnel)',
          WINDOWS,
        ),
      ],
      [
        [false, false, true, true, false, false],
        [false, true, false, false, false, false],
        [false, false, true, false, false, false],
        [true, false, false, true, true, true],
      ],
    );
  });

  it('offers a command everywhere when its clause says nothing about the remote name, and when it has no clause or no entry', () => {
    deepStrictEqual(
      [
        offeredBy('!hideConnectCommands', WINDOWS),
        WINDOWS.map(name =>
          admitsWindow(manifestOf(undefined), 'command', name),
        ),
        WINDOWS.map(name =>
          admitsWindow(manifestOf('remoteName'), 'other', name),
        ),
        WINDOWS.map(name => admitsWindow({}, 'command', name)),
      ],
      [
        [true, true, true, true, true, true],
        [true, true, true, true, true, true],
        [true, true, true, true, true, true],
        [true, true, true, true, true, true],
      ],
    );
  });
});

describe('the context keys a palette clause reads, and a command with several entries', () => {
  /** A manifest whose command `command` has one palette entry for each clause of `clauses`. */
  function manifestWith(clauses: readonly string[]): WindowManifest {
    return {
      contributes: {
        menus: {
          commandPalette: clauses.map(when => ({command: 'command', when})),
        },
      },
    };
  }

  it('F-0401 BR-2: a key given is read for its value, negated too, and a key not given counts as true', () => {
    deepStrictEqual(
      [
        admitsWindow(manifestOf('key'), 'command', undefined, {key: true}),
        admitsWindow(manifestOf('key'), 'command', undefined, {key: false}),
        admitsWindow(manifestOf('!key'), 'command', undefined, {key: false}),
        admitsWindow(manifestOf('!key'), 'command', undefined, {key: true}),
        admitsWindow(manifestOf('other'), 'command', undefined, {key: false}),
      ],
      [true, false, true, false, true],
    );
  });

  it('F-0401 BR-2: a command is offered when one of its entries holds, and not when none does', () => {
    const manifest = manifestWith([
      'remoteName =~ /^(wsl)?$/',
      'remoteName == dev-container && key',
    ]);
    deepStrictEqual(
      [
        admitsWindow(manifest, 'command', undefined, {key: false}),
        admitsWindow(manifest, 'command', 'dev-container', {key: true}),
        admitsWindow(manifest, 'command', 'dev-container', {key: false}),
        admitsWindow(manifest, 'command', 'ssh-remote', {key: true}),
      ],
      [true, true, false, false],
    );
  });

  it('F-0401 AC-14, AC-6 (c5965-recovery-admits): the shipped Reopen in Container is offered in a Recovery Container window and not in another dev container window', () => {
    deepStrictEqual(
      [true, false].map(isRecoveryContainer =>
        admitsWindow(
          SHIPPED_MANIFEST,
          'remote-containers.reopenInContainer',
          'dev-container',
          {isRecoveryContainer},
        ),
      ),
      [true, false],
    );
  });
});

describe('the windows the shipped manifest offers each command in', () => {
  /**
   * Where each command is offered, by the windows tried: local, SSH, tunnel, WSL, dev container, attached container;
   * none of them a Recovery Container window.
   */
  function offeredIn(commandId: string): boolean[] {
    return WINDOWS.map(name =>
      admitsWindow(SHIPPED_MANIFEST, commandId, name, {
        isRecoveryContainer: false,
      }),
    );
  }

  it('F-0107 (reopen-family-windows): offers the commands that start a dev container in a local, an SSH, a tunnel and a WSL window, and no other of the windows tried', () => {
    deepStrictEqual(
      [
        'remote-containers.reopenInContainer',
        'remote-containers.rebuildAndReopenInContainer',
        'remote-containers.rebuildNoCacheAndReopenInContainer',
      ].map(offeredIn),
      [
        [true, true, true, true, false, false],
        [true, true, true, true, false, false],
        [true, true, true, true, false, false],
      ],
    );
  });

  it('offers the other commands of the family as they are until their own parts widen them: the file wizard and Open Folder in a local and a dev container window, the features in a dev container window too, the rebuilds only in a dev container window', () => {
    deepStrictEqual(
      [
        'remote-containers.createDevContainerFile',
        'remote-containers.configureContainerFeatures',
        'remote-containers.openFolder',
        'remote-containers.rebuildContainer',
        'remote-containers.rebuildContainerNoCache',
        'remote-containers.openRepositoryInUniqueVolume',
      ].map(offeredIn),
      [
        [true, false, false, false, true, false],
        [true, true, true, true, true, false],
        [true, false, false, false, true, false],
        [false, false, false, false, true, false],
        [false, false, false, false, true, false],
        [true, true, true, true, true, true],
      ],
    );
  });

  it("F-0808 AC-11 (try-sample-windows): the shipped manifest's clause for Try a Dev Container Sample admits a local, an SSH, a tunnel and a WSL window, and no dev container or attached-container window", () => {
    deepStrictEqual(
      WINDOWS.map(name =>
        admitsWindow(SHIPPED_MANIFEST, 'remote-containers.trySample', name),
      ),
      [true, true, true, true, false, false],
    );
  });
});
