import {deepStrictEqual} from 'node:assert';
import type {Failed} from 'lib-authority';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import type {
  DevContainerFolder,
  SerializedUri,
} from '../../src/authority/payload.ts';
import {
  cloneFailed,
  containerSetupFailed,
  containerUnusable,
  disallowedFeature,
  type FailedContainer,
  noServerSource,
  requirementsNotMet,
} from '../../src/connect/failures.ts';
import {inertRecoveryPorts} from './inert-recovery-ports.ts';
import type {ErrorButton} from '../../src/surfaces/choose.ts';
import {
  type EditOuter,
  failureDialogOf,
  type WindowKind,
} from '../../src/surfaces/failure-dialog.ts';
import {
  CONTAINERS_DOCUMENTATION,
  CONTAINERS_REQUIREMENTS,
  recoveryPresenterOf,
} from '../../src/surfaces/recovery-presenter.ts';

const TARGET: DevContainerFolder = {
  kind: 'folder',
  hostPath: '/w',
  localDocker: false,
  configFile: {
    $mid: 1,
    fsPath: '/w/.devcontainer/devcontainer.json',
    path: '/w/.devcontainer/devcontainer.json',
    scheme: 'file',
  },
};

const EDIT = 'Edit devcontainer.json Locally';
const RECOVERY = 'Edit devcontainer.json in Recovery Container';
const EDIT_IN_SSH = 'Edit devcontainer.json in SSH';
const SSH_AUTHORITY = 'ssh-remote+box';
const WSL_OUTER: EditOuter = {
  kind: 'wsl',
  authority: 'wsl+Ubuntu',
  distro: 'Ubuntu',
};
const EDIT_IN_WSL = 'Edit devcontainer.json in WSL';
const SSH_OUTER: EditOuter = {kind: 'ssh', authority: SSH_AUTHORITY};

/** What a row steers: the answers of the dialog and the quick pick, in order. */
interface Script {
  errors?: Array<string | undefined>;
  picks?: Array<string | undefined>;
  target?: DevContainerFolder | undefined;
  keepFails?: boolean;
  /** A rejection of the keep that is not an Error. */
  keepRefusal?: string;
  /** The container the failed connect found. */
  failed?: FailedContainer;
  /** A rejection of the paused retry's store, an Error or a text. */
  storeRefusal?: Error | string;
  /** What fileExists answers with; by default the file is there. */
  fileExists?: (file: SerializedUri) => PromiseLike<boolean>;
  /** The file the attempt's log is written to; none when the write gives none. */
  logFile?: string;
  /** Whether the write of the attempt's log fails. */
  logFails?: boolean;
  /** A rejection of the attempt's log write that is not an Error. */
  logRefusal?: string;
  /** Whether the window is a clone in a volume. */
  /** What kind of window it is; a plain one when absent. */
  windowKind?: WindowKind;
  /** The remote the window was reached through, an SSH host or a WSL distro; none for a window that was not reached through one. */
  outer?: EditOuter;
}

/** A presenter over recording ports; `later` queues its tasks until `flush` runs them. */
function presenting(script: Script = {}) {
  const calls: string[] = [];
  /** How many calls had been made when each attempt log was written. */
  const written: number[] = [];
  const order: string[] = [];
  /** The reveals of the log terminal and the modals, in the order they were asked. */
  const sequence: string[] = [];
  const queued: Array<() => void> = [];
  const errors = [...(script.errors ?? [])];
  const picks = [...(script.picks ?? [])];
  const sink = new MemorySink();
  const presenter = recoveryPresenterOf(
    {
      showError: (message, detail, buttons) => {
        sequence.push('modal');
        calls.push(
          `showError ${message}|${detail}|${buttons
            .map(button =>
              button.isCloseAffordance === true
                ? `${button.title} (close)`
                : button.title,
            )
            .join(',')}`,
        );
        return Promise.resolve(errors.shift());
      },
      pick: (placeholder, labels) => {
        calls.push(`pick ${placeholder}|${labels.join(',')}`);
        return Promise.resolve(picks.shift());
      },
      fileExists: file =>
        script.fileExists === undefined
          ? Promise.resolve(true)
          : script.fileExists(file),
      revealLogUnfocused: () => {
        sequence.push('revealLogUnfocused');
      },
      writeAttemptLog: () => {
        written.push(calls.length);
        if (script.logRefusal !== undefined) {
          // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the row feeds a rejection that is not an Error
          return Promise.reject(script.logRefusal);
        }
        return script.logFails === true
          ? Promise.reject(new Error('disk full'))
          : Promise.resolve(script.logFile);
      },
      keepEdit: (folder, configFile, logFile) => {
        calls.push(
          `keepEdit ${folder} ${configFile}${logFile === undefined ? '' : ` ${logFile}`}`,
        );
        if (script.keepRefusal !== undefined) {
          // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the row feeds a rejection that is not an Error
          return Promise.reject(script.keepRefusal);
        }
        return script.keepFails === true
          ? Promise.reject(new Error('disk full'))
          : Promise.resolve();
      },
      openLocally: folder => {
        calls.push(`openLocally ${folder}`);
        return Promise.resolve();
      },
      openInOuter: (authority, folder) => {
        calls.push(`openInOuter ${authority} ${folder}`);
        return Promise.resolve();
      },
      reloadWindow: () => {
        calls.push('reloadWindow');
        return Promise.resolve();
      },
      closeRemote: () => {
        calls.push('closeRemote');
        return Promise.resolve();
      },
      openRecent: () => {
        calls.push('openRecent');
        return Promise.resolve();
      },
      storePausedRetry: containerId => {
        calls.push(`storePausedRetry ${containerId}`);
        if (script.storeRefusal === undefined) {
          return Promise.resolve();
        }
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the row feeds a rejection that is not an Error
        return Promise.reject(script.storeRefusal);
      },
      rebuildContainer: () => {
        calls.push('rebuildContainer');
        return Promise.resolve();
      },
      openRecoveryContainer: logFile => {
        calls.push(
          `openRecoveryContainer${logFile === undefined ? '' : ` ${logFile}`}`,
        );
        return Promise.resolve();
      },
      openExternal: address => {
        calls.push(`openExternal ${address}`);
        return Promise.resolve();
      },
      openSetting: setting => {
        calls.push(`openSetting ${setting}`);
        return Promise.resolve();
      },
      later: task => {
        calls.push('later');
        queued.push(task);
      },
      disconnected: () => {
        order.push(`disconnected after ${String(calls.length)} calls`);
      },
      logger: createLogger(sink, {minimumLevel: () => 'info'}),
    },
    () => ('target' in script ? script.target : TARGET),
    () => script.failed,
    template => template,
    () => script.windowKind ?? 'plain',
    () => script.outer,
  );
  /** Runs what `later` queued, and waits for the quick pick that follows. */
  async function flush(): Promise<void> {
    while (queued.length > 0) {
      queued.shift()?.();
      await new Promise(resolve => setImmediate(resolve));
    }
  }
  return {presenter, calls, written, order, sequence, flush, sink};
}

async function present(failed: Failed, script: Script = {}) {
  const scene = presenting(script);
  const outcome = await scene.presenter.present(failed);
  return {...scene, outcome};
}

describe('the failure presenter C8 (card containers-11)', () => {
  it('F-0410 AC-3, AC-7, AC-7b: the dialog’s first button is the Retry, and answering it, by Enter or by click, is a fresh attempt that resolves the reload', async () => {
    const failed = containerSetupFailed();
    const {outcome, calls} = await present(failed, {errors: ['Retry']});
    const dialog = failureDialogOf(
      failed,
      TARGET,
      template => template,
      'plain',
    );
    deepStrictEqual(
      [outcome, calls, [dialog.buttons[0]?.label, dialog.buttons[0]?.action]],
      [
        'reload',
        [
          `showError |An error occurred setting up the container.|Retry,${EDIT},More Actions... (close)`,
        ],
        ['Retry', 'retry'],
      ],
    );
  });

  it('F-0401 AC-12, F-0403 AC-21: a failed setup reveals the log terminal once, without the focus, before the modal opens', async () => {
    const {sequence} = await present(containerSetupFailed(), {
      errors: ['Retry'],
    });
    deepStrictEqual(sequence, ['revealLogUnfocused', 'modal']);
  });

  it('F-0401 AC-12: Retry then a second failure reveals the log terminal once for each failure presented, two in all', async () => {
    const scene = presenting({errors: ['Retry', 'Retry']});
    await scene.presenter.present(containerSetupFailed());
    await scene.presenter.present(containerSetupFailed());
    deepStrictEqual(scene.sequence, [
      'revealLogUnfocused',
      'modal',
      'revealLogUnfocused',
      'modal',
    ]);
  });

  it('F-0401 AC-12: a window with no server source keeps its own dialog and reveals no log terminal', async () => {
    const {sequence} = await present(noServerSource('VSCodium'), {
      errors: [undefined],
    });
    deepStrictEqual(sequence, ['modal']);
  });

  it('F-0401 AC-12: an attempt log that cannot be written still reveals the log terminal, before the modal', async () => {
    const {sequence} = await present(containerSetupFailed(), {
      errors: ['Retry'],
      logFails: true,
    });
    deepStrictEqual(sequence, ['revealLogUnfocused', 'modal']);
  });

  it('F-0409 AC-22, ruling 12: Retry on a paused container leaves the retry for its full id before it reloads', async () => {
    const {outcome, calls} = await present(containerUnusable('paused'), {
      errors: ['Retry'],
      failed: {containerId: 'a'.repeat(64), paused: true},
    });
    deepStrictEqual(
      [outcome, calls.slice(1)],
      ['reload', [`storePausedRetry ${'a'.repeat(64)}`]],
    );
  });

  it('F-0409 AC-7, ruling 12: Retry leaves no retry when the container was not paused, or the connect found none', async () => {
    const running = await present(containerSetupFailed(), {
      errors: ['Retry'],
      failed: {containerId: 'b'.repeat(64), paused: false},
    });
    const none = await present(containerSetupFailed(), {errors: ['Retry']});
    deepStrictEqual(
      [running.outcome, running.calls.length, none.outcome, none.calls.length],
      ['reload', 1, 'reload', 1],
    );
  });

  it('F-0409 ruling 12: a retry that cannot be stored is logged, by its text when it is not an error, and the reload still happens', async () => {
    const failed = {containerId: 'c'.repeat(64), paused: true};
    const broken = await present(containerUnusable('paused'), {
      errors: ['Retry'],
      failed,
      storeRefusal: new Error('disk full'),
    });
    const refused = await present(containerUnusable('paused'), {
      errors: ['Retry'],
      failed,
      storeRefusal: 'quota',
    });
    deepStrictEqual(
      [broken, refused].map(each => [
        each.outcome,
        each.sink.lines.map(line => `${line.level}: ${line.message}`),
      ]),
      [
        [
          'reload',
          [
            'warn: the retry of the paused container could not be kept: disk full',
          ],
        ],
        [
          'reload',
          ['warn: the retry of the paused container could not be kept: quota'],
        ],
      ],
    );
  });

  it('F-0409 AC-34, ruling 14: More Actions... offers Rebuild Container second when the connect found a container, and choosing it rebuilds', async () => {
    const seen = await present(containerSetupFailed(), {
      errors: ['More Actions...'],
      picks: ['Rebuild Container'],
      failed: {containerId: 'd'.repeat(64), paused: false},
    });
    await seen.flush();
    deepStrictEqual(seen.calls.slice(2), [
      `pick Pick an action to help resolve the problem.|Reload Window,Rebuild Container,${EDIT},Open Recent...,Open Documentation`,
      'rebuildContainer',
    ]);
  });

  it('F-0410 AC-27: More Actions... offers no Rebuild Container when the configuration file is gone, though the connect found a container', async () => {
    const seen = await present(containerSetupFailed(), {
      errors: ['More Actions...'],
      picks: ['Rebuild Container'],
      failed: {containerId: 'd'.repeat(64), paused: false},
      fileExists: () => Promise.resolve(false),
    });
    await seen.flush();
    deepStrictEqual(seen.calls.slice(2), [
      `pick Pick an action to help resolve the problem.|Reload Window,${EDIT},Open Recent...,Open Documentation`,
    ]);
  });

  it('F-0410 AC-27: the check for the configuration file is given its own URI, scheme included', async () => {
    const asked: SerializedUri[] = [];
    const configFile: SerializedUri = {
      $mid: 1,
      path: '/w/.devcontainer.json',
      scheme: 'vscode-fileHost',
    };
    const seen = await present(containerSetupFailed(), {
      errors: ['More Actions...'],
      picks: [undefined],
      failed: {containerId: 'd'.repeat(64), paused: false},
      target: {...TARGET, configFile},
      fileExists: file => {
        asked.push(file);
        return Promise.resolve(true);
      },
    });
    await seen.flush();
    deepStrictEqual(asked, [configFile]);
  });

  it('F-0410 AC-4: Edit Locally opens the folder locally and resolves handled', async () => {
    const {outcome, calls} = await present(containerSetupFailed(), {
      errors: [EDIT],
    });
    deepStrictEqual(
      [outcome, calls.slice(1)],
      [
        'handled',
        ['keepEdit /w /w/.devcontainer/devcontainer.json', 'openLocally /w'],
      ],
    );
  });

  it('F-0410 AC-4: Edit Locally keeps the configuration path of this machine, not its URI path', async () => {
    const target: DevContainerFolder = {
      ...TARGET,
      hostPath: 'C:\\w',
      configFile: {
        $mid: 1,
        fsPath: 'C:\\w\\.devcontainer\\devcontainer.json',
        path: '/c:/w/.devcontainer/devcontainer.json',
        scheme: 'file',
      },
    };
    const {calls} = await present(containerSetupFailed(), {
      errors: [EDIT],
      target,
    });
    deepStrictEqual(
      calls[1],
      'keepEdit C:\\w C:\\w\\.devcontainer\\devcontainer.json',
    );
  });

  it('F-0202 AC-27: in a window reached through SSH the dialog offers Edit in SSH in Edit Locally’s place, in the same order', async () => {
    const {calls} = await present(containerSetupFailed(), {
      outer: SSH_OUTER,
    });
    deepStrictEqual(
      calls[0],
      `showError |An error occurred setting up the container.|Retry,${EDIT_IN_SSH},More Actions... (close)`,
    );
  });

  it('F-0202 AC-27: Edit in SSH keeps the configuration for the SSH folder, then opens the folder through the host', async () => {
    const {calls, outcome} = await present(containerSetupFailed(), {
      errors: [EDIT_IN_SSH],
      outer: SSH_OUTER,
    });
    deepStrictEqual(
      [outcome, calls.slice(1)],
      [
        'handled',
        [
          'keepEdit vscode-remote://ssh-remote+box/w /w/.devcontainer/devcontainer.json',
          `openInOuter ${SSH_AUTHORITY} /w`,
        ],
      ],
    );
  });

  it("F-0202 AC-27: a pending edit that can't be stored is logged, and the SSH folder still opens", async () => {
    const {calls, sink} = await present(containerSetupFailed(), {
      errors: [EDIT_IN_SSH],
      outer: SSH_OUTER,
      keepFails: true,
    });
    deepStrictEqual(
      [calls.at(-1), sink.lines.map(line => `${line.level}: ${line.message}`)],
      [
        `openInOuter ${SSH_AUTHORITY} /w`,
        [
          'warn: the configuration file could not be kept for the next window: disk full',
        ],
      ],
    );
  });

  it('F-0202 AC-27: More Actions... offers Edit in SSH in Edit Locally’s place, and choosing it goes through the host', async () => {
    const seen = await present(containerSetupFailed(), {
      errors: ['More Actions...'],
      picks: [EDIT_IN_SSH],
      outer: SSH_OUTER,
    });
    await seen.flush();
    deepStrictEqual(seen.calls.slice(2), [
      `pick Pick an action to help resolve the problem.|Reload Window,${EDIT_IN_SSH},Open Recent...,Open Documentation`,
      'keepEdit vscode-remote://ssh-remote+box/w /w/.devcontainer/devcontainer.json',
      `openInOuter ${SSH_AUTHORITY} /w`,
    ]);
  });

  it('F-0410 AC-23 (c6024-wsl-edit): Edit in WSL keeps the configuration for the distro’s folder, then opens the folder through the distro', async () => {
    const {calls} = await present(containerSetupFailed(), {
      errors: [EDIT_IN_WSL],
      outer: WSL_OUTER,
    });
    deepStrictEqual(calls.slice(1), [
      'keepEdit vscode-remote://wsl+Ubuntu/w /w/.devcontainer/devcontainer.json',
      'openInOuter wsl+Ubuntu /w',
    ]);
  });

  it('F-0410 AC-23 (c6024-wsl-locally): in a WSL window, the Locally item opens the folder through the distro’s share on this machine', async () => {
    const seen = await present(containerSetupFailed(), {
      errors: ['More Actions...'],
      picks: [EDIT],
      outer: WSL_OUTER,
    });
    await seen.flush();
    deepStrictEqual(seen.calls.slice(2), [
      `pick Pick an action to help resolve the problem.|Reload Window,${EDIT},${EDIT_IN_WSL},Open Recent...,Open Documentation`,
      'keepEdit \\\\wsl.localhost\\Ubuntu\\w \\\\wsl.localhost\\Ubuntu\\w\\.devcontainer\\devcontainer.json',
      'openLocally \\\\wsl.localhost\\Ubuntu\\w',
    ]);
  });

  it('F-0410 AC-4: Edit Locally keeps the configuration path from path when fsPath is absent', async () => {
    const target: DevContainerFolder = {
      ...TARGET,
      configFile: {$mid: 1, path: '/w/.devcontainer.json', scheme: 'file'},
    };
    const {calls} = await present(containerSetupFailed(), {
      errors: ['Edit .devcontainer.json Locally'],
      target,
    });
    deepStrictEqual(calls[1], 'keepEdit /w /w/.devcontainer.json');
  });

  it("F-0410 AC-4: a pending edit that can't be stored is logged, and the folder still opens", async () => {
    const {calls, sink} = await present(containerSetupFailed(), {
      errors: [EDIT],
      keepFails: true,
    });
    deepStrictEqual(
      [calls.at(-1), sink.lines.map(line => `${line.level}: ${line.message}`)],
      [
        'openLocally /w',
        [
          'warn: the configuration file could not be kept for the next window: disk full',
        ],
      ],
    );
  });

  it('contracts: a pending edit refused with a text that is not an error is logged by that text, and the folder still opens', async () => {
    const {calls, sink} = await present(containerSetupFailed(), {
      errors: [EDIT],
      keepRefusal: 'quota',
    });
    deepStrictEqual(
      [calls.at(-1), sink.lines.map(line => `${line.level}: ${line.message}`)],
      [
        'openLocally /w',
        [
          'warn: the configuration file could not be kept for the next window: quota',
        ],
      ],
    );
  });

  it('F-0503 7.E1: Learn More opens the requirements page, resolves handled, then shows the pick', async () => {
    const seen = await present(requirementsNotMet('Error: Missing GLIBC'), {
      errors: ['Learn More'],
      picks: [undefined],
    });
    const before = [...seen.calls];
    await seen.flush();
    deepStrictEqual(
      [seen.outcome, before.slice(1), seen.calls.slice(before.length)],
      [
        'handled',
        [`openExternal ${CONTAINERS_REQUIREMENTS}`, 'later'],
        [
          `pick Pick an action to help resolve the problem.|Reload Window,${EDIT},Open Recent...,Open Documentation`,
        ],
      ],
    );
  });

  it('F-0410 AC-5: More Actions resolves handled, then shows the quick pick once the call has returned', async () => {
    const seen = await present(containerSetupFailed(), {
      errors: ['More Actions...'],
      picks: [undefined],
    });
    const beforeFlush = [seen.outcome, seen.calls.length, seen.calls.at(-1)];
    await seen.flush();
    deepStrictEqual(
      [beforeFlush, seen.calls[2]?.startsWith('pick ')],
      [['handled', 2, 'later'], true],
    );
  });

  it('F-0410 5.0 step 4: More Actions... and Escape tell the window it is disconnected once, before the quick pick is queued', async () => {
    const button = await present(containerSetupFailed(), {
      errors: ['More Actions...'],
    });
    const escape = await present(containerSetupFailed(), {
      errors: [undefined],
    });
    deepStrictEqual(
      [button.order, button.calls, escape.order],
      [
        ['disconnected after 1 calls'],
        [
          `showError |An error occurred setting up the container.|Retry,${EDIT},More Actions... (close)`,
          'later',
        ],
        ['disconnected after 1 calls'],
      ],
    );
  });

  it("F-0414 AC-19: Learn More on a disallowed Feature opens the manifest entry's address, not the requirements page", async () => {
    const {calls} = await present(
      disallowedFeature('ghcr.io/o/f:1', false, 'https://example.org/f'),
      {errors: ['Learn More'], picks: [undefined]},
    );
    deepStrictEqual(
      calls.filter(call => call.startsWith('openExternal')),
      ['openExternal https://example.org/f'],
    );
  });

  it('F-0503 7.E1: Learn More tells the window it is disconnected once, after the requirements page opens', async () => {
    const seen = await present(requirementsNotMet('Error: Missing GLIBC'), {
      errors: ['Learn More'],
    });
    deepStrictEqual(seen.order, ['disconnected after 2 calls']);
  });

  it('F-0410 5.0 step 4: Retry, Edit Locally and the window with no server source never tell the window it is disconnected', async () => {
    const retry = await present(containerSetupFailed(), {errors: ['Retry']});
    const edit = await present(containerSetupFailed(), {errors: [EDIT]});
    const source = await present(noServerSource('VSCodium'), {
      errors: ['Cancel'],
    });
    deepStrictEqual([retry.order, edit.order, source.order], [[], [], []]);
  });

  it('F-0410 5.0 step 2: only More Actions... is the close affordance, in a requirements dialog too, so the editor adds no Cancel', async () => {
    const failing = presenting({errors: ['Retry']});
    await failing.presenter.present(containerSetupFailed());
    const requirements = presenting({errors: ['Learn More']});
    await requirements.presenter.present(
      requirementsNotMet('Error: Missing GLIBC'),
    );
    deepStrictEqual(
      [failing.calls[0], requirements.calls[0]?.split('|')[2]],
      [
        `showError |An error occurred setting up the container.|Retry,${EDIT},More Actions... (close)`,
        `Learn More,${EDIT},More Actions... (close)`,
      ],
    );
  });

  it('F-0410 6.3: Escape is More Actions', async () => {
    const seen = await present(containerSetupFailed(), {
      errors: [undefined],
      picks: [undefined],
    });
    await seen.flush();
    deepStrictEqual(
      [seen.outcome, seen.calls.map(call => call.split(' ')[0])],
      ['handled', ['showError', 'later', 'pick']],
    );
  });

  it('F-0202 AC-18: Reload Window reloads', async () => {
    const seen = await present(containerSetupFailed(), {
      errors: ['More Actions...'],
      picks: ['Reload Window'],
    });
    await seen.flush();
    deepStrictEqual(seen.calls.at(-1), 'reloadWindow');
  });

  it("F-0410 AC-8: the quick pick's Edit is the button's", async () => {
    const seen = await present(containerSetupFailed(), {
      errors: ['More Actions...'],
      picks: [EDIT],
    });
    await seen.flush();
    deepStrictEqual(seen.calls.slice(-2), [
      'keepEdit /w /w/.devcontainer/devcontainer.json',
      'openLocally /w',
    ]);
  });

  it('F-0410 AC-9: Open Recent runs openRecent, and leaving it there leaves the window disconnected, with no resolve pick behind', async () => {
    const seen = await present(containerSetupFailed(), {
      errors: ['More Actions...'],
      picks: ['Open Recent...'],
    });
    await seen.flush();
    deepStrictEqual(
      [seen.outcome, seen.calls, seen.order],
      [
        'handled',
        [
          `showError |An error occurred setting up the container.|Retry,${EDIT},More Actions... (close)`,
          'later',
          `pick Pick an action to help resolve the problem.|Reload Window,${EDIT},Open Recent...,Open Documentation`,
          'openRecent',
        ],
        ['disconnected after 1 calls'],
      ],
    );
  });

  it('F-0410 AC-9b, F-0202 AC-10: Open Documentation opens the address and shows the identical pick again, with Reload Window first', async () => {
    const seen = await present(containerSetupFailed(), {
      errors: ['More Actions...'],
      picks: ['Open Documentation', undefined],
    });
    await seen.flush();
    const picks = seen.calls.filter(call => call.startsWith('pick '));
    deepStrictEqual(
      [
        seen.outcome,
        seen.calls.slice(2).map(call => call.split(' ')[0]),
        picks,
        picks.map(call => call.split('|')[1]?.split(',')[0]),
      ],
      [
        'handled',
        ['pick', 'openExternal', 'pick'],
        [
          `pick Pick an action to help resolve the problem.|Reload Window,${EDIT},Open Recent...,Open Documentation`,
          `pick Pick an action to help resolve the problem.|Reload Window,${EDIT},Open Recent...,Open Documentation`,
        ],
        ['Reload Window', 'Reload Window'],
      ],
    );
  });

  it('F-0202 AC-19: Escape on the quick pick does nothing more', async () => {
    const seen = await present(containerSetupFailed(), {
      errors: ['More Actions...'],
      picks: [undefined],
    });
    await seen.flush();
    deepStrictEqual(seen.calls.length, 3);
  });

  it('F-0410: with no target the dialog and the pick have no Edit', async () => {
    const seen = await present(containerSetupFailed(), {
      errors: ['More Actions...'],
      picks: [undefined],
      target: undefined,
    });
    await seen.flush();
    deepStrictEqual(
      seen.calls.map(call => call.includes('Locally')),
      [false, false, false],
    );
  });

  it('contracts §3.11: noServerSource keeps Open Setting and Cancel, and Open Setting opens the setting', async () => {
    const {outcome, calls} = await present(noServerSource('VSCodium'), {
      errors: ['Open Setting'],
    });
    deepStrictEqual(
      [outcome, calls],
      [
        'handled',
        [
          "showError |remote-oss.remote-containers has no built-in VS Code Server download location for VSCodium. Set remote.serverDownloadBaseUrl to a URL template for this editor's own server builds.|Open Setting,Cancel (close)",
          'openSetting remote.serverDownloadBaseUrl',
        ],
      ],
    );
  });

  it("contracts §3.11: noServerSource's Cancel is the close affordance, so the editor adds no second Cancel", async () => {
    let buttons: readonly ErrorButton[] = [];
    const presenter = recoveryPresenterOf(
      inertRecoveryPorts({
        showError: (message, detail, given) => {
          buttons = given;
          return Promise.resolve('Cancel');
        },
      }),
      () => TARGET,
      () => undefined,
      template => template,
      () => 'plain',
      () => undefined,
    );
    const outcome = await presenter.present(noServerSource('VSCodium'));
    deepStrictEqual(
      [outcome, buttons],
      [
        'handled',
        [{title: 'Open Setting'}, {title: 'Cancel', isCloseAffordance: true}],
      ],
    );
  });

  it('contracts §3.11: Cancel and Escape on noServerSource open nothing', async () => {
    const cancelled = await present(noServerSource('VSCodium'), {
      errors: ['Cancel'],
    });
    const escaped = await present(noServerSource('VSCodium'), {
      errors: [undefined],
    });
    deepStrictEqual(
      [
        cancelled.outcome,
        cancelled.calls.length,
        escaped.outcome,
        escaped.calls.length,
      ],
      ['handled', 1, 'handled', 1],
    );
  });

  it("F-0410 AC-2: the presenter doesn't resolve while the dialog is open", async () => {
    let answer: ((label: string | undefined) => void) | undefined;
    const presenter = recoveryPresenterOf(
      inertRecoveryPorts({
        showError: () =>
          new Promise<string | undefined>(resolve => {
            answer = resolve;
          }),
      }),
      () => TARGET,
      () => undefined,
      template => template,
      () => 'plain',
      () => undefined,
    );
    let settled = false;
    const running = presenter.present(containerSetupFailed()).then(outcome => {
      settled = true;
      return outcome;
    });
    await new Promise(resolve => setImmediate(resolve));
    const whileOpen = settled;
    answer?.('Retry');
    deepStrictEqual([whileOpen, await running], [false, 'reload']);
  });

  it('R-31: every address is https and names neither aka.ms nor microsoft.com', () => {
    deepStrictEqual(
      [CONTAINERS_DOCUMENTATION, CONTAINERS_REQUIREMENTS].filter(
        address =>
          !address.startsWith('https://') ||
          address.includes('aka.ms') ||
          address.includes('microsoft.com'),
      ),
      [],
    );
  });
  it('F-0410 5.0, F-0502 AC-29: the attempt’s log is written before the dialog shows, and Edit Locally keeps its file with the configuration', async () => {
    const {calls, written} = await present(containerSetupFailed(), {
      errors: [EDIT],
      logFile: '/logs/dev-containers-attempt-1.log',
    });
    deepStrictEqual(
      [written, calls],
      [
        [0],
        [
          `showError |An error occurred setting up the container.|Retry,${EDIT},More Actions... (close)`,
          'keepEdit /w /w/.devcontainer/devcontainer.json /logs/dev-containers-attempt-1.log',
          'openLocally /w',
        ],
      ],
    );
  });

  it('F-0410 5.0: a log that cannot be written is logged at warn, the dialog still shows and Edit Locally keeps the configuration alone', async () => {
    const {calls, sink} = await present(containerSetupFailed(), {
      errors: [EDIT],
      logFails: true,
    });
    deepStrictEqual(
      [
        calls.slice(1),
        sink.lines.map(line => `${line.level}: ${line.message}`),
      ],
      [
        ['keepEdit /w /w/.devcontainer/devcontainer.json', 'openLocally /w'],
        ['warn: the log of the attempt could not be written: disk full'],
      ],
    );
  });

  it('F-0410 AC-16: the recovery container is opened with the attempt’s log file, from the dialog and from More Actions...', async () => {
    const dialog = await present(cloneFailed('fatal: no'), {
      target: undefined,
      windowKind: 'clone',
      errors: [RECOVERY],
      logFile: '/logs/dev-containers-attempt-3.log',
    });
    const more = await present(cloneFailed('fatal: no'), {
      target: undefined,
      windowKind: 'clone',
      errors: ['More Actions...'],
      picks: [RECOVERY],
      logFile: '/logs/dev-containers-attempt-4.log',
    });
    await more.flush();
    deepStrictEqual(
      [dialog, more].map(scene =>
        scene.calls.filter(call => call.startsWith('openRecoveryContainer')),
      ),
      [
        ['openRecoveryContainer /logs/dev-containers-attempt-3.log'],
        ['openRecoveryContainer /logs/dev-containers-attempt-4.log'],
      ],
    );
  });

  it('F-0410 5.0: Edit Locally from More Actions... keeps the same attempt file', async () => {
    const {calls, flush} = await present(containerSetupFailed(), {
      errors: ['More Actions...'],
      picks: [EDIT],
      logFile: '/logs/dev-containers-attempt-2.log',
    });
    await flush();
    deepStrictEqual(
      calls.filter(call => call.startsWith('keepEdit')),
      [
        'keepEdit /w /w/.devcontainer/devcontainer.json /logs/dev-containers-attempt-2.log',
      ],
    );
  });

  it('F-0410: a window with no download source writes no attempt log', async () => {
    const {written} = await present(noServerSource('VSCodium'), {
      errors: ['Cancel'],
    });
    deepStrictEqual(written, []);
  });
  it('F-0410 5.0: a log write rejected with a text is logged by its text', async () => {
    const {sink} = await present(containerSetupFailed(), {
      errors: [EDIT],
      logRefusal: 'quota',
    });
    deepStrictEqual(
      sink.lines.map(line => `${line.level}: ${line.message}`),
      ['warn: the log of the attempt could not be written: quota'],
    );
  });

  describe('a window that explores a volume (card #3989, F-0705 AC-30)', () => {
    it('F-0705 AC-30: the dialog offers Retry, Close Remote and More Actions... and no recovery container, which an Explore window has no configuration to edit in', async () => {
      const scene = await present(containerSetupFailed(), {
        target: undefined,
        windowKind: 'explore',
        errors: ['Close Remote'],
      });
      deepStrictEqual(
        [scene.calls, scene.outcome],
        [
          [
            'showError |An error occurred setting up the container.|Retry,Close Remote,More Actions... (close)',
          ],
          'closeRemote',
        ],
      );
    });

    it('F-0705 AC-30: More Actions... offers Reload Window, Open Recent... and Open Documentation: no recovery container, no Open Repository', async () => {
      const scene = await present(containerSetupFailed(), {
        target: undefined,
        windowKind: 'explore',
        errors: ['More Actions...'],
        picks: ['Reload Window'],
      });
      await scene.flush();
      deepStrictEqual(
        scene.calls.find(call => call.startsWith('pick ')),
        'pick Pick an action to help resolve the problem.|Reload Window,Open Recent...,Open Documentation',
      );
    });
  });

  describe('a clone in a volume (card containers-151)', () => {
    it('F-0701 7.E2, AC-10, AC-33: the dialog offers Close Remote and the recovery container in Edit Locally’s place, in the order the editor shows as Close Remote, then the recovery container, and Close Remote gives the host’s closeRemote outcome, which closes the remote and leaves the resolve pending', async () => {
      const scene = await present(cloneFailed('fatal: no'), {
        target: undefined,
        windowKind: 'clone',
        errors: ['Close Remote'],
      });
      deepStrictEqual(
        [scene.calls, scene.outcome],
        [
          [
            'showError |Git clone failed. fatal: no|Retry,Edit devcontainer.json in Recovery Container,Close Remote,More Actions... (close)',
          ],
          'closeRemote',
        ],
      );
    });

    it('F-0701 AC-12: More Actions... lists Open Repository, which opens nothing further', async () => {
      const scene = await present(cloneFailed('fatal: no'), {
        target: undefined,
        windowKind: 'clone',
        errors: ['More Actions...'],
        picks: ['Open Repository'],
      });
      await scene.flush();
      deepStrictEqual(
        [
          scene.calls.slice(1),
          scene.sink.lines.map(line => line.message).at(-1),
        ],
        [
          [
            'later',
            'pick Pick an action to help resolve the problem.|Reload Window,Edit devcontainer.json in Recovery Container,Open Repository,Open Recent...,Open Documentation',
          ],
          'Open Repository opens nothing further',
        ],
      );
    });

    it('F-0410 AC-14, AC-16: the four-button dialog offers the recovery container, and choosing it opens that container and keeps the window connected to nothing else', async () => {
      const scene = await present(cloneFailed('fatal: no'), {
        target: undefined,
        windowKind: 'clone',
        errors: ['Edit devcontainer.json in Recovery Container'],
      });
      deepStrictEqual(
        [scene.calls.slice(1), scene.outcome],
        [['openRecoveryContainer'], 'handled'],
      );
    });

    it('F-0410 AC-16c: More Actions... has five items, six with Rebuild Container after Reload Window when a container exists, and the recovery item opens the recovery container', async () => {
      const found = await present(cloneFailed('fatal: no'), {
        target: undefined,
        windowKind: 'clone',
        failed: {containerId: 'c1', paused: false},
        errors: ['More Actions...'],
        picks: ['Edit devcontainer.json in Recovery Container'],
      });
      await found.flush();
      deepStrictEqual(found.calls.slice(1), [
        'later',
        'pick Pick an action to help resolve the problem.|Reload Window,Rebuild Container,Edit devcontainer.json in Recovery Container,Open Repository,Open Recent...,Open Documentation',
        'openRecoveryContainer',
      ]);
    });

    it('F-0410 AC-14: a window that is no clone in a volume is not offered the recovery container', async () => {
      const scene = await present(cloneFailed('fatal: no'), {
        windowKind: 'plain',
        errors: ['Retry'],
      });
      deepStrictEqual(scene.calls[0]?.includes('Recovery Container'), false);
    });
  });
});
