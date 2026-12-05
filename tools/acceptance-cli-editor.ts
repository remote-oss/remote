/**
 * @fileoverview The CLI-source editor of a run: a copy of the run's VSCodium whose `product.json` names a
 * `cliDownloadUrlTemplate` on the run's download host, the synthetic profile of ADR-0006 decision 8. Only the copy's
 * `product.json` differs from the editor; no other launch starts the copy. A second copy, the licence copy, also lists
 * licence lines of the run's own and names their terms on the same host, so that a server the copy is told to download
 * is one the user must accept the terms of, without any publisher's host or terms in the run.
 */

import {readFileSync, rmSync, unlinkSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {checked, type CommandRunner} from './command-runner.ts';

/**
 * The path, after the download host's base, that the copy's template names. VSCodium bakes its release into its
 * templates, so only `${os}`, `${arch}` and `${commit}` remain; the download host serves `/cli/<os>-<arch>/...` from the
 * run's pins, or a stand-in archive where it has none, whatever follows the platform, and the commit in the path tells a
 * row which commit the client asked for.
 */
export const CLI_TEMPLATE_PATH =
  '/cli/${os}-${arch}/${commit}/cli-${os}-${arch}.tar.gz';

/**
 * The path, after the download host's base, of the placeholder terms the licence copy's `serverLicenseUrl` names. The
 * page is the run's own text, never a publisher's.
 */
export const FIXTURE_LICENCE_PATH = '/licence/terms';

/** The licence lines of the licence copy: the run's own placeholder, which says so, and no publisher's text. */
export const FIXTURE_LICENCE_LINES: readonly string[] = [
  "The acceptance run's placeholder server licence: a fixture of the run's own, not any publisher's terms.",
];

/** The file where the stand-in CLI writes the path it was run as, on the host. */
export const STAND_IN_CLI_TRACE = '/tmp/stand-in-cli-ran';

/**
 * The name of the stand-in CLI's file inside its archive: the CLI's name in an archive is the product's
 * `applicationName`, which the install unpacks by, and the VSCodium build of the harness names it so.
 */
export const STAND_IN_CLI_NAME = 'codium-insiders';

/**
 * What the stand-in CLI archive of a run holds: one script that writes the path it was run as to `STAND_IN_CLI_TRACE`
 * and fails. The install that fails on it removes the file it was copied to, so the trace is what a row reads on the
 * host to tell that the archive's file reached the server folder and was run from there.
 */
export const STAND_IN_CLI_SCRIPT = `#!/bin/sh\n# the stand-in CLI of the acceptance run\necho "$0" > ${STAND_IN_CLI_TRACE}\nexit 1\n`;

/** The `applicationName` the `product.json` of the editor whose executable is `executable` names; none when it has none. */
export function applicationNameOf(executable: string): string | undefined {
  try {
    const {applicationName} = JSON.parse(
      readFileSync(productFileOf(executable), 'utf8'),
    ) as {applicationName?: unknown};
    return typeof applicationName === 'string' && applicationName !== ''
      ? applicationName
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Why the stand-in CLI would not be unpacked as the CLI of the editor at `executable`: the product names its CLI by
 * another name than the stand-in's file; none when the names agree or the product names none.
 */
export function standInNameProblem(executable: string): string | undefined {
  const name = applicationNameOf(executable);
  return name === undefined || name === STAND_IN_CLI_NAME
    ? undefined
    : `the editor's applicationName is ${name}, and the stand-in CLI's file is named ${STAND_IN_CLI_NAME}: the install unpacks the CLI by the product's name`;
}

/**
 * Why the text of a licence dialog (`details`) does not name the run's own terms page on the download host at `base`
 * and no other address: a row that accepts must not accept terms that are not the fixture's, as an editor with a
 * publisher's `serverLicenseUrl` would show. Nothing when the dialog names exactly that page.
 */
export function fixtureTermsProblem(
  details: string,
  base: string,
): string | undefined {
  const address = `${base}${FIXTURE_LICENCE_PATH}`;
  const named = (details.match(/https?:\/\/\S+/gu) ?? []).map(each =>
    each.replace(/[.,;:)"']+$/u, ''),
  );
  return named.length === 1 && named[0] === address
    ? undefined
    : `the licence dialog names ${named.length === 0 ? 'no address' : named.join(', ')}, not only the run's own terms ${address}`;
}

/** The folder of the CLI-source copy in the run's folder. */
export const CLI_EDITOR_FOLDER = 'cli-editor';

/** The folder of the licence copy in the run's folder. */
export const LICENCE_EDITOR_FOLDER = 'licence-editor';

/** The licence a copy lists: the lines it shows, and the address of their terms. */
export interface FixtureLicence {
  lines: readonly string[];
  url: string;
}

/**
 * The text of a `product.json` with `cliDownloadUrlTemplate` set to `template`, and every other field as it was; with a
 * `licence`, `serverLicense` and `serverLicenseUrl` set to it as well.
 */
export function withCliTemplate(
  productText: string,
  template: string,
  licence?: FixtureLicence,
): string {
  const product = JSON.parse(productText) as Record<string, unknown>;
  return `${JSON.stringify(
    {
      ...product,
      cliDownloadUrlTemplate: template,
      ...(licence === undefined
        ? {}
        : {serverLicense: licence.lines, serverLicenseUrl: licence.url}),
    },
    null,
    '\t',
  )}\n`;
}

/**
 * Why the licence `url` is not the run's own: a licence copy whose terms are not on the download host at `base` would
 * send a user, and a run, to another host. Nothing when the address is on the host.
 */
export function licenceUrlProblem(
  url: string,
  base: string,
): string | undefined {
  try {
    return new URL(url).origin === new URL(base).origin
      ? undefined
      : `the licence terms ${url} are not on the download host ${base}`;
  } catch {
    return `the licence terms ${url} or the download host ${base} is no address`;
  }
}

/**
 * The `product.json` of the editor whose executable is `executable`, by the client's platform: `resources/app` beside
 * the executable on Linux and Windows, and `Contents/Resources/app` of the bundle on macOS, whose executable is in
 * `Contents/MacOS`.
 */
export function productFileOf(
  executable: string,
  platform: NodeJS.Platform = process.platform,
): string {
  return path.posix.join(
    path.dirname(executable),
    ...(platform === 'darwin' ? ['..', 'Resources'] : ['resources']),
    'app',
    'product.json',
  );
}

/** The commit the `product.json` of the editor whose executable is `executable` names; none when it has no readable one. */
export function commitOfEditor(executable: string): string | undefined {
  try {
    const {commit} = JSON.parse(
      readFileSync(productFileOf(executable), 'utf8'),
    ) as {commit?: unknown};
    return typeof commit === 'string' && commit !== '' ? commit : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Makes the CLI-source copy of the editor at `executable` in `<runFolder>/cli-editor` and gives the copy's executable:
 * the editor's folder linked file by file (`cp -al`), or copied where a link can't reach the run's folder, then the
 * copy's `product.json` unlinked and written anew, so the editor's own file is never written through a link. With a
 * `licence` the copy is the licence copy, in a folder of its own, and lists that licence.
 */
export function cliSourceEditorOf(
  command: CommandRunner,
  executable: string,
  runFolder: string,
  template: string,
  licence?: FixtureLicence,
): string {
  const folder = path.join(
    runFolder,
    licence === undefined ? CLI_EDITOR_FOLDER : LICENCE_EDITOR_FOLDER,
  );
  rmSync(folder, {recursive: true, force: true});
  const source = path.dirname(executable);
  if (command('cp', ['-al', source, folder]).status !== 0) {
    rmSync(folder, {recursive: true, force: true});
    checked(command, 'cp', ['-a', source, folder]);
  }
  const copy = path.join(folder, path.basename(executable));
  const productFile = productFileOf(copy);
  const productText = readFileSync(productFile, 'utf8');
  unlinkSync(productFile);
  writeFileSync(productFile, withCliTemplate(productText, template, licence));
  return copy;
}
