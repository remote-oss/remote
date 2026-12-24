import {deepStrictEqual} from 'node:assert';
import {decodeAuthority} from 'lib-authority';
import type {Failed, FailureReason} from 'lib-authority';
import type {DevContainerFolder} from '../../src/authority/payload.ts';
import {
  CONTAINERS_DEBIAN_EIGHT,
  type EditOuter,
  editOuterOf,
  failureDialogOf,
  quickPickOf,
} from '../../src/surfaces/failure-dialog.ts';
import {
  FAILURE_TEMPLATES,
  reasonText,
} from '../../src/surfaces/failure-strings.ts';

function identity(template: string): string {
  return template;
}

const TARGET: DevContainerFolder = {
  kind: 'folder',
  hostPath: '/w',
  localDocker: false,
  configFile: {
    $mid: 1,
    path: '/w/.devcontainer/devcontainer.json',
    scheme: 'file',
  },
};

/** A failure of `kind` that the dialog is asked to show. */
function failed(
  kind: string,
  reason?: FailureReason,
  diagnostics: readonly string[] = [],
): Failed {
  return {
    kind,
    ...(reason === undefined ? {} : {reason}),
    retryable: false,
    silent: false,
    userAlreadyNotified: false,
    hints: [],
    diagnostics,
  };
}

const RETRY = {label: 'Retry', action: 'retry'};
const EDIT = {
  label: 'Edit devcontainer.json Locally',
  action: 'editLocally',
  folder: TARGET,
};
const MORE = {label: 'More Actions...', action: 'moreActions'};

describe('the failure dialog (card containers-11)', () => {
  it("F-0410 AC-1: a setup failure's dialog has no message, the reason as detail, and Retry, Edit, More Actions", () => {
    deepStrictEqual(
      failureDialogOf(
        failed('containerSetupFailed', {id: 'S034'}),
        TARGET,
        identity,
      ),
      {
        message: '',
        detail: 'An error occurred setting up the container.',
        buttons: [RETRY, EDIT, MORE],
      },
    );
  });

  it("F-0301 AC-11 (card containers-57): an invalid configuration's dialog has no message, S081 with the path as detail, and the same three buttons", () => {
    deepStrictEqual(
      failureDialogOf(
        failed('configurationInvalid', {
          id: 'S081',
          values: ['/w/.devcontainer/devcontainer.json'],
        }),
        TARGET,
        identity,
      ),
      {
        message: '',
        detail: 'Configuration "/w/.devcontainer/devcontainer.json" not valid.',
        buttons: [RETRY, EDIT, MORE],
      },
    );
  });

  it('F-0410 AC-11, AC-12: S018 and S019 reach the detail', () => {
    deepStrictEqual(
      ['S018', 'S019'].map(
        stringId =>
          failureDialogOf(
            failed('containerSetupFailed', {id: stringId}),
            TARGET,
            identity,
          ).detail,
      ),
      [FAILURE_TEMPLATES.S018, FAILURE_TEMPLATES.S019],
    );
  });

  it("F-0202 AC-8, F-0201 AC-36, 7.E14, 7.E16: the second check's reasons use the same dialog", () => {
    deepStrictEqual(
      ['S144', 'S339', 'S104'].map(stringId =>
        failureDialogOf(
          failed('engineCheckFailed', {id: stringId}),
          TARGET,
          identity,
        ),
      ),
      [
        {
          message: '',
          detail: FAILURE_TEMPLATES.S144,
          buttons: [RETRY, EDIT, MORE],
        },
        {
          message: '',
          detail: FAILURE_TEMPLATES.S339,
          buttons: [RETRY, EDIT, MORE],
        },
        {
          message: '',
          detail: FAILURE_TEMPLATES.S104,
          buttons: [RETRY, EDIT, MORE],
        },
      ],
    );
  });

  it('F-0414 AC-19: a disallowed Feature with an address has S059 as its message, S275 as its detail and the buttons Learn More, Edit and More Actions in that order', () => {
    const dialog = failureDialogOf(
      {
        ...failed('disallowedFeature', {id: 'S059', values: ['ghcr.io/o/f:1']}),
        hints: [
          {
            status: 'disallowedFeature',
            message: 'ghcr.io/o/f:1',
            mitigations: [],
            resources: ['https://example.org/f'],
          },
        ],
      },
      TARGET,
      identity,
    );
    deepStrictEqual(
      [
        dialog.message,
        dialog.detail,
        dialog.buttons.map(button => button.label),
      ],
      [
        "Cannot use the 'ghcr.io/o/f:1' feature since it was reported to be problematic.",
        FAILURE_TEMPLATES.S275,
        ['Learn More', EDIT.label, 'More Actions...'],
      ],
    );
  });

  it('F-0414 AC-49: a disallowed Feature with no address has the buttons Edit and More Actions only', () => {
    const dialog = failureDialogOf(
      failed('disallowedFeature', {id: 'S059', values: ['ghcr.io/o/f:1']}),
      TARGET,
      identity,
    );
    deepStrictEqual(
      dialog.buttons.map(button => button.label),
      [EDIT.label, 'More Actions...'],
    );
  });

  it('F-0414 AC-21: a disallowed Feature that stopped a running container has S060 as its message', () => {
    deepStrictEqual(
      failureDialogOf(
        failed('disallowedFeature', {id: 'S060', values: ['ghcr.io/o/f:1']}),
        TARGET,
        identity,
      ).message,
      "Cannot use the 'ghcr.io/o/f:1' feature since it was reported to be problematic. The existing dev container was stopped.",
    );
  });

  it("F-0503 7.E1: the requirements failure has S346 as its message and the check's text as detail", () => {
    const dialog = failureDialogOf(
      failed('requirementsNotMet', {text: 'Error: Missing GLIBC'}),
      TARGET,
      identity,
    );
    deepStrictEqual(
      [dialog.message, dialog.detail],
      [FAILURE_TEMPLATES.S346, 'Error: Missing GLIBC'],
    );
  });

  it('F-0503 AC-31, AC-32: an unsupported machine names its architecture, in the Alpine text or the other', () => {
    deepStrictEqual(
      [
        failed('unsupportedPlatform', {id: 'S031', values: ['armv7l']}),
        failed('unsupportedPlatform', {id: 'S359', values: ['armv7l']}),
      ].map(each => failureDialogOf(each, TARGET, identity).detail),
      [
        "Alpine Linux is not supported on the hardware architecture 'armv7l' of the container.",
        "The hardware architecture 'armv7l' of the container is not supported.",
      ],
    );
  });

  it('contracts: a value of a reason that is itself a string of the table is resolved in turn', () => {
    deepStrictEqual(
      failureDialogOf(
        failed('unsupportedPlatform', {
          id: 'S359',
          values: [{id: 'S297', values: []}],
        }),
        TARGET,
        identity,
      ).detail,
      "The hardware architecture 'Retry' of the container is not supported.",
    );
  });

  it('F-0410: a malformed authority has no Edit button and S034 as detail', () => {
    deepStrictEqual(
      failureDialogOf(failed('malformedAuthority'), undefined, identity),
      {
        message: '',
        detail: FAILURE_TEMPLATES.S034,
        buttons: [RETRY, MORE],
      },
    );
  });

  it("F-0503 7.E1: the requirements failure's buttons are Learn More, Edit and More Actions, with no Retry", () => {
    deepStrictEqual(
      failureDialogOf(
        failed('requirementsNotMet', {text: 'x'}),
        TARGET,
        identity,
      ).buttons,
      [{label: 'Learn More', action: 'learnMore'}, EDIT, MORE],
    );
  });

  it('F-0412 AC-12: the obsolete Debian failure has S343 as its detail and the buttons Retry (passed first, the primary) then Edit, Learn More with our address and More Actions; without a target there is no Edit', () => {
    const obsolete = failed('buildFailed', {id: 'S343'});
    deepStrictEqual(
      [
        failureDialogOf(obsolete, TARGET, identity),
        failureDialogOf(obsolete, undefined, identity).buttons,
      ],
      [
        {
          message: '',
          detail: FAILURE_TEMPLATES.S343,
          buttons: [
            RETRY,
            EDIT,
            {
              label: 'Learn More',
              action: 'learnMore',
              address: CONTAINERS_DEBIAN_EIGHT,
            },
            MORE,
          ],
        },
        [
          RETRY,
          {
            label: 'Learn More',
            action: 'learnMore',
            address: CONTAINERS_DEBIAN_EIGHT,
          },
          MORE,
        ],
      ],
    );
  });

  it('F-0412 AC-25: a build failure with the generic reason shows the generic dialog, S343 or not', () => {
    deepStrictEqual(
      failureDialogOf(failed('buildFailed', {id: 'S034'}), TARGET, identity),
      {
        message: '',
        detail: FAILURE_TEMPLATES.S034,
        buttons: [RETRY, EDIT, MORE],
      },
    );
  });

  it("F-0503 7.E1: without a target there's no Edit", () => {
    deepStrictEqual(
      failureDialogOf(
        failed('requirementsNotMet', {text: 'x'}),
        undefined,
        identity,
      ).buttons,
      [{label: 'Learn More', action: 'learnMore'}, MORE],
    );
  });

  it("F-0410 S158: {0} is the configuration's base name", () => {
    const target: DevContainerFolder = {
      ...TARGET,
      configFile: {$mid: 1, path: '/w/.devcontainer.json', scheme: 'file'},
    };
    deepStrictEqual(
      failureDialogOf(
        failed('containerSetupFailed', {id: 'S034'}),
        target,
        identity,
      ).buttons[1]?.label,
      'Edit .devcontainer.json Locally',
    );
  });

  it('R-26: no diagnostics reach the dialog', () => {
    const dialog = failureDialogOf(
      failed('containerSetupFailed', {id: 'S034'}, ['token=SECRET']),
      TARGET,
      identity,
    );
    deepStrictEqual(JSON.stringify(dialog).includes('SECRET'), false);
  });

  it('F-0202 AC-9: the quick pick', () => {
    deepStrictEqual(quickPickOf(TARGET, false, identity), {
      placeholder: 'Pick an action to help resolve the problem.',
      items: [
        {label: 'Reload Window', action: 'reload'},
        EDIT,
        {label: 'Open Recent...', action: 'openRecent'},
        {label: 'Open Documentation', action: 'openDocumentation'},
      ],
    });
  });

  it('F-0409 AC-34, ruling 14: the quick pick offers Rebuild Container second when the failed connect found a container', () => {
    deepStrictEqual(
      [
        quickPickOf(TARGET, true, identity).items,
        quickPickOf(undefined, true, identity).items.map(item => item.label),
      ],
      [
        [
          {label: 'Reload Window', action: 'reload'},
          {label: 'Rebuild Container', action: 'rebuild'},
          EDIT,
          {label: 'Open Recent...', action: 'openRecent'},
          {label: 'Open Documentation', action: 'openDocumentation'},
        ],
        [
          'Reload Window',
          'Rebuild Container',
          'Open Recent...',
          'Open Documentation',
        ],
      ],
    );
  });

  it('F-0410: the quick pick without a target', () => {
    deepStrictEqual(
      quickPickOf(undefined, false, identity).items.map(item => item.label),
      ['Reload Window', 'Open Recent...', 'Open Documentation'],
    );
  });
});

describe('the text of a failure’s reason (card containers-11)', () => {
  it('contracts: a failure with no reason has no text', () => {
    deepStrictEqual(
      [
        reasonText(undefined, template => template),
        reasonText({text: 'x'}, template => template),
      ],
      ['', 'x'],
    );
  });
});

describe('the failure dialog of a window reached through WSL (card #6024)', () => {
  const WSL_OUTER: EditOuter = {
    kind: 'wsl',
    authority: 'wsl+Ubuntu',
    distro: 'Ubuntu',
  };
  const SSH_OUTER: EditOuter = {kind: 'ssh', authority: 'ssh-remote+box'};
  const failure = failed('containerSetupFailed', {id: 'S034'});

  /** The labels of the buttons of the dialog for a window reached through `outer`. */
  function buttonLabels(outer?: EditOuter): string[] {
    return failureDialogOf(
      failure,
      TARGET,
      identity,
      'plain',
      outer,
    ).buttons.map(button => button.label);
  }

  /** The labels of the items of the quick pick for a window reached through `outer`. */
  function itemLabels(outer?: EditOuter): string[] {
    return quickPickOf(TARGET, false, identity, 'plain', outer).items.map(
      item => item.label,
    );
  }

  it('F-0410 AC-23 (c6024-wsl-dialog): the single edit button reads Edit devcontainer.json in WSL, and goes back through the distro', () => {
    const dialog = failureDialogOf(
      failure,
      TARGET,
      identity,
      'plain',
      WSL_OUTER,
    );
    deepStrictEqual(
      [dialog.buttons.length, dialog.buttons[1]],
      [
        3,
        {
          label: 'Edit devcontainer.json in WSL',
          action: 'editInWsl',
          folder: TARGET,
          authority: 'wsl+Ubuntu',
        },
      ],
    );
  });

  it('F-0410 AC-23 (c6024-wsl-pick): More Actions offers Locally and in WSL together, in that order, in Edit’s place', () => {
    deepStrictEqual(itemLabels(WSL_OUTER), [
      'Reload Window',
      'Edit devcontainer.json Locally',
      'Edit devcontainer.json in WSL',
      'Open Recent...',
      'Open Documentation',
    ]);
  });

  it('F-0202 AC-27 (c6024-ssh-unchanged): a window reached through SSH keeps its one edit button and item', () => {
    deepStrictEqual(
      [
        buttonLabels(SSH_OUTER)[1],
        itemLabels(SSH_OUTER).filter(label => label.startsWith('Edit')),
      ],
      ['Edit devcontainer.json in SSH', ['Edit devcontainer.json in SSH']],
    );
  });

  it('F-0410 AC-1 (c6024-local-unchanged): a window reached through no remote keeps its one Locally button and item', () => {
    deepStrictEqual(
      [
        buttonLabels()[1],
        itemLabels().filter(label => label.startsWith('Edit')),
      ],
      ['Edit devcontainer.json Locally', ['Edit devcontainer.json Locally']],
    );
  });

  it('F-0410 AC-26 (c6025-wsl-clone): a clone in a volume reached through WSL has the dialog of the local clone, with the four buttons, Edit in Recovery Container among them, and never Edit in WSL', () => {
    const local = failureDialogOf(failure, undefined, identity, 'clone');
    deepStrictEqual(
      [
        failureDialogOf(failure, undefined, identity, 'clone', WSL_OUTER),
        local.buttons.map(button => button.label),
      ],
      [
        local,
        [
          'Retry',
          'Edit devcontainer.json in Recovery Container',
          'Close Remote',
          'More Actions...',
        ],
      ],
    );
  });

  it('F-0410 AC-23 (c6024-wsl-outer): a wsl+Ubuntu authority gives the WSL outer, an SSH one the SSH outer, and none or another family none', () => {
    function outerOf(authority: string): EditOuter | undefined {
      const decoded = decodeAuthority(authority);
      return 'family' in decoded ? editOuterOf(decoded) : undefined;
    }
    deepStrictEqual(
      [
        outerOf('wsl+Ubuntu'),
        outerOf('ssh-remote+box'),
        outerOf('dev-container+7b7d'),
        editOuterOf(undefined),
      ],
      [WSL_OUTER, SSH_OUTER, undefined, undefined],
    );
  });
});
