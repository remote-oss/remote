import {deepStrictEqual, throws} from 'node:assert';
import {readFileSync} from 'node:fs';
import path from 'node:path';

const PACKAGE = path.join(import.meta.dirname, '..', '..');

const MANIFEST = JSON.parse(
  readFileSync(path.join(PACKAGE, 'package.json'), 'utf8'),
) as {
  contributes: {menus: Record<string, unknown>};
};

const REOPEN_COMMAND = 'remote-containers.reopenInContainer';
/** The reopen command of the remote indicator's row, which shows its own failure. */
const INDICATOR_COMMAND =
  'remote-containers.reopenInContainerFromRemoteIndicator';

/** The `when` clauses of the entries the menu `menu` gives `command`, in order; an entry with no clause gives none. */
function clausesOf(menu: string, command: string): Array<string | undefined> {
  return (MANIFEST.contributes.menus[menu] as Array<Record<string, unknown>>)
    .filter(entry => entry.command === command)
    .map(entry => entry.when as string | undefined);
}

/**
 * Whether `clause` holds in `context`: the terms are joined by ` && `; a term is `name`, `!name`, `name == value`,
 * `name != number` or `name =~ /pattern/`. Any other term throws.
 */
function holds(
  clause: string,
  context: Readonly<Record<string, boolean | number | string>>,
): boolean {
  for (const term of clause.split(' && ')) {
    if (term.startsWith('!')) {
      const value = context[term.slice(1)];
      if (!(
        value === undefined ||
        value === false ||
        value === 0 ||
        value === ''
      )) {
        return false;
      }
      continue;
    }
    const matching = /^(\S+) =~ \/(.*)\/$/.exec(term);
    if (matching !== null) {
      if (
        !new RegExp(matching[2] ?? '').test(
          String(context[matching[1] ?? ''] ?? ''),
        )
      ) {
        return false;
      }
      continue;
    }
    if (/^[\w.:-]+$/.test(term)) {
      if (context[term] !== true) {
        return false;
      }
      continue;
    }
    const equality = /^(\S+) == (\S+)$/.exec(term);
    if (equality !== null) {
      if (String(context[equality[1] ?? ''] ?? '') !== equality[2]) {
        return false;
      }
      continue;
    }
    const comparison = /^(\S+) != (\S+)$/.exec(term);
    if (comparison !== null) {
      const name = comparison[1] ?? '';
      const number = comparison[2] ?? '';
      if (String(context[name]) === number) {
        return false;
      }
      continue;
    }
    throw new Error(`unsupported term: ${term}`);
  }
  return true;
}

const BASE = {
  hideConnectCommands: false,
  workspaceFolderCount: 1,
  virtualWorkspace: false,
  'remote-containers:standingDown': false,
};

const PALETTE = clausesOf('commandPalette', REOPEN_COMMAND);
const INDICATOR = clausesOf('statusBar/remoteIndicator', INDICATOR_COMMAND);

/** Whether one of `clauses` holds in `context`; a missing clause holds nowhere, as these entries all name one. */
function anyHolds(
  clauses: ReadonlyArray<string | undefined>,
  context: Readonly<Record<string, boolean | number | string>>,
): boolean {
  return clauses.some(clause => clause !== undefined && holds(clause, context));
}

/** Whether the reopen command lists in both menus of `context`. */
function listings(
  context: Readonly<Record<string, boolean | number | string>>,
): [boolean, boolean] {
  return [anyHolds(PALETTE, context), anyHolds(INDICATOR, context)];
}

describe('F-0401 availability of Reopen in Container (card containers-40)', () => {
  it('F-0401 AC-1 (a1): a local window with one folder gets the command in the palette and the indicator', () => {
    deepStrictEqual(listings(BASE), [true, true]);
  });

  it('F-0401 AC-4 (a2): a connected dev container window with its folder does not list the command', () => {
    deepStrictEqual(listings({...BASE, remoteName: 'dev-container'}), [
      false,
      false,
    ]);
  });

  it('F-1302 AC-6 (a2s), F-0107: an SSH, a tunnel and a WSL window with a folder list the command in the palette and the indicator', () => {
    deepStrictEqual(
      ['ssh-remote', 'tunnel', 'wsl'].map(remoteName =>
        listings({...BASE, remoteName}),
      ),
      [
        [true, true],
        [true, true],
        [true, true],
      ],
    );
  });

  it('F-0401 AC-6 (a3): a dev container window that is not a recovery container does not list the command', () => {
    deepStrictEqual(listings({...BASE, remoteName: 'dev-container'}), [
      false,
      false,
    ]);
  });

  it('F-0401 AC-18 (a4): a dev container window with no folder open does not list the command', () => {
    deepStrictEqual(
      listings({...BASE, workspaceFolderCount: 0, remoteName: 'dev-container'}),
      [false, false],
    );
  });

  it('F-0401 AC-1 (a5): an empty window, a virtual workspace, a standing-down extension and hidden connect commands do not list it', () => {
    const contexts = [
      {...BASE, workspaceFolderCount: 0},
      {...BASE, virtualWorkspace: true},
      {...BASE, 'remote-containers:standingDown': true},
      {...BASE, hideConnectCommands: true},
    ];
    for (const context of contexts) {
      deepStrictEqual(listings(context), [false, false]);
    }
  });

  it('F-0401 AC-14, BR-2 (c5965-recovery-palette): a Recovery Container window lists the command in the palette only, and a dev container window that is not one lists it nowhere', () => {
    deepStrictEqual(
      [
        listings({
          ...BASE,
          remoteName: 'dev-container',
          isRecoveryContainer: true,
        }),
        listings({
          ...BASE,
          remoteName: 'dev-container',
          isRecoveryContainer: false,
        }),
        listings({...BASE, isRecoveryContainer: true}),
        listings({
          ...BASE,
          remoteName: 'dev-container',
          isRecoveryContainer: true,
          workspaceFolderCount: 0,
        }),
      ],
      [
        [true, false],
        [false, false],
        [true, true],
        [false, false],
      ],
    );
  });

  it('F-0401 AC-1: holds throws on a term it does not know', () => {
    throws(() => holds('a < 1', {}), {
      message: 'unsupported term: a < 1',
    });
  });
});
