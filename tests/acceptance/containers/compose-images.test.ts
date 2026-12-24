/**
 * @fileoverview The images and services of a Compose start (F-0413 AC-42, AC-70): the tag of the image that the UID
 * update builds for a picked service, for four workspace folder names, and the services that `runServices` starts of a
 * file with profiles.
 */

import {deepStrictEqual} from 'node:assert';
import {windowTitle} from '../windows/renderer.ts';
import {closeWindow} from '../windows/harness.ts';
import {
  composeFolder,
  docker,
  openedCompose,
  removeComposeContainers,
  runningServicesOf,
  serviceLines,
} from '../windows/compose-support.ts';
import {imageWithUser} from '../windows/user-image.ts';

describe('the images and services of a Compose start (F-0413 5.0 step 4, 6.3 step 7)', function () {
  this.timeout(600_000);

  afterEach(async () => {
    await removeComposeContainers();
  });

  /** The lines of the service `name` with the profile `profile` when it has one, from `image` when it is given, and mounting the workspace. */
  function serviceOf(
    name: string,
    workspace: string,
    options: {image?: string; profile?: string} = {},
  ): string[] {
    return serviceLines(name, [
      ...(options.profile === undefined
        ? []
        : [`    profiles: ["${options.profile}"]`]),
      ...(name === 'app'
        ? ['    volumes:', `      - "..:/workspaces/${workspace}"`]
        : []),
    ]).map(line =>
      options.image !== undefined && line.startsWith('    image:')
        ? `    image: ${options.image}`
        : line,
    );
  }

  it('F-0413 AC-42 (c5868-uid-tag): the image the UID update builds is tagged vsc- and the workspace folder’s name lowercased, with a space and a symbol dropped, a dot and an underscore kept, an accented letter dropped and a leading underscore dropped', async () => {
    const image = await imageWithUser('c5868-user');
    const cases: Array<[string, RegExp]> = [
      ['F0413 My.App', /^vsc-f0413my\.app-[0-9a-f]{64}-uid(:latest)?$/u],
      ['F0413Rv5+Tst@x_y', /^vsc-f0413rv5tstx_y-/u],
      ['F0413Ü', /^vsc-f0413-/u],
      ['_F0413lead', /^vsc-f0413lead-/u],
    ];
    const tagged: Array<{folder: string; image: string; matches: boolean}> = [];
    try {
      for (const [folderName, pattern] of cases) {
        const name = `c5868/${folderName}`;
        const folder = composeFolder({
          name,
          place: 'devcontainer',
          composeText: [
            'services:',
            ...serviceOf('app', name, {image}),
            ...serviceOf('db', name),
            '',
          ].join('\n'),
        });
        const opened = await openedCompose(folder);
        const used = await docker(
          'inspect',
          '-f',
          '{{.Config.Image}}',
          opened.containerId,
        );
        await closeWindow(opened.name);
        await removeComposeContainers();
        if (used !== image) {
          await docker('image', 'rm', '--force', used);
        }
        tagged.push({
          folder: folderName,
          image: used,
          matches: pattern.test(used),
        });
      }
    } finally {
      await docker('image', 'rm', '--force', image);
    }
    deepStrictEqual(
      tagged.map(({folder, matches}) => ({folder, matches})),
      cases.map(([folder]) => ({folder, matches: true})),
      JSON.stringify(tagged),
    );
  });

  it('F-0413 AC-70 (c5868-profiles-run-services-part): runServices naming app and db starts them with the file’s profiles, and not the tools service of another profile, in a window titled with the configuration’s name', async () => {
    const name = 'c5868-profiles';
    const folder = composeFolder({
      name,
      place: 'devcontainer',
      composeText: [
        'services:',
        ...serviceOf('app', name, {profile: 'dev'}),
        ...serviceOf('db', name),
        ...serviceOf('tools', name, {profile: 'extra'}),
        '',
      ].join('\n'),
      configuration: {runServices: ['app', 'db']},
    });
    const opened = await openedCompose(folder);
    const read = {
      title: (await windowTitle(opened.name)).includes(
        `[Dev Container: ${name}]`,
      ),
      running: await runningServicesOf(opened.project),
      created: (
        await docker(
          'ps',
          '--all',
          '--filter',
          `label=com.docker.compose.project=${opened.project}`,
          '--format',
          '{{.Label "com.docker.compose.service"}}',
        )
      )
        .split('\n')
        .filter(service => service !== '')
        .sort(),
    };
    await closeWindow(opened.name);
    deepStrictEqual(read, {
      title: true,
      running: ['app', 'db'],
      created: ['app', 'db'],
    });
  });
});
