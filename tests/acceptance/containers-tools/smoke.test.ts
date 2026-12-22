/**
 * @fileoverview The containers-tools launch (#3826): Container Tools (`ms-azuretools.vscode-containers`) at its pinned
 * release beside Dev Containers, for F-0603's rows. The smoke row proves the launch, not F-0603: the pinned release is
 * the one installed, and its Containers view lists a running container of the run.
 */

import {deepStrictEqual} from 'node:assert';
import {readdirSync} from 'node:fs';
import {pinOf} from '../../../tools/acceptance-pinned-extensions.ts';
import {docker} from '../windows/dev-containers-view.ts';
import {
  extensionActive,
  extensionPresent,
  inWindow,
  runLabelArguments,
  runScopedName,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {type ViewRow, viewRows} from '../windows/renderer.ts';

/** Container Tools' extension id. */
const CONTAINER_TOOLS = 'ms-azuretools.vscode-containers';

/** Its Containers view, by the id remote-oss/remote-containers#F-0603 names (AC-7), and by the title its pane shows. */
const CONTAINERS_VIEW = {
  id: 'vscode-containers.views.containers',
  title: 'Containers',
};

describe('the containers-tools launch (#3826)', function () {
  this.timeout(600_000);

  it('containers-tools smoke: Container Tools at its pinned release lists a running container of the run in its Containers view', async () => {
    const container = runScopedName('tools-smoke');
    await docker(
      'run',
      '-d',
      '--name',
      container,
      ...runLabelArguments(),
      variable('HARNESS_DEVCONTAINER_IMAGE'),
      'sleep',
      'infinity',
    );
    try {
      await inWindow('local', `${CONTAINERS_VIEW.id}.focus`);
      let rows: ViewRow[] = [];
      await waitFor(
        `the Containers view to list ${container}`,
        async () => {
          rows = (await viewRows('local', CONTAINERS_VIEW.title)) ?? [];
          return rows.some(shown =>
            `${shown.label} ${shown.description}`.includes(container),
          );
        },
        120_000,
      );
      deepStrictEqual(
        {
          installed: readdirSync(variable('HARNESS_EXTENSIONS_FOLDER')).filter(
            folder => folder.startsWith(`${CONTAINER_TOOLS}-`),
          ),
          present: await extensionPresent('local', CONTAINER_TOOLS),
          active: await extensionActive('local', CONTAINER_TOOLS),
        },
        {
          installed: [`${CONTAINER_TOOLS}-${pinOf(CONTAINER_TOOLS).version}`],
          present: true,
          active: true,
        },
      );
    } finally {
      await docker('rm', '-f', container);
    }
  });
});
