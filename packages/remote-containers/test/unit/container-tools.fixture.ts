import {chmodSync, existsSync, symlinkSync, writeFileSync} from 'node:fs';
import path from 'node:path';

/** The variables of this process that a row standing in for a container's shell and Git sets, and puts back. */
export const CONTAINER_VARIABLES = [
  'PATH',
  'HOME',
  'GIT_CONFIG_GLOBAL',
  'GIT_CONFIG_NOSYSTEM',
  'XDG_CONFIG_HOME',
];

/** Sets a variable of this process, or removes it. */
export function setVariable(name: string, value: string | undefined): void {
  if (value === undefined) {
    Reflect.deleteProperty(process.env, name);
  } else {
    process.env[name] = value;
  }
}

/** Puts the container variables back to what `saved` holds of them. */
export function restoreVariables(
  saved: ReadonlyMap<string, string | undefined>,
): void {
  for (const name of CONTAINER_VARIABLES) {
    setVariable(name, saved.get(name));
  }
}

/** Puts a program named `name` into `folder`, as the real one found on this machine or, with `text`, as that script. */
export function addToolTo(folder: string, name: string, text?: string): void {
  const file = path.join(folder, name);
  if (text !== undefined) {
    writeFileSync(file, text);
    chmodSync(file, 0o755);
    return;
  }
  const found = ['/usr/bin', '/bin', '/usr/local/bin']
    .map(each => path.join(each, name))
    .find(each => existsSync(each));
  if (found !== undefined) {
    symlinkSync(found, file);
  }
}
