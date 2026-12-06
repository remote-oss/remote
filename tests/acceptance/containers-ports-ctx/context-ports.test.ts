/**
 * @fileoverview F-1101 AC-41 (card #4110): with `DOCKER_HOST` unset, a Docker context decides nothing about the ports,
 * the current one or one a setting names: `appPort` gives "Statically Forwarded" rows.
 */

import {deepStrictEqual} from 'node:assert';
import {CONTEXT, contextDocker} from '../windows/context-docker.ts';
import {engineSettingsAre} from '../windows/engine-fixture.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {
  environmentOf,
  readUserSettings,
  restoreUserSettings,
} from '../windows/harness.ts';
import {windowTitle} from '../windows/renderer.ts';
import {
  freePort,
  portsWindows,
  rowsWhen,
  showPorts,
} from '../containers-ports/ports-support.ts';

describe('the ports of a dev container through a Docker context, with DOCKER_HOST unset (card #4110)', function () {
  this.timeout(900_000);
  const {connectedWith} = portsWindows();

  /** What the window of a folder with `appPort` [A, "H:C"] shows after `prepare` has put the context in place. */
  async function shownThrough(
    name: string,
    prepare: (
      docker: ReturnType<typeof contextDocker>,
      saved: string | undefined,
    ) => Promise<void>,
  ) {
    const saved = readUserSettings();
    const docker = contextDocker();
    try {
      await setUserSetting('dev.containers.dockerPath', docker.program);
      await prepare(docker, saved);
      const [published, host, container] = [
        await freePort(),
        await freePort(),
        await freePort(),
      ];
      const window = await connectedWith(name, {
        appPort: [published, `${String(host)}:${String(container)}`],
      });
      await showPorts(window);
      const rows = await rowsWhen(window, shown => shown.length > 1);
      const title = await windowTitle(window);
      return {
        titleNamesContext: title.includes(` @ ${CONTEXT}]`),
        note: JSON.stringify({
          title,
          editorDockerHost: await environmentOf(window, 'DOCKER_HOST'),
          contextEndpoint: docker.endpoint,
          calls: docker.calls().slice(0, 40),
        }),
        rows: rows.map(shown => [shown.port, shown.origin]).sort(),
        expected: [
          [String(published), 'Statically Forwarded'],
          [String(container), 'Statically Forwarded'],
        ].sort(),
      };
    } finally {
      restoreUserSettings(saved);
      docker.remove();
    }
  }

  it('F-1101 AC-41 (c41-current-context-part): the current Docker context, not default, with DOCKER_HOST unset, gives appPort its Statically Forwarded rows, and the title names the context', async () => {
    const seen = await shownThrough('c41-current-context', docker => {
      docker.makeCurrent(CONTEXT);
      return Promise.resolve();
    });
    deepStrictEqual(
      {titleNamesContext: seen.titleNamesContext, rows: seen.rows},
      {titleNamesContext: true, rows: seen.expected},
      seen.note,
    );
  });

  it('F-1101 AC-41 (c41-explicit-context-part): a context named in docker.environment, with default current and DOCKER_HOST unset, gives appPort its Statically Forwarded rows, and the title names the context', async () => {
    const seen = await shownThrough(
      'c41-explicit-context',
      async (docker, saved) => {
        docker.makeCurrent(undefined);
        await engineSettingsAre(saved, {
          'dev.containers.dockerPath': docker.program,
          'docker.environment': {DOCKER_CONTEXT: CONTEXT},
        });
      },
    );
    deepStrictEqual(
      {titleNamesContext: seen.titleNamesContext, rows: seen.rows},
      {titleNamesContext: true, rows: seen.expected},
      seen.note,
    );
  });
});
