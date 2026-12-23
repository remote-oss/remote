/**
 * @fileoverview The memfs sample, a fixture extension of the conformance suites: VS Code's MIT file system provider
 * sample, which a recorded case adds to its window by the package name `memfs-sample.vsix` (the runner's
 * ENCODE_VSIX_DIR, tests/conformance/runner/README.md). The replay workflow checks the pinned commit out and packages
 * the sample's folder with vsce.
 *
 * usage: node tools/conformance-memfs.ts source
 *          prints the sample's source as step outputs: repository=, ref=, folder=, publisher= and package=
 */
import {isMainModule} from './repository.ts';

/**
 * The sample's source: its repository, the commit the replays package, and the sample's folder in it; and the publisher
 * it is packaged under. vsce refuses to package the samples' own publisher (`vscode-samples`), and no case names the
 * extension's id, only its commands and its folder, so the package names one of its own and changes nothing else.
 */
export const MEMFS_SAMPLE = {
  repository: 'microsoft/vscode-extension-samples',
  commit: '452daedea4c24b92962feeefc18834fd28dce196',
  folder: 'fsprovider-sample',
  publisher: 'memfs-sample',
} as const;

/** The package name a case's `fixture.extensions` adds the sample by. */
export const MEMFS_PACKAGE = 'memfs-sample.vsix';

/** The step outputs of the sample's checkout and package, one `name=value` line each. */
export function sourceOutputs(): string {
  return [
    `repository=${MEMFS_SAMPLE.repository}`,
    `ref=${MEMFS_SAMPLE.commit}`,
    `folder=${MEMFS_SAMPLE.folder}`,
    `publisher=${MEMFS_SAMPLE.publisher}`,
    `package=${MEMFS_PACKAGE}`,
    '',
  ].join('\n');
}

/** The command line; returns the exit status. */
export function main(
  argv: readonly string[],
  write: (text: string) => void,
): number {
  if (argv.length === 1 && argv[0] === 'source') {
    write(sourceOutputs());
    return 0;
  }
  throw new Error('usage: conformance-memfs.ts source');
}

if (isMainModule(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2), text =>
    process.stdout.write(text),
  );
}
