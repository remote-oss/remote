/**
 * @fileoverview The machine settings and the MCP configuration of an attached container (card #4018, F-0506): the first
 * attach to a running container writes them as a connect to a created one does, from the image's own layer, and a later
 * attach writes nothing.
 */

import {deepStrictEqual} from 'node:assert';
import {rmSync} from 'node:fs';
import {
  closeWindow,
  devContainerFolder,
  openWindowNames,
} from '../windows/harness.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {pressEscape, rememberPage} from '../windows/renderer.ts';
import {
  attachedToIn,
  attachFileOf,
  closedWindowsBut,
  docker,
  inContainer,
  machineSettingsOf,
  removeGroup,
  started,
  writeNameFile,
} from '../windows/attach-support.ts';
import {
  COPILOT,
  GENERATED,
  labelledImage,
  mcpFile,
  mcpMarker,
  settingsFile,
  settingsMarker,
} from './machine-settings-support.ts';

const GROUP = 'c3990-attach';

/** Whether the file `file` is in container `name`, as `yes` or `no`. */
function presence(name: string, file: string): Promise<string> {
  return inContainer(name, `test -f '${file}' && echo yes || echo no`);
}

describe('the machine settings of an attached container (card #4018, F-0506)', function () {
  this.timeout(900_000);

  before(() => rememberPage('local'));

  afterEach(async () => {
    await pressEscape('local').catch(() => undefined);
    await setUserSetting('dev.containers.dockerPath', undefined);
    await removeGroup(GROUP);
    rmSync(attachFileOf('c3990-attach-again'), {force: true});
  });

  it('F-0506 AC-10 (c3990-attach-first): a first attach to a running container whose image has settings of its own writes the machine settings with the image’s settings and the generated entry last, and makes the marker', async () => {
    const name = 'c3990-attach-first';
    const open = openWindowNames();
    const image = await labelledImage(
      devContainerFolder(`${name}-image`, {name}),
      {
        'editor.fontSize': 21,
        [COPILOT]: [{text: 'image'}],
      },
    );
    try {
      await started(name, GROUP, image);
      const window = await attachedToIn(GROUP, name);
      const written = await machineSettingsOf(name);
      const marker = await presence(name, settingsMarker());
      await closeWindow(window);
      deepStrictEqual(
        [written, marker],
        [
          {
            'editor.fontSize': 21,
            [COPILOT]: [{text: 'image'}, GENERATED],
          },
          'yes',
        ],
      );
    } finally {
      await closedWindowsBut(open);
      await removeGroup(GROUP);
      await docker('rmi', image).catch(() => undefined);
    }
  });

  it('F-0506 AC-11 (c3990-attach-again): a second attach to the same container writes nothing: the settings file keeps a value changed after the first attach, and the attach file’s settings added meanwhile are not applied', async () => {
    const name = 'c3990-attach-again';
    const open = openWindowNames();
    const image = await labelledImage(
      devContainerFolder(`${name}-image`, {name}),
      {
        'editor.fontSize': 21,
      },
    );
    try {
      await started(name, GROUP, image);
      const first = await attachedToIn(GROUP, name);
      const firstWrite = await machineSettingsOf(name);
      await closeWindow(first);
      await inContainer(
        name,
        `sed -i 's/"editor.fontSize": 21/"editor.fontSize": 22/' '${settingsFile()}'`,
      );
      const changedText = await inContainer(name, `cat '${settingsFile()}'`);
      writeNameFile(name, {settings: {'editor.fontSize': 33}});
      const second = await attachedToIn(GROUP, name);
      await new Promise(resolve => setTimeout(resolve, 5000));
      const secondText = await inContainer(name, `cat '${settingsFile()}'`);
      const secondRead = await machineSettingsOf(name);
      await closeWindow(second);
      deepStrictEqual(
        [
          firstWrite?.['editor.fontSize'],
          secondRead?.['editor.fontSize'],
          secondText === changedText,
        ],
        [21, 22, true],
      );
    } finally {
      await closedWindowsBut(open);
      await removeGroup(GROUP);
      await docker('rmi', image).catch(() => undefined);
    }
  });

  it('F-0506 AC-17 (c3990-attach-mcp): a first attach to a container whose image has an MCP server in its own label makes both markers and writes User/mcp.json with that server, tab-indented', async () => {
    const name = 'c3990-attach-mcp';
    const open = openWindowNames();
    const definition = {servers: {echo: {type: 'stdio', command: 'cat'}}};
    const image = await labelledImage(
      devContainerFolder(`${name}-image`, {name}),
      {},
      definition,
    );
    try {
      await started(name, GROUP, image);
      const window = await attachedToIn(GROUP, name);
      const written = await inContainer(name, `cat '${mcpFile()}'`);
      const markers = [
        await presence(name, settingsMarker()),
        await presence(name, mcpMarker()),
      ];
      await closeWindow(window);
      deepStrictEqual(
        [written, markers],
        [JSON.stringify(definition, null, '\t'), ['yes', 'yes']],
      );
    } finally {
      await closedWindowsBut(open);
      await removeGroup(GROUP);
      await docker('rmi', image).catch(() => undefined);
    }
  });
});
