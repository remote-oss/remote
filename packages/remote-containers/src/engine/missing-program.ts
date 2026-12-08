/**
 * @fileoverview The detail of a program that could not start because it is missing: on native Windows a bare name the
 * PATH doesn't hold gets the not-on-PATH sentence, spelling included, and any other missing program gets Node's system
 * error inside the editor's own wording.
 */

/** The PATH of `environment`, under the name the platform gives it. */
export function pathOf(
  environment: Readonly<Record<string, string | undefined>>,
): string {
  const name = Object.keys(environment).find(
    key => key.toLowerCase() === 'path',
  );
  return name === undefined ? '' : (environment[name] ?? '');
}

/** The sentence for `program`, a bare name, that the PATH of `environment` doesn't hold. */
export function notOnPathDetail(
  program: string,
  environment: Readonly<Record<string, string | undefined>>,
): string {
  return `Exectuable '${program}' not found on PATH '${pathOf(environment)}'.`;
}

/**
 * The detail of a run of `program` that failed with `detail`. A failure that isn't a missing program keeps its detail.
 */
export function missingProgramDetail(
  detail: string,
  program: string,
  platform: string,
  environment: Readonly<Record<string, string | undefined>>,
): string {
  if (!/\bENOENT\b/.test(detail)) {
    return detail;
  }
  return platform === 'win32' && !/[\\/]/.test(program)
    ? notOnPathDetail(program, environment)
    : `A system error occurred (${detail})`;
}
