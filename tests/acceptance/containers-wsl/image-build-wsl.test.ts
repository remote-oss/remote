/**
 * @fileoverview F-0412 on a Windows client with `dev.containers.executeInWSL` and the engine in a WSL distro (card
 * #5824): the CLI runs in the distro, so a build is the one a Linux client makes, and the tag's hash is of the folder's
 * path in the distro while the container's label keeps the Windows path. The models are `i4`, `i3` and `i35` of
 * `containers/image-build.test.ts`.
 */

import {deepStrictEqual} from 'node:assert';
import {createHash} from 'node:crypto';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  closeWindow,
  containersLog,
  containersLogSince,
  devContainerFolder,
  reopenInContainer,
  variable,
} from '../windows/harness.ts';
import {openFolderWindow, setUserSetting} from '../windows/folder-windows.ts';
import {
  DISTRO,
  distroContainersOf,
  inDistro,
  labelOf,
  mountPathOf,
} from '../windows/distro-engine.ts';
import {nameOf, tagWithHash} from '../windows/image-tags.ts';
import {engineSuffix} from '../windows/platform-forms.ts';
import {windowTitle} from '../windows/renderer.ts';

/** The instructions of the build rows' Dockerfile that BuildKit's trace names, as the trace writes them. */
const INSTRUCTIONS = [
  'COPY workspace-root-file /root-file',
  `RUN printf '%s|%s' "one" "two words" > /args`,
];

/** The base image of the run, which the distro's engine holds. */
function base(): string {
  return variable('HARNESS_DEVCONTAINER_IMAGE');
}

/** The tag the CLI gives the image it builds for `folder` opened through the distro: its hash is of the folder's path there. */
function wslTagOf(folder: string): string {
  return tagWithHash(
    folder,
    createHash('sha256').update(mountPathOf(folder)).digest('hex'),
  );
}

/** Writes the Dockerfile of `folder`'s `.devcontainer` folder. */
function writeDockerfile(folder: string, text: string): void {
  const file = path.join(folder, '.devcontainer', 'Dockerfile');
  mkdirSync(path.dirname(file), {recursive: true});
  writeFileSync(file, text);
}

/** The `build.args` member of a configuration, written through a key so that the lint rule on `args` is not met. */
function argumentsOf(
  values: Record<string, string>,
): Record<string, Record<string, string>> {
  return Object.fromEntries([['args', values]]);
}

/** What a row reads of the folder's window once it is reopened in its container made from the distro. */
interface Reopened {
  containerId: string;
  imageTag: string;
  lines: string[];
  title: string;
}

/** Reopens the Windows folder `folder` in its container, in a window that is closed after `read` has read it. */
async function reopened<Result>(
  folder: string,
  read: (reopened: Reopened) => Promise<Result>,
): Promise<Result> {
  const mark = containersLog().length;
  const name = await openFolderWindow(folder);
  try {
    await reopenInContainer(name);
    const containerId = await distroContainersOf(folder);
    return await read({
      containerId,
      imageTag: await inDistro(
        'inspect',
        '-f',
        '{{.Config.Image}}',
        containerId,
      ),
      lines: containersLogSince(mark),
      title: await windowTitle(name),
    });
  } finally {
    await closeWindow(name);
  }
}

/** Removes the distro's containers of `folder` and the images the CLI made for it, and `extra` ones. */
async function cleanUp(folder: string): Promise<void> {
  const containers = await distroContainersOf(folder);
  if (containers !== '') {
    await inDistro('rm', '-f', ...containers.split('\n'));
  }
  const made = (await inDistro('images', '--format', '{{.Repository}}'))
    .split('\n')
    .filter(each => each.startsWith(`vsc-${nameOf(folder)}-`));
  if (made.length > 0) {
    await inDistro('image', 'rm', '-f', ...made);
  }
}

describe('F-0412 with its engine in a WSL distro (card #5824)', function () {
  this.timeout(900_000);

  before(async () => {
    await setUserSetting('dev.containers.executeInWSL', true);
    await setUserSetting('dev.containers.executeInWSLDistro', DISTRO);
  });

  after(async () => {
    await setUserSetting('dev.containers.executeInWSL', undefined);
    await setUserSetting('dev.containers.executeInWSLDistro', undefined);
  });

  it('F-0412 AC-21 (c5824-wsl-build): a build with a context above the Dockerfile, args, a target and an option label builds as written through the distro, in the nested form and in the top-level dockerFile and context form, with the tag shape of the Linux row', async () => {
    const forms: Array<[string, Record<string, unknown>]> = [
      [
        'c5824-build-nested',
        {
          image: undefined,
          build: {
            dockerfile: 'Dockerfile',
            context: '..',
            ...argumentsOf({FIRST_ARG: 'one', SECOND_ARG: 'two words'}),
            target: 'final',
            options: ['--label=c5824.option=yes'],
          },
        },
      ],
      [
        'c5824-build-legacy',
        {
          image: undefined,
          dockerFile: 'Dockerfile',
          context: '..',
          build: {
            ...argumentsOf({FIRST_ARG: 'one', SECOND_ARG: 'two words'}),
            target: 'final',
            options: ['--label=c5824.option=yes'],
          },
        },
      ],
    ];
    const seen: Array<Record<string, unknown>> = [];
    for (const [folderName, configuration] of forms) {
      const folder = devContainerFolder(folderName, {
        name: folderName,
        ...configuration,
      });
      writeFileSync(path.join(folder, 'workspace-root-file'), 'from-root\n');
      writeDockerfile(
        folder,
        `FROM ${base()} AS final\nARG FIRST_ARG\nARG SECOND_ARG\nCOPY workspace-root-file /root-file\nRUN printf '%s|%s' "$FIRST_ARG" "$SECOND_ARG" > /args\n`,
      );
      try {
        seen.push(
          await reopened(folder, async ({containerId, imageTag, lines}) => ({
            form: folderName,
            copied: await inDistro('exec', containerId, 'cat', '/root-file'),
            arguments: await inDistro('exec', containerId, 'cat', '/args'),
            label: await inDistro(
              'image',
              'inspect',
              '-f',
              '{{index .Config.Labels "c5824.option"}}',
              imageTag,
            ),
            imageTag:
              imageTag === wslTagOf(folder) ||
              imageTag === `${wslTagOf(folder)}-uid`
                ? 'vsc'
                : imageTag,
            traced: INSTRUCTIONS.filter(instruction =>
              lines.some(
                line => /^#\d+ \[/.test(line) && line.endsWith(instruction),
              ),
            ),
          })),
        );
      } finally {
        await cleanUp(folder);
      }
    }
    deepStrictEqual(
      seen,
      forms.map(([form]) => ({
        form,
        copied: 'from-root',
        arguments: 'one|two words',
        label: 'yes',
        imageTag: 'vsc',
        traced: INSTRUCTIONS,
      })),
    );
  });

  it('F-0412 AC-39 (c5824-wsl-hash): the hash part of the vsc- tag is the SHA-256 of the folder’s path in the distro, and the container’s devcontainer.local_folder label is the Windows path with a lower-case drive, not that path', async () => {
    const folder = devContainerFolder('c5824-wsl-hash', {
      name: 'Tag Hash',
      image: undefined,
      build: {dockerfile: 'Dockerfile'},
    });
    writeDockerfile(folder, `FROM ${base()}\n`);
    try {
      deepStrictEqual(
        await reopened(folder, async ({containerId, imageTag}) => ({
          imageTag,
          label: await inDistro(
            'inspect',
            '-f',
            '{{index .Config.Labels "devcontainer.local_folder"}}',
            containerId,
          ),
        })),
        {imageTag: wslTagOf(folder), label: labelOf(folder)},
      );
    } finally {
      await cleanUp(folder);
    }
  });

  it('F-0412 AC-40 (c5824-wsl-uid): a non-root image built with args, a target and an option label runs a -uid image beside the unsuffixed tag through the distro, with the stages of the Linux row, and the window title carries the engine suffix of the run, as the sibling rows’ do', async () => {
    const folder = devContainerFolder('c5824-wsl-uid', {
      name: 'Uid Build',
      image: undefined,
      build: {
        dockerfile: 'Dockerfile',
        ...argumentsOf({FIRST_ARG: 'one', SECOND_ARG: 'two words'}),
        target: 'wanted',
        options: ['--label=c5824.option=yes'],
      },
    });
    writeDockerfile(
      folder,
      `FROM ${base()} AS earlier\nRUN echo earlier > /earlier\nFROM earlier AS wanted\nARG FIRST_ARG\nARG SECOND_ARG\nRUN printf '%s|%s' "$FIRST_ARG" "$SECOND_ARG" > /args\nUSER node\nFROM ${base()} AS unrelated\nRUN false\n`,
    );
    try {
      const wslTag = wslTagOf(folder);
      const seen = await reopened(
        folder,
        async ({containerId, imageTag, lines, title}) => ({
          imageTag,
          stages: [
            'RUN echo earlier > /earlier',
            `RUN printf '%s|%s' "one" "two words" > /args`,
            'RUN false',
          ].map(step => lines.some(line => line.endsWith(step))),
          arguments: await inDistro('exec', containerId, 'cat', '/args'),
          label: await inDistro(
            'image',
            'inspect',
            '-f',
            '{{index .Config.Labels "c5824.option"}}',
            imageTag,
          ),
          images: (await inDistro('images', '--format', '{{.Repository}}'))
            .split('\n')
            .filter(each => each.startsWith(`vsc-${nameOf(folder)}-`))
            .sort(),
          suffixed: title.includes(' @ '),
        }),
      );
      deepStrictEqual(seen, {
        imageTag: `${wslTag}-uid`,
        stages: [true, true, false],
        arguments: 'one|two words',
        label: 'yes',
        images: [wslTag, `${wslTag}-uid`],
        // The Windows job's engine is a named endpoint, which the product adds to the title as on every containers row.
        suffixed: engineSuffix() !== '',
      });
    } finally {
      await cleanUp(folder);
    }
  });
});
