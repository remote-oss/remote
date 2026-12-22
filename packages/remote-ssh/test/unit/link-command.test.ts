import {deepStrictEqual} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {LINK_COMMAND} from '../../src/pipeline/forwarding-step.ts';
import {describeHostScriptRuns} from '../../../../tools/platform-scope.ts';

describeHostScriptRuns(
  'the agent link command, run for real (card #4140)',
  () => {
    let folder: string;

    beforeEach(() => {
      folder = mkdtempSync(path.join(tmpdir(), 'link-command-'));
    });

    afterEach(() => {
      rmSync(folder, {recursive: true, force: true});
    });

    /** Runs the command for `link` with `target`; `environment` may put stand-in tools first on the PATH. */
    function runLinkCommand(
      link: string,
      environment: Record<string, string> = {},
    ): number | null {
      return spawnSync(
        '/bin/sh',
        ['-c', LINK_COMMAND, 'sh', 'the-target', link],
        {
          env: {...process.env, ...environment},
        },
      ).status;
    }

    /** A PATH whose `id` reports another user's number, so that a link of the user's own looks foreign. */
    function anotherUser(): Record<string, string> {
      const tools = path.join(folder, 'tools');
      mkdirSync(tools);
      const stand = path.join(tools, 'id');
      writeFileSync(stand, '#!/bin/sh\necho 4242\n');
      chmodSync(stand, 0o755);
      return {PATH: `${tools}:${process.env.PATH ?? ''}`};
    }

    it('#4140 (b9f3c08): a path that is free gets the link, and the command ends with status 0', () => {
      const link = path.join(folder, 'link');
      deepStrictEqual(
        [runLinkCommand(link), readlinkSync(link)],
        [0, 'the-target'],
      );
    });

    it('#4140 (b9f3c08): a link of the user that is already there is made again, as a reconnection of the window does', () => {
      const link = path.join(folder, 'link');
      symlinkSync('the-old-target', link);
      runLinkCommand(link);
      deepStrictEqual(readlinkSync(link), 'the-target');
    });

    it('#4140 (b9f3c08): a regular file at the path is left as it is, and no link is made', () => {
      const link = path.join(folder, 'link');
      writeFileSync(link, 'keep me');
      deepStrictEqual(
        [
          runLinkCommand(link),
          lstatSync(link).isFile(),
          readFileSync(link, 'utf8'),
        ],
        [0, true, 'keep me'],
      );
    });

    it('#4140 (b9f3c08): a FIFO at the path is left as it is', () => {
      const link = path.join(folder, 'link');
      spawnSync('mkfifo', [link]);
      runLinkCommand(link);
      deepStrictEqual(lstatSync(link).isFIFO(), true);
    });

    it('#4140 (b9f3c08): a folder at the path is left as it is and gets no link inside it', () => {
      const link = path.join(folder, 'link');
      mkdirSync(link);
      runLinkCommand(link);
      deepStrictEqual(readdirSync(link), []);
    });

    it('#4140 (b9f3c08): a link that is not the user’s is left as it is', () => {
      const link = path.join(folder, 'link');
      symlinkSync('their-target', link);
      runLinkCommand(link, anotherUser());
      deepStrictEqual(readlinkSync(link), 'their-target');
    });

    it('#4140 (b9f3c08): a link to a folder that is not the user’s gets no link inside that folder', () => {
      const real = path.join(folder, 'real');
      mkdirSync(real);
      const link = path.join(folder, 'link');
      symlinkSync(real, link);
      runLinkCommand(link, anotherUser());
      deepStrictEqual(readdirSync(real), []);
    });
  },
);
