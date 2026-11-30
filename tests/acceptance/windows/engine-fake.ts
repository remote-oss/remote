/**
 * @fileoverview A row that fakes what Docker does, at the engine's address (reading-2828-engine-fakes): a stand-in
 * listener with the row's narrow rules, in front of the run's own engine, which the folder's `docker.host` names for
 * the length of the row. It is the same on every platform: no program stands in for `docker`.
 */

import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {
  type EngineRule,
  longPath,
  startStandIn,
} from '../../../tools/engine-stand-in.ts';
import {socketProxy} from './engine-fixture.ts';
import {
  readUserSettings,
  restoreUserSettings,
  userSettings,
} from './harness.ts';

/** The setting that names the engine a window's Docker commands use. */
const DOCKER_HOST_SETTING = 'docker.host';

/** The host and port of a `tcp://host:port` address. */
function tcpAddressOf(address: string): {host: string; port: number} {
  const url = new URL(address.replace(/^tcp:/, 'http:'));
  return {host: url.hostname, port: Number(url.port)};
}

/**
 * Runs `work` with the folder's `.vscode/settings.json` naming a stand-in with `rules` as `docker.host` (for a row with
 * no folder, `undefined`, the launch's user settings file), in front of the
 * run's own engine: `HARNESS_ENGINE_HOST` where the run has one (the Windows job's stand-in), else the local Docker
 * socket. The settings file is put back to its exact bytes, or removed when it was not there, and the listener closed,
 * whether `work` ends or throws. `work` is given the stand-in's address, which names the engine of a window that
 * connects through it.
 */
export async function withEngineFake<Result>(
  rules: readonly EngineRule[],
  folder: string | undefined,
  work: (address: string) => Promise<Result>,
): Promise<Result> {
  const own = process.env.HARNESS_ENGINE_HOST;
  const proxy =
    own === undefined || own === '' ? await socketProxy() : undefined;
  const upstream = tcpAddressOf(proxy?.address ?? own ?? '');
  const standIn = await startStandIn(upstream, {
    report: line => {
      process.stdout.write(`${line}\n`);
    },
    longPathOf: longPath,
    rules,
  });
  if (folder === undefined) {
    // `docker.host` is registered by no extension of the launch, so the settings API refuses it: the launch's own
    // settings file is written, as the folder's is, and put back to its exact bytes.
    const saved = readUserSettings();
    try {
      await userSettings(
        {[DOCKER_HOST_SETTING]: standIn.address},
        {readBack: 'file'},
      );
      return await work(standIn.address);
    } finally {
      restoreUserSettings(saved);
      await userSettings({});
      await standIn.close();
      await proxy?.close();
    }
  }
  const file = path.join(folder, '.vscode', 'settings.json');
  const before = existsSync(file) ? readFileSync(file) : undefined;
  try {
    const settings =
      before === undefined
        ? {}
        : (JSON.parse(before.toString('utf8')) as Record<string, unknown>);
    mkdirSync(path.dirname(file), {recursive: true});
    writeFileSync(
      file,
      JSON.stringify({...settings, [DOCKER_HOST_SETTING]: standIn.address}),
    );
    return await work(standIn.address);
  } finally {
    if (before === undefined) {
      rmSync(file, {force: true});
    } else {
      writeFileSync(file, before);
    }
    await standIn.close();
    await proxy?.close();
  }
}
