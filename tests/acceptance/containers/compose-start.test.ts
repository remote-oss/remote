/**
 * @fileoverview What a Compose configuration starts: runServices, two files, the project name's sources, an existing
 * project, containerEnv (F-0413).
 */

import {deepStrictEqual} from 'node:assert';
import path from 'node:path';
import {
  closeWindow,
  containersLog,
  containersLogSince,
  launchSetting,
  userSettings,
  waitFor,
} from '../windows/harness.ts';
import {
  composeContainersOfRun,
  composeFolder,
  dockerRun,
  openedCompose,
  printedIn,
  removeComposeContainers,
  runningServicesOf,
  serviceLines,
} from '../windows/compose-support.ts';

/** The services of the Compose project `project` that have a container, running or not, sorted. */
async function servicesOf(project: string): Promise<string[]> {
  return (
    await dockerRun(
      'ps',
      '--all',
      '--filter',
      `label=com.docker.compose.project=${project}`,
      '--format',
      '{{.Label "com.docker.compose.service"}}',
    )
  )
    .split('\n')
    .filter(line => line !== '')
    .sort();
}

/** The running services of `project` once closing its window has stopped it, or after a minute when it has not: the list, not a failure. */
async function stoppedAfterClose(project: string): Promise<string[]> {
  await waitFor(
    'the project to be stopped',
    async () => (await runningServicesOf(project)).length === 0,
    60_000,
  ).catch(() => undefined);
  return runningServicesOf(project);
}

/** The value of `variable` in container `containerId`, or `(unset)` when it has none. */
function environmentOf(containerId: string, variable: string): Promise<string> {
  return printedIn(containerId, `printenv ${variable} || echo '(unset)'`);
}

/** The `.Created` stamp of each container of `containerIds`. */
async function createdOf(containerIds: readonly string[]): Promise<string[]> {
  return Promise.all(
    containerIds.map(containerId =>
      dockerRun('inspect', '-f', '{{.Created}}', containerId),
    ),
  );
}

/** The ids of the run's Compose containers, running or not, sorted. */
async function runContainerIds(): Promise<string[]> {
  return (await composeContainersOfRun()).sort();
}

/** A compose file whose `app` has `appLines` and the workspace volume, followed by the services `others`. */
function composeTextOf(
  name: string,
  appLines: readonly string[],
  others: readonly string[],
): string {
  return [
    'services:',
    ...serviceLines('app', [
      '    volumes:',
      `      - "..:/workspaces/${name}"`,
      ...appLines,
    ]),
    ...others,
    '',
  ].join('\n');
}

/**
 * The lines of `service`'s `environment:` list in the override file the log shows, without their indentation; none when
 * the log has no such file. The service's entry ends at the next service's or the next top-level key; the entrypoint's
 * script runs over lines of its own at no indentation, so indentation alone does not end it.
 */
function overrideEnvironmentOf(log: string[], service: string): string[] {
  const start = log.findIndex(line =>
    line.includes('Docker Compose override file for creating container:'),
  );
  const own = log.indexOf(`  '${service}':`, start + 1);
  if (start < 0 || own < 0) {
    return [];
  }
  const after = log.slice(own + 1);
  const end = after.findIndex(line => /^(?: {2}'[^']+'|[a-z]+):$/u.test(line));
  const entry = end < 0 ? after : after.slice(0, end);
  const list = entry.indexOf('    environment:');
  if (list < 0) {
    return [];
  }
  const entries = entry.slice(list + 1);
  const stop = entries.findIndex(line => !line.startsWith('      - '));
  return (stop < 0 ? entries : entries.slice(0, stop)).map(line => line.trim());
}

describe('what a Compose configuration starts (card #5840)', function () {
  this.timeout(300_000);

  afterEach(async () => {
    await removeComposeContainers();
  });

  it('F-0413 AC-5 (c5840-run-services): with runServices naming only app, db is never created', async () => {
    const folder = composeFolder({
      name: 'c5840-run-services',
      place: 'devcontainer',
      configuration: {runServices: ['app']},
    });
    const {name, project} = await openedCompose(folder);
    const services = await servicesOf(project);
    await closeWindow(name);
    deepStrictEqual(services, ['app']);
  });

  it('F-0413 AC-7 (c5840-two-files): the second of two compose files overrides the first in the running container, and the project lists the files in order, ending with the generated one', async () => {
    const folder = composeFolder({
      name: 'c5840-two-files',
      place: 'devcontainer',
      composeText: composeTextOf(
        'c5840-two-files',
        ['    environment:', '      - C0413_FROM=base'],
        serviceLines('db'),
      ),
      overrideLines: [
        'services:',
        '  app:',
        '    environment:',
        '      - C0413_FROM=override',
      ],
    });
    const {name, containerId} = await openedCompose(folder);
    const printed = await environmentOf(containerId, 'C0413_FROM');
    const files = (
      await dockerRun(
        'inspect',
        '-f',
        '{{index .Config.Labels "com.docker.compose.project.config_files"}}',
        containerId,
      )
    ).split(',');
    await closeWindow(name);
    const first = path.join(folder, '.devcontainer', 'docker-compose.yml');
    const second = path.join(folder, '.devcontainer', 'override.yml');
    deepStrictEqual(
      {
        printed,
        listed: files.slice(0, 2),
        generatedLast:
          files.length === 3 && !files.slice(0, 2).includes(files[2] ?? ''),
      },
      {printed: 'override', listed: [first, second], generatedLast: true},
    );
  });

  it('F-0413 AC-9 (c5840-name-sources-part): a .env beside the compose file that sets COMPOSE_PROJECT_NAME wins over the compose file’s top-level name', async () => {
    const folder = composeFolder({
      name: 'c5840-name-sources',
      place: 'devcontainer',
      headLines: ['name: fromname'],
      composeEnv: 'COMPOSE_PROJECT_NAME=fromenv\n',
    });
    const {name, project} = await openedCompose(folder);
    await closeWindow(name);
    deepStrictEqual(project, 'fromenv');
  });

  it('F-0413 AC-10 (c5840-existing): containers already running under the project’s labels are attached to, none is created or recreated, and closing the window stops the whole project', async () => {
    const folder = composeFolder({
      name: 'c5840-existing',
      place: 'devcontainer',
    });
    const first = await openedCompose(folder);
    await closeWindow(first.name);
    await stoppedAfterClose(first.project);
    const before = await runContainerIds();
    await dockerRun('start', ...before);
    const createdBefore = await createdOf(before);
    const second = await openedCompose(folder);
    const after = await runContainerIds();
    const createdAfter = await createdOf(after);
    const attached = before.some(known => known.startsWith(second.containerId));
    await closeWindow(second.name);
    deepStrictEqual(
      {
        containers: after,
        created: createdAfter,
        attached,
        stopped: await stoppedAfterClose(first.project),
      },
      {containers: before, created: createdBefore, attached: true, stopped: []},
    );
  });

  it('F-0413 AC-21 (c5850-container-env): a containerEnv entry of a Compose configuration is in the picked container’s environment verbatim, and the override file in the Dev Containers log lists it under the picked service’s environment', async () => {
    const folder = composeFolder({
      name: 'c5850-container-env',
      place: 'devcontainer',
      configuration: {containerEnv: {C0413_ENV: 'a b=c'}},
    });
    // The launch's editor logs at info, below the level that holds the CLI's override file; the setting's own default is debug.
    const level = launchSetting('dev.containers.logLevel');
    try {
      await userSettings({'dev.containers.logLevel': 'debug'});
      const mark = containersLog().length;
      const {name, containerId} = await openedCompose(folder);
      const printed = await environmentOf(containerId, 'C0413_ENV');
      await closeWindow(name);
      deepStrictEqual(
        {
          printed,
          listed: overrideEnvironmentOf(containersLogSince(mark), 'app'),
        },
        {printed: 'a b=c', listed: ["- 'C0413_ENV=a b=c'"]},
      );
    } finally {
      await userSettings({'dev.containers.logLevel': level});
    }
  });

  it('F-0413 AC-28 (c5840-disjoint): runServices naming a service other than the primary starts both and no other, and closing the window stops both', async () => {
    const folder = composeFolder({
      name: 'c5840-disjoint',
      place: 'devcontainer',
      composeText: composeTextOf(
        'c5840-disjoint',
        [],
        [...serviceLines('db'), ...serviceLines('extra')],
      ),
      configuration: {runServices: ['db']},
    });
    const {name, project} = await openedCompose(folder);
    const running = await runningServicesOf(project);
    const created = await servicesOf(project);
    await closeWindow(name);
    deepStrictEqual(
      {running, created, stopped: await stoppedAfterClose(project)},
      {running: ['app', 'db'], created: ['app', 'db'], stopped: []},
    );
  });
});
