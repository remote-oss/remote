import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {
  devContainersOf,
  reopenInContainer,
  runLabelArguments,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {removeContainers} from '../windows/folder-windows.ts';
import {
  builtServiceLines,
  composeFolder,
  dockerRun,
  openedCompose,
  removeComposeContainers,
  serviceContainerOf,
} from '../windows/compose-support.ts';
import {userIdSyncs} from '../windows/platform-forms.ts';
import {
  featureBuilds,
  forgetImages,
  imagesOf,
  inspected,
  lockfileOf,
  metadataOf,
  readIn,
  runFeature,
  writeLocalFeature,
} from './features-support.ts';

const execFileAsync = promisify(execFile);

const SYNCS = userIdSyncs();

/** The ids of the Feature entries of the metadata, in order. */
function idsOf(entries: ReadonlyArray<Record<string, unknown>>): unknown[] {
  return entries
    .filter(entry => typeof entry.id === 'string')
    .map(entry => entry.id);
}

/** The Feature `user`, whose script makes the account `worker` with an id the host's user does not have. */
function writeUserFeature(folder: string): void {
  writeLocalFeature(folder, 'user', {
    script: 'adduser -D -u 4242 -s /bin/sh worker',
  });
}

describe('what a build with Features makes and keeps (card containers-93)', function () {
  this.timeout(1_800_000);
  const {build, reopen} = featureBuilds();

  it('F-0414 AC-29 (post-create-order): a Feature’s postCreateCommand finishes before the one of devcontainer.json starts', async () => {
    const built = await build(
      'c93-ac29',
      {
        features: {'./slow': {}},
        postCreateCommand: 'echo user >> /tmp/c93-order',
      },
      folder => {
        writeLocalFeature(folder, 'slow', {
          metadata: {
            postCreateCommand: 'sleep 3; echo feature >> /tmp/c93-order',
          },
        });
      },
    );
    async function lines(): Promise<string[]> {
      return (await readIn(built.containerId, '/tmp/c93-order').catch(() => ''))
        .split('\n')
        .filter(Boolean);
    }
    await waitFor(
      'both post-create commands to have run',
      async () => (await lines()).length === 2,
      60_000,
    );
    deepStrictEqual(await lines(), ['feature', 'user']);
  });

  it('F-0414 AC-30 (container-settings): privileged, capAdd, init and securityOpt of Features reach the container, with their variables', async () => {
    const built = await build(
      'c93-ac30',
      {features: {'./first': {}, './second': {}}},
      folder => {
        writeLocalFeature(folder, 'first', {
          metadata: {
            privileged: true,
            capAdd: ['SYS_PTRACE'],
            containerEnv: {C93_FIRST: 'one'},
          },
        });
        writeLocalFeature(folder, 'second', {
          metadata: {
            init: true,
            securityOpt: ['seccomp=unconfined'],
            containerEnv: {C93_SECOND: 'two'},
          },
        });
      },
    );
    const privileged = await inspected(
      built.containerId,
      '{{.HostConfig.Privileged}}',
    );
    const init = await inspected(built.containerId, '{{.HostConfig.Init}}');
    const capAdd = await inspected(
      built.containerId,
      '{{json .HostConfig.CapAdd}}',
    );
    const securityOpt = await inspected(
      built.containerId,
      '{{json .HostConfig.SecurityOpt}}',
    );
    const variables = await inspected(
      built.containerId,
      '{{json .Config.Env}}',
    );
    deepStrictEqual(
      [
        privileged,
        init,
        capAdd.includes('SYS_PTRACE'),
        securityOpt.includes('seccomp=unconfined'),
        variables.includes('C93_FIRST=one') &&
          variables.includes('C93_SECOND=two'),
      ],
      ['true', 'true', true, true, true],
    );
  });

  it('F-0414 AC-43 (order-edit-reuses): an edit that only changes overrideFeatureInstallOrder reuses the container, whose metadata order stays until a rebuild shows the new one', async () => {
    const built = await build(
      'c93-ac43',
      {features: {'./alpha': {}, './beta': {}}},
      folder => {
        writeLocalFeature(folder, 'alpha');
        writeLocalFeature(folder, 'beta');
      },
    );
    writeFileSync(
      path.join(built.folder, '.devcontainer', 'devcontainer.json'),
      JSON.stringify({
        image: variable('HARNESS_DEVCONTAINER_IMAGE'),
        runArgs: runLabelArguments(),
        features: {'./alpha': {}, './beta': {}},
        overrideFeatureInstallOrder: ['./beta'],
      }),
    );
    const again = await reopen(built, false);
    const reused = [
      again.containerId,
      idsOf(await metadataOf(again.containerId)),
    ];
    await reopenInContainer(
      again.window,
      600_000,
      'remote-containers.rebuildContainer',
    );
    const [rebuiltId = ''] = await devContainersOf(built.folder);
    deepStrictEqual(
      [reused, idsOf(await metadataOf(rebuiltId))],
      [
        [built.containerId, ['./alpha', './beta']],
        ['./beta', './alpha'],
      ],
    );
  });

  it('F-0414 AC-47 (device-id-volume): a volume named with ${devcontainerId} gets the same name when the container is built again', async () => {
    const names: string[] = [];
    const built = await build('c93-ac47', {features: {'./vol': {}}}, folder => {
      writeLocalFeature(folder, 'vol', {
        metadata: {
          mounts: [
            {
              source: 'c93-vol-${devcontainerId}',
              target: '/mnt/c93-vol',
              type: 'volume',
            },
          ],
        },
      });
    });
    const query =
      '{{range .Mounts}}{{if eq .Destination "/mnt/c93-vol"}}{{.Name}}{{end}}{{end}}';
    const first = await inspected(built.containerId, query);
    const again = await reopen(built, true);
    const second = await inspected(again.containerId, query);
    names.push(first, second);
    await removeContainers(built.folder);
    await execFileAsync('docker', ['volume', 'rm', '-f', ...new Set(names)]);
    deepStrictEqual(
      [
        names.length,
        names[0] === names[1],
        names[0]?.startsWith('c93-vol-'),
        names[0]?.includes('devcontainerId'),
      ],
      [2, true, true, false],
    );
  });

  it('F-0414 AC-48 (root-dotfile): a root .devcontainer.json with a registry Feature gets .devcontainer-lock.json next to it', async () => {
    const built = await build(
      'c93-ac48',
      {features: {[runFeature('lab-plain')]: {}}},
      folder => {
        writeFileSync(
          path.join(folder, '.devcontainer.json'),
          // The same configuration, as a root file.
          JSON.stringify({
            image: variable('HARNESS_DEVCONTAINER_IMAGE'),
            runArgs: runLabelArguments(),
            features: {[runFeature('lab-plain')]: {}},
          }),
        );
        rmSync(path.join(folder, '.devcontainer'), {recursive: true});
      },
    );
    deepStrictEqual(
      [
        Object.keys(
          lockfileOf(built.folder, '.devcontainer-lock.json')?.features ?? {},
        ),
        lockfileOf(built.folder),
      ],
      [[runFeature('lab-plain')], undefined],
    );
  });

  it('F-0414 AC-51 (image-tags): an image configuration with a Feature makes the -features image and, where the CLI syncs the account to the host’s ids, the -features-uid image, and runs the last of them; with updateRemoteUserUID false only the -features image', async () => {
    await forgetImages('vsc-c93-ac51a');
    await forgetImages('vsc-c93-ac51b');
    const synced = await build(
      'c93-ac51a',
      {features: {'./user': {}}, remoteUser: 'worker'},
      writeUserFeature,
    );
    const names = (await imagesOf('vsc-c93-ac51a')).map(each =>
      each.replace(/-[0-9a-f]{8,}/, '-<hash>'),
    );
    const runs = await inspected(synced.containerId, '{{.Config.Image}}');
    const unsynced = await build(
      'c93-ac51b',
      {
        features: {'./user': {}},
        remoteUser: 'worker',
        updateRemoteUserUID: false,
      },
      writeUserFeature,
    );
    deepStrictEqual(
      [
        names,
        runs.replace(/-[0-9a-f]{8,}/, '-<hash>'),
        (await imagesOf('vsc-c93-ac51b')).map(each =>
          each.replace(/-[0-9a-f]{8,}/, '-<hash>'),
        ),
        (await inspected(unsynced.containerId, '{{.Config.Image}}')).replace(
          /-[0-9a-f]{8,}/,
          '-<hash>',
        ),
      ],
      SYNCS
        ? [
            [
              'vsc-c93-ac51a-<hash>-features',
              'vsc-c93-ac51a-<hash>-features-uid',
            ],
            'vsc-c93-ac51a-<hash>-features-uid',
            ['vsc-c93-ac51b-<hash>-features'],
            'vsc-c93-ac51b-<hash>-features',
          ]
        : [
            ['vsc-c93-ac51a-<hash>-features'],
            'vsc-c93-ac51a-<hash>-features',
            ['vsc-c93-ac51b-<hash>-features'],
            'vsc-c93-ac51b-<hash>-features',
          ],
    );
  });

  it('F-0414 AC-52 (dockerfile-tags): a Dockerfile configuration with a Feature builds into vsc-<name>-<hash> and makes no -features image, and runs its -uid image where the CLI syncs the account to the host’s ids and the built image itself where it does not', async () => {
    await forgetImages('vsc-c93-ac52');
    const built = await build(
      'c93-ac52',
      {
        image: undefined,
        build: {dockerfile: 'Dockerfile'},
        features: {'./user': {}},
        remoteUser: 'worker',
      },
      folder => {
        writeFileSync(
          path.join(folder, '.devcontainer', 'Dockerfile'),
          `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}\n`,
        );
        writeUserFeature(folder);
      },
    );
    function strip(image: string): string {
      return image.replace(/-[0-9a-f]{8,}/, '-<hash>');
    }
    deepStrictEqual(
      [
        (await imagesOf('vsc-c93-ac52')).map(strip),
        strip(await inspected(built.containerId, '{{.Config.Image}}')),
      ],
      SYNCS
        ? [
            ['vsc-c93-ac52-<hash>', 'vsc-c93-ac52-<hash>-uid'],
            'vsc-c93-ac52-<hash>-uid',
          ]
        : [['vsc-c93-ac52-<hash>'], 'vsc-c93-ac52-<hash>'],
    );
  });

  it('F-0414 AC-53 (compose-build-service): a Compose service given by build: and one local Feature keeps Compose’s own image name, which holds the Dockerfile’s and the Feature’s effects, with the -uid image run where the CLI syncs the ids and no plain vsc- tag and no -features; with updateRemoteUserUID false, and with the sync where the CLI does not make a -uid image, there is no vsc- image and the Compose-named image runs', async () => {
    const results = [];
    for (const sync of [undefined, false]) {
      const name = `c93-ac53-${sync === undefined ? 'sync' : 'off'}`;
      await forgetImages(`vsc-${name}`);
      const folder = composeFolder({
        name,
        place: 'devcontainer',
        composeText: [
          'services:',
          ...builtServiceLines(
            'app',
            ['      context: .'],
            ['    volumes:', `      - "..:/workspaces/${name}"`],
          ),
          '',
        ].join('\n'),
        configuration: {
          features: {'./user': {}},
          remoteUser: 'worker',
          ...(sync === undefined ? {} : {updateRemoteUserUID: sync}),
        },
      });
      writeFileSync(
        path.join(folder, '.devcontainer', 'Dockerfile'),
        `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}\nRUN echo dockerfile > /dockerfile.marker\n`,
      );
      writeUserFeature(folder);
      try {
        const opened = await openedCompose(folder);
        const named = `${opened.project}-app`;
        const composeNamed =
          (
            await dockerRun('image', 'ls', '--format', '{{.Repository}}', named)
          ).trim() === named;
        const vscTags = (await imagesOf(`vsc-${name}`)).map(each =>
          each.replace(/-[0-9a-f]{8,}/, '-<hash>'),
        );
        const markers = await dockerRun(
          'run',
          '--rm',
          '--entrypoint',
          'sh',
          named,
          '-c',
          'cat /dockerfile.marker; test -f /usr/local/share/remote-oss-run/user.env && echo feature',
        );
        const running = await inspected(
          opened.containerId,
          '{{.Config.Image}}',
        );
        results.push({
          sync: sync ?? 'default',
          composeName: composeNamed,
          markers: markers.trim().split('\n'),
          vscTags,
          runsComposeImage: running.startsWith(named),
          runsUid: running.startsWith('vsc-')
            ? running.replace(/-[0-9a-f]{8,}/, '-<hash>')
            : '',
        });
      } finally {
        await removeComposeContainers();
      }
    }
    deepStrictEqual(results, [
      {
        sync: 'default',
        composeName: true,
        markers: ['dockerfile', 'feature'],
        vscTags: SYNCS ? [`vsc-c93-ac53-sync-<hash>-uid`] : [],
        runsComposeImage: !SYNCS,
        runsUid: SYNCS ? 'vsc-c93-ac53-sync-<hash>-uid' : '',
      },
      {
        sync: false,
        composeName: true,
        markers: ['dockerfile', 'feature'],
        vscTags: [],
        runsComposeImage: true,
        runsUid: '',
      },
    ]);
  });

  it('F-0414 AC-52 (compose-tags): a Compose configuration whose app service has an image and one local Feature builds into vsc-<name>-<hash>, which holds the Feature, and makes no -features image; the container runs its -uid image where the CLI syncs the account to the host’s ids and the built image itself where it does not, and db stays on its own image', async () => {
    await forgetImages('vsc-c93-ac52c');
    const folder = composeFolder({
      name: 'c93-ac52c',
      place: 'devcontainer',
      configuration: {features: {'./user': {}}, remoteUser: 'worker'},
    });
    writeUserFeature(folder);
    try {
      const opened = await openedCompose(folder);
      function strip(image: string): string {
        return image.replace(/-[0-9a-f]{8,}/, '-<hash>');
      }
      const names = await imagesOf('vsc-c93-ac52c');
      const plain = names.find(each => !each.endsWith('-uid')) ?? '';
      const database = await serviceContainerOf(opened.project, 'db');
      deepStrictEqual(
        [
          names.map(strip),
          strip(await inspected(opened.containerId, '{{.Config.Image}}')),
          await dockerRun(
            'run',
            '--rm',
            '--entrypoint',
            'sh',
            plain,
            '-c',
            'test -f /usr/local/share/remote-oss-run/user.env && echo marked',
          ),
          await inspected(database, '{{.Config.Image}}'),
        ],
        [
          SYNCS
            ? ['vsc-c93-ac52c-<hash>', 'vsc-c93-ac52c-<hash>-uid']
            : ['vsc-c93-ac52c-<hash>'],
          SYNCS ? 'vsc-c93-ac52c-<hash>-uid' : 'vsc-c93-ac52c-<hash>',
          'marked',
          variable('HARNESS_DEVCONTAINER_IMAGE'),
        ],
      );
    } finally {
      await removeComposeContainers();
    }
  });

  it('F-0414 AC-32 (compose-oci-local): a Compose configuration with an OCI and a local Feature beside an unrelated service puts both Features and devcontainer.metadata on the selected service’s container alone, and the lockfile has one entry, the OCI_FEATURE Feature’s', async () => {
    const OCI_FEATURE = runFeature('lab-plain');
    const markers = ['user.env', 'lab-plain.env'].map(
      file => `/usr/local/share/remote-oss-run/${file}`,
    );
    await forgetImages('vsc-c5458-ac32');
    const folder = composeFolder({
      name: 'c5458-ac32',
      place: 'devcontainer',
      configuration: {
        features: {[OCI_FEATURE]: {}, './user': {}},
        remoteUser: 'worker',
      },
    });
    writeUserFeature(folder);
    try {
      const opened = await openedCompose(folder);
      const database = await serviceContainerOf(opened.project, 'db');
      const label = '{{index .Config.Labels "devcontainer.metadata"}}';
      /** Which of the two Features' markers an image holds, in the order of `markers`. */
      async function markedIn(image: string): Promise<string> {
        return dockerRun(
          'run',
          '--rm',
          '--entrypoint',
          'sh',
          image,
          '-c',
          markers
            .map(file => `if test -f ${file}; then echo yes; else echo no; fi`)
            .join('; '),
        );
      }
      deepStrictEqual(
        [
          await markedIn(
            await inspected(opened.containerId, '{{.Config.Image}}'),
          ),
          (await inspected(opened.containerId, label)) !== '',
          await inspected(database, label),
          await inspected(database, '{{.Config.Image}}'),
          await markedIn(await inspected(database, '{{.Config.Image}}')),
          Object.keys(lockfileOf(folder)?.features ?? {}),
        ],
        [
          'yes\nyes',
          true,
          '',
          variable('HARNESS_DEVCONTAINER_IMAGE'),
          'no\nno',
          [OCI_FEATURE],
        ],
      );
    } finally {
      await removeComposeContainers();
    }
  });
});
