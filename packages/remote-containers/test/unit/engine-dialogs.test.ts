import {deepStrictEqual} from 'node:assert';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {parse} from 'yaml';
import {
  BUTTON_LINKS,
  checkHostOf,
  dashHostDialogOf,
  dialogOf,
  ENGINE_LINKS,
  ENGINE_TEMPLATES,
  missingCliPlaceOf,
} from '../../src/surfaces/engine-dialogs.ts';

const BUNDLE = JSON.parse(
  readFileSync(
    path.join(import.meta.dirname, '..', '..', 'l10n', 'bundle.l10n.json'),
    'utf8',
  ),
) as Record<string, string>;

function identity(template: string): string {
  return template;
}

describe('the dialogs of the first check', () => {
  for (const [outcome, written, expected] of [
    [
      'notFound',
      'dk',
      {
        message: 'Docker version 17.12.0 or later required.',
        detail: "Command not found: 'dk'. Check the license for details.",
        buttons: ['Install', 'License'],
      },
    ],
    [
      'notFound',
      'docker',
      {
        message: 'Docker version 17.12.0 or later required.',
        detail: 'Check the license for details.',
        buttons: ['Install', 'License'],
      },
    ],
    [
      'permission',
      'dk',
      {
        message: "Current user does not have permission to run 'docker'.",
        detail: "Try adding the user to the 'docker' group.",
        buttons: ['Documentation'],
      },
    ],
    [
      'tooOld',
      'docker',
      {
        message: 'Docker version 17.12.0 or later required.',
        detail: 'Check the license for details.',
        buttons: ['Install', 'License', 'Ignore'],
      },
    ],
    [
      'engineError',
      'docker',
      {
        message: 'Docker returned an error.',
        detail: 'Make sure the Docker daemon is running.',
        buttons: ['Show Log'],
      },
    ],
  ] as const) {
    it(`F-0201 3.4: ${outcome} for ${written} shows its texts and buttons`, () => {
      const dialog = dialogOf(outcome, written, identity, 'local');
      deepStrictEqual(
        {
          message: dialog.message,
          detail: dialog.detail,
          buttons: dialog.buttons.map(button => button.label),
        },
        expected,
      );
    });
  }

  it('F-0201 3.4: every text of the dialogs is a key of the default bundle', () => {
    deepStrictEqual(
      Object.values(ENGINE_TEMPLATES).filter(text => !(text in BUNDLE)),
      [],
    );
  });

  it('R-31: every address is https and names neither aka.ms nor microsoft.com', () => {
    deepStrictEqual(
      Object.values(ENGINE_LINKS).filter(
        address =>
          !address.startsWith('https://') ||
          address.includes('aka.ms') ||
          address.includes('microsoft.com'),
      ),
      [],
    );
  });

  it('R-31: Install, License and the two Documentation buttons open exactly the four addresses', () => {
    deepStrictEqual(BUTTON_LINKS, {
      openInstall: ENGINE_LINKS.install,
      openLicence: ENGINE_LINKS.licence,
      openPermission: ENGINE_LINKS.permission,
      openCompose: ENGINE_LINKS.compose,
    });
  });

  it('R-31, F-0201 BR-16: the conformance identity and link prompt name exactly the four addresses (#3767)', () => {
    const conformance = path.join(
      import.meta.dirname,
      '..',
      '..',
      '..',
      '..',
      'tests',
      'conformance',
      'packages',
      'remote-containers',
    );
    const identity = parse(
      readFileSync(path.join(conformance, 'identity.yaml'), 'utf8'),
    ) as {reimplementation: {equivalents: Array<{ours: string; why: string}>}};
    const rules = JSON.parse(
      readFileSync(path.join(conformance, 'rules.json'), 'utf8'),
    ) as {LINK_PROMPT: {urls: string[]}};
    const addresses = Object.values(ENGINE_LINKS).sort();
    deepStrictEqual(
      {
        equivalents: identity.reimplementation.equivalents
          .filter(entry => entry.why === 'R-31; F-0201 BR-16')
          .map(entry => entry.ours)
          .sort(),
        linkPrompt: [...rules.LINK_PROMPT.urls].sort(),
      },
      {equivalents: addresses, linkPrompt: addresses},
    );
  });
});

describe('the dialogs of an ssh Docker host (card containers-173)', () => {
  it('F-0205 AC-7, AC-44, AC-12a: each has its message, its detail and Show Log', () => {
    deepStrictEqual(
      [
        dialogOf('sshDenied', 'docker', identity, 'local'),
        dialogOf('sshTooMany', 'docker', identity, 'local'),
        dashHostDialogOf('-badhost', identity),
      ].map(dialog => [
        dialog.message,
        dialog.detail,
        dialog.buttons.map(button => [button.label, button.action]),
      ]),
      [
        [
          "Cannot connect to Docker daemon using 'ssh'.",
          'Make sure public/private keys are set up for connecting without keyboard interaction.',
          [['Show Log', 'showLog']],
        ],
        [
          "Cannot connect to Docker daemon using 'ssh'. Make sure public/private keys are set up for connecting without keyboard interaction.",
          '',
          [['Show Log', 'showLog']],
        ],
        [
          'Hostname must not start with a dash: -badhost',
          '',
          [['Show Log', 'showLog']],
        ],
      ],
    );
  });
});

describe('the dialog of a Docker program that is not there, by where the window is (card #4902)', () => {
  it('F-0201 BR-11: a Remote - WSL window checks in its distro, an SSH or Tunnels window on its host, and a local or container window of any kind on this machine', () => {
    deepStrictEqual(
      [
        undefined,
        'dev-container',
        'attached-container',
        'k8s-container',
        'wsl',
        'ssh-remote',
        'tunnel',
      ].map(checkHostOf),
      ['local', 'local', 'local', 'local', 'distro', 'remote', 'remote'],
    );
  });

  it("F-0201 BR-11, AC-56, F-0207 7.E9: a check on this machine is windows on Windows and local elsewhere, on a remote host remote, in a WSL window's distro wsl, and in the distro of executeInWSL windows", () => {
    deepStrictEqual(
      [
        missingCliPlaceOf('local', 'win32'),
        missingCliPlaceOf('local', 'linux'),
        missingCliPlaceOf('remote', 'win32'),
        missingCliPlaceOf('distro', 'win32'),
        missingCliPlaceOf('settingsDistro', 'win32'),
        missingCliPlaceOf('settingsDistro', 'linux'),
      ],
      ['windows', 'local', 'remote', 'wsl', 'windows', 'windows'],
    );
  });

  it('F-0201 BR-11, 7.E9, 7.E10, 7.E13: a remote window shows S145 with the value unless it is docker and OK alone; a Windows window the info dialog S116, S132 with Install that runs Install Docker in WSL, a WSL window the same dialog with Install that opens the install page; a local window elsewhere 7.E1', () => {
    deepStrictEqual(
      (
        [
          ['remote', 'dk'],
          ['remote', 'docker'],
          ['windows', 'dk'],
          ['wsl', '/nonexistent/docker'],
          ['local', 'dk'],
        ] as const
      ).map(([place, written]) => {
        const dialog = dialogOf('notFound', written, identity, place);
        return [
          dialog.icon,
          dialog.message,
          dialog.detail,
          dialog.buttons.map(button => [button.label, button.action]),
        ];
      }),
      [
        [
          'error',
          'Docker version 17.12.0 or later required on remote host.',
          "Command not found: 'dk'.",
          [['OK', 'close']],
        ],
        [
          'error',
          'Docker version 17.12.0 or later required on remote host.',
          '',
          [['OK', 'close']],
        ],
        [
          'info',
          'Dev Containers require Docker to run.',
          'Do you want to install Docker in WSL?',
          [['Install', 'installInWSL']],
        ],
        [
          'info',
          'Dev Containers require Docker to run.',
          'Do you want to install Docker in WSL?',
          [['Install', 'openInstall']],
        ],
        [
          'error',
          'Docker version 17.12.0 or later required.',
          "Command not found: 'dk'. Check the license for details.",
          [
            ['Install', 'openInstall'],
            ['License', 'openLicence'],
          ],
        ],
      ],
    );
  });

  it('F-0201 BR-11: a remote window shows the dialog of any other outcome as a local one does', () => {
    deepStrictEqual(
      dialogOf('tooOld', 'docker', identity, 'remote'),
      dialogOf('tooOld', 'docker', identity, 'local'),
    );
  });
});
