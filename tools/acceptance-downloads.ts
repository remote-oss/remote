/**
 * @fileoverview The download host of the acceptance runs: an HTTP and an HTTPS server the run controls, from which
 * the harness host and the editor fetch the server archive, or fail on purpose: a status, a broken body, a hang, and
 * the run's template index under `/templates/`. The behaviour is chosen by the first segment of the path; every request
 * is logged; the certificate is the run's own, trusted by nobody.
 */

import {createHash, generateKeyPairSync, randomBytes, sign} from 'node:crypto';
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import {createServer as createHttpsServer} from 'node:https';
import {answerGit} from './acceptance-git.ts';
import {createSecureContext} from 'node:tls';
import type {AddressInfo, Socket} from 'node:net';
import path from 'node:path';
import {
  servedControlFolder,
  servedTemplatesFolder,
} from './acceptance-templates.ts';
import {
  FIXTURE_LICENCE_LINES,
  STAND_IN_CLI_NAME,
  STAND_IN_CLI_SCRIPT,
} from './acceptance-cli-editor.ts';
import {type CommandRunner, checked} from './command-runner.ts';

/**
 * The VSCodium servers the download host serves: the release the client is pinned to, by platform, `alpine-<arch>`
 * (musl), `linux-<arch>` (glibc) or `darwin-<arch>`, which only a run with a macOS SSH host fetches.
 */
export const SERVER_ARCHIVE = {
  tagName: '1.140.06829-insider',
  repository: 'VSCodium/vscodium-insiders',
  /** The release asset's sha256, by platform; the release lists each asset's digest. */
  sha256: {
    'alpine-arm64':
      'e0f2b7bbd1760f1c6cf97e720f031a6c6415664bd589bba659d655323fec43e2',
    'alpine-x64':
      'df0678a1bd2f6640f527b497fa47d99795041c7774581761ada97f6eeaad5a00',
    'linux-arm64':
      '397a7c3bd38a5ea7f004253b2b5c08b7bdaa79d1f93a0f7f64d04c826a21481f',
    'linux-x64':
      'bbc2ced95874d47e61958909ac7267205ba85469c2835666fb5b74746569b7cd',
    'darwin-arm64':
      'c627421a7ebf0d71299e30b190cd3c215bdc4a65046cbba63ba4a49b6926aceb',
    'darwin-x64':
      '71aa90cf452ce9b0865035ed7338764a8d48c7f7077873a91bf55637252818e3',
  },
} as const;

/** A VSCodium release whose server archives the download host serves: its tag, repository and the archives' checksums. */
export interface ServerRelease {
  tagName: string;
  repository: string;
  /** The release asset's sha256, by platform. */
  sha256: Readonly<Record<string, string>>;
  /** The commit the release's `product.json` names, for a release whose rows read it. */
  commit?: string;
}

/**
 * The latest release of the same repository before the pinned one that publishes the four server archives, for the
 * rows that connect a client to the server of another commit. The run fetches it only for a launch that
 * asks (`earlierServerArchive`). Measured once from the archive's `product.json`: commit
 * `b969547887c4497ab088897c3f77de0bde849b83`, version `1.140.06729-insider`, against the pinned release's commit
 * `bed945dd42ba59f994a249b12be656908e2c0ea1`.
 */
export const EARLIER_SERVER_ARCHIVE: ServerRelease = {
  tagName: '1.140.06729-insider',
  repository: 'VSCodium/vscodium-insiders',
  commit: 'b969547887c4497ab088897c3f77de0bde849b83',
  sha256: {
    'alpine-arm64':
      '7e735e6919c54623da126327753c3f92afd0cd24359c0042f576c9eb25573738',
    'alpine-x64':
      'e1fb7eb6fc0251f475f8fceff5056ebf4ecb9bd2794d1b2263003eb9e77e0a17',
    'linux-arm64':
      '6f0d5b631476bd0f578d43cedf3edab19863a0f0b3bfd35988198a39f7d18416',
    'linux-x64':
      'deaa6260b648d4ea9feed94e416870480c5d4aa6bcd0413a5aa2feb486bca5e0',
  },
};

/** One pinned archive of the editor CLI: its release asset in the CLI archives' repository, and its sha256. */
export interface PinnedCliArchive {
  assetId: number;
  sha256: string;
}

/** The private repository whose release assets are the CLI archives; only a token that may read it fetches them. */
export const CLI_ARCHIVES_REPOSITORY = 'remote-oss/cli-archives';

/** The API address a CLI archive's release asset is downloaded from. */
function cliAssetAddress(assetId: number): string {
  return `https://api.github.com/repos/${CLI_ARCHIVES_REPOSITORY}/releases/assets/${String(assetId)}`;
}

/**
 * The editor CLI archives the run serves under `/cli/<platform>/`, by platform: release `cli-1.140.06829-insider-1` of
 * the CLI archives' repository, builds of the CLI patch that honour the server download template (ADR-0006's facts).
 * Each digest is the one the release lists, measured against the downloaded bytes.
 */
export const CLI_ARCHIVES: Readonly<Record<string, PinnedCliArchive>> = {
  'alpine-arm64': {
    assetId: 703590706,
    sha256: 'c82c562e6412bade8a39a2d28b8ad6fdba6ada6a24dae0c53998127799316297',
  },
  'alpine-x64': {
    assetId: 703590711,
    sha256: 'f4d8e275c2c84cde9c93464e94970f8f6653c2d68c358e0b7a6944a7e34910d8',
  },
  'linux-arm64': {
    assetId: 703590712,
    sha256: '145be3e968465c3941178665193d304938fb6248cfe5c9e5be089365b52d2517',
  },
  'linux-x64': {
    assetId: 703590713,
    sha256: '004f3b46b222dbcb57d4f967e8ae377a52670f5fa6fd2cf9b8402f48d28f5ef3',
  },
};

/** The update service's name, which the download host answers for under the run's own certificate. */
export const UPDATE_SERVICE_NAME = 'update.code.visualstudio.com';

/** The names the harness host knows the download host by. */
export const DOWNLOAD_HOST_NAMES: readonly string[] = [
  'downloads',
  UPDATE_SERVICE_NAME,
];

/**
 * The names the run's certificate holds: those of the download host, and `localhost`, which the runner itself resolves,
 * for the CLI that runs there and fetches a Feature's tarball. `localhost` is not one of the harness host's names: it
 * must stay the harness host's own loopback.
 */
const CERTIFICATE_NAMES: readonly string[] = [
  ...DOWNLOAD_HOST_NAMES,
  'localhost',
];

/** The certificate's common name: the download host's own name. */
const CERTIFICATE_NAME = 'downloads';

/** How many bytes `cut` sends before it drops the connection. */
const CUT_BYTES = 1024 * 1024;

/** How many random bytes `junk` sends. */
const JUNK_BYTES = 64 * 1024;

/** How many bytes `slow` sends at each tick, and how long a tick is. */
const SLOW_CHUNK = 64 * 1024;

const SLOW_TICK_MILLISECONDS = 100;

/** The path that closes every connection `hang` holds. */
export const DROP_HUNG_PATH = '/control/drop-hung';

/**
 * What `/cli/` answers: the run's archive (`run`), an empty 404 as a platform with no CLI build gets (`missing`), or an
 * archive whose executable is no program (`broken`). A request to `/control/cli/<mode>` sets it for the requests after it,
 * from a host-case launch's setup; `run` is the mode of a host that starts, and a case that sets another puts `run` back.
 */
type CliMode = 'run' | 'missing' | 'broken';

/** The prefix of the control path that sets the `/cli/` mode. */
export const CLI_MODE_PATH = '/control/cli/';

/** The mode a request to `path` sets, or none for any other path. */
function cliModeOf(path: string): CliMode | undefined {
  const mode = path.startsWith(CLI_MODE_PATH)
    ? path.slice(CLI_MODE_PATH.length)
    : undefined;
  return mode === 'run' || mode === 'missing' || mode === 'broken'
    ? mode
    : undefined;
}

/** The file name of the server archive for a platform (`alpine-x64`, `linux-x64`, …). */
export function serverArchiveName(
  platform: string,
  release: Pick<ServerRelease, 'tagName'> = SERVER_ARCHIVE,
): string {
  return `vscodium-reh-${platform}-${release.tagName}.tar.gz`;
}

/** The platforms a run serves for an architecture: the Alpine server, which a request naming none gets, then glibc's. */
export function servedPlatforms(architecture: string): [string, string] {
  return [`alpine-${architecture}`, `linux-${architecture}`];
}

/** The platform a run with a macOS SSH host serves besides `servedPlatforms`: the macOS server for an architecture. */
function macHostPlatform(architecture: string): string {
  return `darwin-${architecture}`;
}

/** A platform key: the operating system (`alpine` for musl) and the architecture. */
const PLATFORM = /^(?:alpine|linux|darwin|win32|windows)-[a-z0-9]+$/;

/**
 * The platform a request for the server names, as an archive's key, or undefined when it names none: a path segment
 * that is the template's `<os>-<arch>`, or the update service's `server-<platform>`, whose `linux-alpine` is Alpine on
 * x64.
 */
export function requestedPlatform(url: string): string | undefined {
  for (const segment of url.split('?')[0]?.split('/') ?? []) {
    const service = /^server-(.+)$/.exec(segment)?.[1];
    const named =
      service === 'linux-alpine' ? 'alpine-x64' : (service ?? segment);
    if (PLATFORM.test(named)) {
      return named;
    }
  }
  return undefined;
}

/** Downloads a file into memory; the run's own downloader, replaced by a test. */
export type Download = (address: string) => Promise<Uint8Array>;

/**
 * The pinned file `file`: kept when its bytes match `expected`, else downloaded from `address`, checked and written.
 * Throws `mismatch` when the download does not match either.
 */
export async function pinnedFileOf(
  file: string,
  address: string,
  expected: string,
  transfer: {
    download: Download;
    writeFile: (file: string, bytes: Uint8Array) => void;
  },
  mismatch: string,
): Promise<string> {
  if (existsSync(file) && sha256Of(readFileSync(file)) === expected) {
    return file;
  }
  const bytes = await transfer.download(address);
  if (sha256Of(bytes) !== expected) {
    throw new Error(mismatch);
  }
  mkdirSync(path.dirname(file), {recursive: true});
  transfer.writeFile(file, bytes);
  return file;
}

/**
 * The server archive for `platform` in `cacheFolder`, downloaded from `release` (the pinned one unless another is
 * given) when it is missing or does not match its checksum. Throws when the download does not match either.
 */
export async function serverArchiveOf(
  cacheFolder: string,
  platform: string,
  download: Download,
  writeFile: (file: string, bytes: Uint8Array) => void,
  checksums: Readonly<Record<string, string>> = SERVER_ARCHIVE.sha256,
  release: ServerRelease = SERVER_ARCHIVE,
): Promise<string> {
  const expected = checksums[platform];
  if (expected === undefined) {
    throw new Error(`no server archive is pinned for ${platform}`);
  }
  return pinnedFileOf(
    path.join(cacheFolder, serverArchiveName(platform, release)),
    `https://github.com/${release.repository}/releases/download/${release.tagName}/${serverArchiveName(platform, release)}`,
    expected,
    {download, writeFile},
    'the server archive download does not match its checksum',
  );
}

/** The file name of the editor CLI's archive for a platform, in the cache and under `/cli/<platform>/`. */
export function cliArchiveName(platform: string): string {
  return `cli-${platform}.tar.gz`;
}

/** The variable that names the read-only folder a run takes the pinned CLI archives from instead of downloading them. */
const CLI_ARCHIVES_FOLDER_VARIABLE = 'HARNESS_CLI_ARCHIVES_DIR';

/** Whether the user can write in `folder`: it tries to create a file there, which it removes again. */
function folderIsWritable(folder: string): boolean {
  const probe = path.join(
    folder,
    `.write-probe-${randomBytes(6).toString('hex')}`,
  );
  try {
    closeSync(openSync(probe, 'wx'));
  } catch {
    return false;
  }
  rmSync(probe, {force: true});
  return true;
}

/** Whether the user can write `file`: it opens it for writing without changing it. */
function fileIsWritable(file: string): boolean {
  try {
    closeSync(openSync(file, 'r+'));
    return true;
  } catch {
    return false;
  }
}

/**
 * The folder `HARNESS_CLI_ARCHIVES_DIR` names in `environment`, where a run finds the pinned CLI archives without the
 * token that reads their repository; none when the variable is not set. Such a run is for iterating, never evidence.
 * Throws, naming the variable, when the variable is set together with `CI` or `GITHUB_ACTIONS` (nothing of that folder
 * may reach an Actions cache or artifact), when the path is not absolute or not a folder, or when the user can write in it
 * (a writable folder would make the pins moot).
 */
export function cliArchivesFolderOf(
  environment: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const folder = environment[CLI_ARCHIVES_FOLDER_VARIABLE];
  if (folder === undefined || folder === '') {
    return undefined;
  }
  if (
    (environment.CI ?? '') !== '' ||
    (environment.GITHUB_ACTIONS ?? '') !== ''
  ) {
    throw new Error(
      `${CLI_ARCHIVES_FOLDER_VARIABLE} is set on an Actions run: the CLI archives come from their repository there`,
    );
  }
  if (
    !path.isAbsolute(folder) ||
    !existsSync(folder) ||
    !statSync(folder).isDirectory()
  ) {
    throw new Error(
      `${CLI_ARCHIVES_FOLDER_VARIABLE}=${folder}: not the absolute path of a folder`,
    );
  }
  if (folderIsWritable(folder)) {
    throw new Error(
      `${CLI_ARCHIVES_FOLDER_VARIABLE}=${folder}: the folder is writable by this user, which would make the pins moot`,
    );
  }
  return folder;
}

/**
 * The pinned CLI archive of `platform` copied from `archivesFolder` into `cacheFolder`, whose bytes are checked against
 * the pin at every use: the copy is what is hashed and what the run serves, so the file checked is the file used. It
 * throws, naming the file, when the archive is missing from the folder, writable by this user or not the pinned bytes,
 * and never asks for a download.
 */
function cliArchiveCopiedOf(
  cacheFolder: string,
  platform: string,
  pinned: PinnedCliArchive,
  archivesFolder: string,
): string {
  const source = path.join(archivesFolder, cliArchiveName(platform));
  if (!existsSync(source)) {
    throw new Error(
      `${source}: the pinned CLI archive is missing from ${CLI_ARCHIVES_FOLDER_VARIABLE}`,
    );
  }
  if (fileIsWritable(source)) {
    throw new Error(
      `${source}: the pinned CLI archive is writable by this user`,
    );
  }
  const copy = path.join(cacheFolder, cliArchiveName(platform));
  mkdirSync(cacheFolder, {recursive: true});
  // Written as a new file of the run's own, not copied with the folder's read-only mode, so a later run can replace it.
  writeFileSync(copy, readFileSync(source));
  if (sha256Of(readFileSync(copy)) !== pinned.sha256) {
    rmSync(copy, {force: true});
    throw new Error(
      `${source}: the pinned CLI archive does not match its sha256`,
    );
  }
  return copy;
}

/**
 * The editor CLI archive for `platform` in `cacheFolder`, downloaded from its pin when it is missing or does not match;
 * none when no archive is pinned for the platform. With `archivesFolder`, the archive is copied from there and checked
 * at every call, and nothing is downloaded. Throws when the download does not match its checksum.
 */
export async function cliArchiveOf(
  cacheFolder: string,
  platform: string,
  download: Download,
  writeFile: (file: string, bytes: Uint8Array) => void,
  pins: Readonly<Record<string, PinnedCliArchive>> = CLI_ARCHIVES,
  archivesFolder?: string,
): Promise<string | undefined> {
  const pinned = pins[platform];
  if (pinned !== undefined && archivesFolder !== undefined) {
    return cliArchiveCopiedOf(cacheFolder, platform, pinned, archivesFolder);
  }
  return pinned === undefined
    ? undefined
    : pinnedFileOf(
        path.join(cacheFolder, cliArchiveName(platform)),
        cliAssetAddress(pinned.assetId),
        pinned.sha256,
        {download, writeFile},
        'the CLI archive download does not match its checksum',
      );
}

/** The archive files of the extension's client cache: `<server>-<platform>[-<quality>].tar.gz`, the platform captured. */
const CLIENT_ARCHIVE = /-((?:alpine|linux)-[a-z0-9]+)(?:-[a-z]+)?\.tar\.gz$/;

/**
 * The extension's default client cache folder in `temporaryFolder`: a folder of the user's own, named with the user's
 * number, where the machine has numbers, and `vscode-remote-containers` itself on Windows.
 */
export function clientCacheFolderOf(
  temporaryFolder: string,
  platform: string,
  userId: number | undefined,
): string {
  return path.join(
    temporaryFolder,
    platform === 'win32' || userId === undefined
      ? 'vscode-remote-containers'
      : `vscode-remote-containers-${String(userId)}`,
  );
}

/** The extension's default client cache folder on this machine. */
export function clientCacheFolder(): string {
  return clientCacheFolderOf(tmpdir(), process.platform, process.getuid?.());
}

/**
 * Removes the server archives of the extension's client cache under `cacheFolder` whose bytes are not the pinned
 * archive of the platform their name gives, and gives the files removed. The extension reuses a cached archive without
 * checking it, so one left by an earlier run, with the wrong bytes under a platform's name, would be installed by
 * every connect; a missing folder has none.
 */
export function removeStaleClientArchives(
  cacheFolder: string,
  checksums: Readonly<Record<string, string>> = SERVER_ARCHIVE.sha256,
): string[] {
  if (!existsSync(cacheFolder)) {
    return [];
  }
  const removed: string[] = [];
  for (const entry of readdirSync(cacheFolder, {recursive: true})) {
    const file = path.join(cacheFolder, String(entry));
    const platform = CLIENT_ARCHIVE.exec(file)?.[1];
    if (
      platform !== undefined &&
      statSync(file).isFile() &&
      sha256Of(readFileSync(file)) !== checksums[platform]
    ) {
      rmSync(file);
      removed.push(file);
    }
  }
  return removed;
}

function sha256Of(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** One DER element: its tag, its length and its content. */
function derElement(tagByte: number, ...contents: readonly Buffer[]): Buffer {
  const content = Buffer.concat(contents);
  const length =
    content.length < 0x80
      ? Buffer.from([content.length])
      : lengthOctets(content.length);
  return Buffer.concat([Buffer.from([tagByte]), length, content]);
}

/** The long form of a DER length. */
function lengthOctets(length: number): Buffer {
  const octets: number[] = [];
  for (let rest = length; rest > 0; rest = Math.floor(rest / 256)) {
    octets.unshift(rest % 256);
  }
  return Buffer.from([0x80 | octets.length, ...octets]);
}

/** A DER object identifier from its dotted form. */
function objectId(dotted: string): Buffer {
  const [first = 0, second = 0, ...rest] = dotted.split('.').map(Number);
  const octets = [first * 40 + second];
  for (const arcValue of rest) {
    const groups = [arcValue % 128];
    for (
      let high = Math.floor(arcValue / 128);
      high > 0;
      high = Math.floor(high / 128)
    ) {
      groups.unshift(0x80 | (high % 128));
    }
    octets.push(...groups);
  }
  return derElement(0x06, Buffer.from(octets));
}

/** A DER UTCTime. */
function utcTime(time: Date): Buffer {
  const text = time.toISOString().replace(/[-:T]/g, '').slice(2, 14);
  return derElement(0x17, Buffer.from(`${text}Z`));
}

/** A positive serial number in minimal DER form: eight random bytes whose first is 1 to 127. */
function serialNumber(): Buffer {
  const serial = randomBytes(8);
  serial.writeUInt8((serial.readUInt8(0) % 127) + 1, 0);
  return serial;
}

/** The base64 of `bytes` in lines of 64 characters, each ending in a line break. */
function pemBody(bytes: Buffer): string {
  const text = bytes.toString('base64');
  let body = '';
  for (let start = 0; start < text.length; start += 64) {
    body += `${text.slice(start, start + 64)}\n`;
  }
  return body;
}

const SEQUENCE = 0x30;
const SHA256_WITH_RSA = '1.2.840.113549.1.1.11';
const COMMON_NAME = '2.5.4.3';
const SUBJECT_ALT_NAME = '2.5.29.17';

/**
 * Makes the run's certificate for the download host's names, signed by its own key (RSA, SHA-256, valid for two days),
 * writes it and the key as PEM into `folder`, and returns the files. Nothing trusts it.
 */
export function makeCertificate(folder: string): {
  certificateFile: string;
  keyFile: string;
} {
  const {publicKey, privateKey} = generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  const algorithm = derElement(
    SEQUENCE,
    objectId(SHA256_WITH_RSA),
    derElement(0x05),
  );
  const name = derElement(
    SEQUENCE,
    derElement(
      0x31,
      derElement(
        SEQUENCE,
        objectId(COMMON_NAME),
        derElement(0x0c, Buffer.from(CERTIFICATE_NAME)),
      ),
    ),
  );
  const now = Date.now();
  const alternativeNames = derElement(
    SEQUENCE,
    ...CERTIFICATE_NAMES.map(hostName =>
      derElement(0x82, Buffer.from(hostName)),
    ),
  );
  const extensions = derElement(
    0xa3,
    derElement(
      SEQUENCE,
      derElement(
        SEQUENCE,
        objectId(SUBJECT_ALT_NAME),
        derElement(0x04, alternativeNames),
      ),
    ),
  );
  const toBeSigned = derElement(
    SEQUENCE,
    derElement(0xa0, derElement(0x02, Buffer.from([2]))),
    derElement(0x02, serialNumber()),
    algorithm,
    name,
    derElement(
      SEQUENCE,
      utcTime(new Date(now - 60_000)),
      utcTime(new Date(now + 2 * 86_400_000)),
    ),
    name,
    publicKey.export({type: 'spki', format: 'der'}),
    extensions,
  );
  const signature = sign('sha256', toBeSigned, privateKey);
  const certificate = derElement(
    SEQUENCE,
    toBeSigned,
    algorithm,
    derElement(0x03, Buffer.from([0]), signature),
  );
  const certificateFile = path.join(folder, 'downloads-certificate.pem');
  const keyFile = path.join(folder, 'downloads-key.pem');
  writeFileSync(
    certificateFile,
    `-----BEGIN CERTIFICATE-----\n${pemBody(certificate)}-----END CERTIFICATE-----\n`,
  );
  writeFileSync(keyFile, privateKey.export({type: 'pkcs8', format: 'pem'}), {
    mode: 0o600,
  });
  return {certificateFile, keyFile};
}

/** What starts a download host. */
export interface DownloadHostOptions {
  /** The addresses it listens on, each with the same two ports. */
  addresses: readonly string[];
  /** The server archives by platform; a request that names no platform gets `defaultPlatform`'s. */
  archiveFiles: Readonly<Record<string, string>>;
  /** The archives of the earlier release by platform, served under `/earlier/<platform>/`; none when no launch asks. */
  earlierArchiveFiles?: Readonly<Record<string, string>>;
  /** The editor CLI's archives by platform, served under `/cli/<platform>/`; none when no launch asks or none is pinned. */
  cliArchiveFiles?: Readonly<Record<string, string>>;
  /** The archive `/cli/` serves while its mode is `broken`: one executable that is no program; none when no launch asks for it. */
  brokenCliArchiveFile?: string;
  defaultPlatform: string;
  certificateFile: string;
  keyFile: string;
  /** One line per request is appended here. */
  logFile: string;
  /** One line per TLS handshake that names a server is appended here: the time, and the server name the client asked for. */
  tlsLogFile: string;
  /** The folder whose `devcontainer-index.json` the host serves under `/templates/`, once the run has written it. */
  templatesFolder: string;
  /** The folder whose `devcontainer-control-manifest.json` the host serves under `/control/`, once the run has written it. */
  controlFolder: string;
  /** The folder whose `<name>.tgz` files the host serves under `/features/`, as a Feature's direct tarball. */
  featuresFolder: string;
  /**
   * The folder of the stand-in for GitHub's REST API, served under `/github/`: `repos/<owner>/<repo>/pulls/<number>.json`
   * answers that pull request, and `repos/<owner>/<repo>/repository.json` that repository.
   */
  githubFolder: string;
  /**
   * The folder of the stand-in for GitHub's git hosting, served under `/git/` (`tools/acceptance-git.ts`): its bare
   * repositories `<owner>/<repo>.git`, which a row writes before the clone it serves.
   */
  gitFolder: string;
  /** The folder of the archives the run's rows build themselves, served under `/serve/<name>/` as the file `<name>`. */
  servedFolder?: string;
}

/** A running download host. */
export interface DownloadHost {
  httpPort: number;
  httpsPort: number;
  /** Closes the held connections and the servers. */
  stop(): Promise<void>;
}

/** The text `/templates/broken-index.json` answers: the start of an index, cut off, so it doesn't parse. */
export const BROKEN_INDEX_TEXT = '{"collections": [';

/**
 * The answer under `/templates/`: the run's index once it is written (404 before), an index that doesn't parse, or a
 * connection dropped before any answer.
 */
function answerTemplates(
  request: IncomingMessage,
  response: ServerResponse,
  templatesFolder: string,
): void {
  const indexFile = path.join(templatesFolder, 'devcontainer-index.json');
  switch (String(request.url).split('/')[2]) {
    case 'devcontainer-index.json':
      if (existsSync(indexFile)) {
        const body = readFileSync(indexFile);
        response.writeHead(200, {
          'Content-Type': 'application/json',
          'Content-Length': body.length,
        });
        response.end(body);
        return;
      }
      break;
    case 'broken-index.json':
      response.writeHead(200, {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(BROKEN_INDEX_TEXT),
      });
      response.end(BROKEN_INDEX_TEXT);
      return;
    case 'unreachable':
      request.socket.destroy();
      return;
    default:
      break;
  }
  response.writeHead(404, {'Content-Length': 0});
  response.end();
}

/** The answer under `/control/`: the run's control manifest once it is written (404 before), or a connection dropped. */
function answerControl(
  request: IncomingMessage,
  response: ServerResponse,
  controlFolder: string,
): void {
  const manifestFile = path.join(
    controlFolder,
    'devcontainer-control-manifest.json',
  );
  const requested = String(request.url).split('/')[2];
  if (requested === 'unreachable') {
    request.socket.destroy();
    return;
  }
  if (
    requested === 'devcontainer-control-manifest.json' &&
    existsSync(manifestFile)
  ) {
    const body = readFileSync(manifestFile);
    response.writeHead(200, {
      'Content-Type': 'application/json',
      'Content-Length': body.length,
    });
    response.end(body);
    return;
  }
  response.writeHead(404, {'Content-Length': 0});
  response.end();
}

/** The answer under `/features/`: the `<name>.tgz` of the run's folder, or 404 for any other name or a missing file. */
function answerFeatures(
  response: ServerResponse,
  featuresFolder: string,
  url: string,
): void {
  const name = /^\/features\/([A-Za-z0-9._-]+\.tgz)$/.exec(
    url.split('?')[0] ?? '',
  )?.[1];
  const file = name === undefined ? undefined : path.join(featuresFolder, name);
  if (file === undefined || !existsSync(file)) {
    response.writeHead(404, {'Content-Length': 0});
    response.end();
    return;
  }
  const body = readFileSync(file);
  response.writeHead(200, {
    'Content-Type': 'application/gzip',
    'Content-Length': body.length,
  });
  response.end(body);
}

/**
 * The answer under `/github/`, as GitHub's public REST API answers: a pull request is the one of the leading digits of
 * its segment (`1abc` and `1.5` are pull request 1). A segment that doesn't start with a digit from 1 to 9 (`abc`, `0`,
 * `-1`), a number the folder has no file for and a repository it has no file for are 404, with GitHub's own body.
 */
function answerGithub(
  response: ServerResponse,
  githubFolder: string,
  url: string,
): void {
  const requested = url.split('?')[0] ?? '';
  const pull =
    /^\/github\/repos\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)\/pulls\/([^/]*)$/.exec(
      requested,
    );
  const repository =
    /^\/github\/repos\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/.exec(requested);
  const digits = /^[1-9][0-9]{0,8}/.exec(pull?.[3] ?? '')?.[0];
  const file =
    pull !== null && digits !== undefined
      ? path.join(
          githubFolder,
          'repos',
          String(pull[1]),
          String(pull[2]),
          'pulls',
          `${digits}.json`,
        )
      : repository === null
        ? undefined
        : path.join(
            githubFolder,
            'repos',
            String(repository[1]),
            String(repository[2]),
            'repository.json',
          );
  if (file === undefined || !existsSync(file)) {
    response.writeHead(404, {'Content-Type': 'application/json'});
    response.end('{"message":"Not Found"}');
    return;
  }
  const body = readFileSync(file);
  response.writeHead(200, {
    'Content-Type': 'application/json',
    'Content-Length': body.length,
  });
  response.end(body);
}

/**
 * The archive a request gets: the one of the platform it names, the default platform's when it names none, and none for
 * a platform the run serves no archive for.
 */
function archiveFileOf(
  url: string,
  options: Pick<DownloadHostOptions, 'archiveFiles' | 'defaultPlatform'>,
): string | undefined {
  return options.archiveFiles[
    requestedPlatform(url) ?? options.defaultPlatform
  ];
}

/**
 * The archive of `files` for the platform a request's path names (`/earlier/` and `/cli/`), and none for a platform it
 * has no archive of, or when the run fetched none.
 */
function namedArchiveOf(
  url: string,
  files: Readonly<Record<string, string>> | undefined,
): string | undefined {
  const platform = requestedPlatform(url);
  return platform === undefined ? undefined : files?.[platform];
}

/**
 * The archive a `/machine/` request gets: the run's archive of the system the request names (`linux` or `alpine`),
 * whatever architecture it names, for a host whose `uname` reports another machine than the one it runs on; none for a
 * system the run has no archive of, or a path that names no platform.
 */
function machineArchiveOf(
  url: string,
  options: Pick<DownloadHostOptions, 'archiveFiles'>,
): string | undefined {
  const system = requestedPlatform(url)?.split('-')[0];
  const platform = Object.keys(options.archiveFiles).find(
    name => name.split('-')[0] === system,
  );
  return platform === undefined ? undefined : options.archiveFiles[platform];
}

/**
 * The archive a `/serve/<name>/` request gets: the file `<name>` in the folder the run's rows write their own archives
 * to, with its own length; none for a name that is not one plain file name there, or has no such file.
 */
function servedArchiveOf(
  url: string,
  servedFolder: string | undefined,
): string | undefined {
  const name = url.split('/')[2] ?? '';
  if (servedFolder === undefined || !/^\w[\w.-]*$/.test(name)) {
    return undefined;
  }
  const file = path.join(servedFolder, name);
  return existsSync(file) ? file : undefined;
}

/**
 * The archive's answers: whole (`ok`), cut after its first megabyte (`cut`), stopped after its first megabyte with the
 * connection held open (`stall`) or in chunks at a slow pace (`slow`); 404 when the run serves no archive for the
 * platform asked.
 */
function answerArchive(
  request: IncomingMessage,
  response: ServerResponse,
  archiveFile: string | undefined,
  held: Set<Socket>,
): void {
  if (archiveFile === undefined) {
    answerMissing(response);
    return;
  }
  const body = readFileSync(archiveFile);
  switch (String(request.url).split('/')[1]) {
    case 'cut':
      response.writeHead(200, {'Content-Length': body.length});
      response.write(body.subarray(0, CUT_BYTES), () => {
        request.socket.destroy();
      });
      return;
    case 'stall':
      response.writeHead(200, {
        'Content-Length': body.length,
        'Access-Control-Allow-Origin': '*',
      });
      response.write(body.subarray(0, CUT_BYTES));
      held.add(request.socket);
      request.socket.once('close', () => held.delete(request.socket));
      return;
    case 'slow':
      sendSlowly(response, body);
      return;
    default:
      answerWhole(response, body);
  }
}

/** An empty 404. */
function answerMissing(response: ServerResponse): void {
  response.writeHead(404, {'Content-Length': 0});
  response.end();
}

/** `body` whole, with its length. */
function answerWhole(response: ServerResponse, body: Buffer): void {
  response.writeHead(200, {'Content-Length': body.length});
  response.end(body);
}

/**
 * The answer of `hostrefused` and `hostjunk`, which fail only the downloaders of a host (`wget` and `curl`): an empty
 * 404 for the first, bytes that are not the archive for the second; any other client gets the archive whole.
 */
function answerToDownloaders(
  request: IncomingMessage,
  response: ServerResponse,
  archiveFile: string | undefined,
  held: Set<Socket>,
): void {
  if (!/wget|curl/i.test(request.headers['user-agent'] ?? '')) {
    answerArchive(request, response, archiveFile, held);
    return;
  }
  if (String(request.url).split('/')[1] === 'hostrefused') {
    response.writeHead(404, {'Content-Length': 0});
    response.end();
    return;
  }
  response.writeHead(200, {'Content-Length': JUNK_BYTES});
  response.end(randomBytes(JUNK_BYTES));
}

/** The answer to one request, chosen by the first segment of its path. */
function answer(
  request: IncomingMessage,
  response: ServerResponse,
  options: Pick<
    DownloadHostOptions,
    | 'archiveFiles'
    | 'earlierArchiveFiles'
    | 'cliArchiveFiles'
    | 'brokenCliArchiveFile'
    | 'defaultPlatform'
    | 'templatesFolder'
    | 'controlFolder'
    | 'featuresFolder'
    | 'githubFolder'
    | 'gitFolder'
    | 'servedFolder'
  >,
  held: Set<Socket>,
  cliMode: CliMode,
): void {
  switch (String(request.url).split('/')[1]) {
    case 'templates':
      answerTemplates(request, response, options.templatesFolder);
      return;
    case 'control':
      answerControl(request, response, options.controlFolder);
      return;
    case 'features':
      answerFeatures(response, options.featuresFolder, String(request.url));
      return;
    case 'github':
      answerGithub(response, options.githubFolder, String(request.url));
      return;
    case 'git':
      answerGit(request, response, options.gitFolder);
      return;
    case 'ok':
    case 'cut':
    case 'stall':
    case 'slow':
      answerArchive(
        request,
        response,
        archiveFileOf(String(request.url), options),
        held,
      );
      return;
    case 'hostrefused':
    case 'hostjunk':
      answerToDownloaders(
        request,
        response,
        archiveFileOf(String(request.url), options),
        held,
      );
      return;
    case 'earlier':
      answerArchive(
        request,
        response,
        namedArchiveOf(String(request.url), options.earlierArchiveFiles),
        held,
      );
      return;
    case 'cli':
      answerArchive(
        request,
        response,
        cliMode === 'broken'
          ? options.brokenCliArchiveFile
          : cliMode === 'missing'
            ? undefined
            : namedArchiveOf(String(request.url), options.cliArchiveFiles),
        held,
      );
      return;
    case 'serve':
      answerArchive(
        request,
        response,
        servedArchiveOf(String(request.url), options.servedFolder),
        held,
      );
      return;
    case 'machine':
      answerArchive(
        request,
        response,
        machineArchiveOf(String(request.url), options),
        held,
      );
      return;
    case 'licence': {
      const terms = `${FIXTURE_LICENCE_LINES.join('\n')}\n`;
      response.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Length': Buffer.byteLength(terms),
      });
      response.end(terms);
      return;
    }
    case 'missing':
      response.writeHead(404, {'Content-Length': 0});
      response.end();
      return;
    case 'missing-cors':
      response.writeHead(404, {
        'Content-Length': 0,
        'Access-Control-Allow-Origin': '*',
      });
      response.end();
      return;
    case 'busy':
      response.writeHead(503, {'Content-Length': 0});
      response.end();
      return;
    case 'junk':
      response.writeHead(200, {'Content-Length': JUNK_BYTES});
      response.end(randomBytes(JUNK_BYTES));
      return;
    case 'hang':
      held.add(request.socket);
      request.socket.once('close', () => held.delete(request.socket));
      return;
    default:
      response.writeHead(404, {'Content-Length': 0});
      response.end();
  }
}

/** Sends `body` in chunks, one at each tick. */
function sendSlowly(response: ServerResponse, body: Uint8Array): void {
  response.writeHead(200, {'Content-Length': body.length});
  let offset = 0;
  const timer = setInterval(() => {
    response.write(body.subarray(offset, offset + SLOW_CHUNK));
    offset += SLOW_CHUNK;
    if (offset >= body.length) {
      clearInterval(timer);
      response.end();
    }
  }, SLOW_TICK_MILLISECONDS);
  response.once('close', () => {
    clearInterval(timer);
  });
}

/** Listens on `address` and `port` (0 for any), and gives the port it got. */
function listen(
  server: Server,
  address: string,
  port: number,
): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, address, () => {
      server.off('error', reject);
      const bound = server.address();
      resolve((bound as AddressInfo).port);
    });
  });
}

/** Closes a server, resolving also when it was never listening. */
function close(server: Server): Promise<void> {
  return new Promise(resolve => {
    server.close(() => {
      resolve();
    });
    server.closeAllConnections();
  });
}

/**
 * Appends one line for `request` to `logFile`: the time, the method, the path and the user agent, and `[authorization]`
 * after them when the request carries that header, whose value is never written.
 */
function logRequest(logFile: string, request: IncomingMessage): void {
  appendFileSync(
    logFile,
    `${new Date().toISOString()} ${String(request.method)} ${String(request.url)} ${request.headers['user-agent'] ?? ''}${request.headers.authorization === undefined ? '' : ' [authorization]'}\n`,
  );
}

/** A stand-in host that serves fixed archives at fixed paths, over HTTP on one address, and answers nothing else. */
export interface PinnedHostOptions {
  /** The addresses it listens on, each with the same port. */
  addresses: readonly string[];
  /** The port it listens on; 0 for any free one, which the first address takes and the others share. */
  port: number;
  /** Each archive file by the exact path a request names it at; any other path, or a method but GET or HEAD, gets 404. */
  archives: Readonly<Record<string, string>>;
  /** One line per request is appended here. */
  logFile: string;
}

/** A running pinned host. */
export interface PinnedHost {
  port: number;
  /** Closes its connections and its servers. */
  stop(): Promise<void>;
}

/** The archive a pinned host answers `request` with: the one its path names exactly, for GET or HEAD only. */
function pinnedArchiveOf(
  request: IncomingMessage,
  archives: Readonly<Record<string, string>>,
): string | undefined {
  const requested = String(request.url).split('?')[0] ?? '';
  return (request.method === 'GET' || request.method === 'HEAD') &&
    Object.hasOwn(archives, requested)
    ? archives[requested]
    : undefined;
}

/**
 * Starts a pinned host on every address of `options`: each archive whole at its own path, and 404 for anything else. It
 * never fetches anything: what it serves is on this machine before it starts. An address it cannot listen on fails the
 * start and leaves nothing listening.
 */
export async function startPinnedHost(
  options: PinnedHostOptions,
): Promise<PinnedHost> {
  function handle(request: IncomingMessage, response: ServerResponse): void {
    logRequest(options.logFile, request);
    const archiveFile = pinnedArchiveOf(request, options.archives);
    if (archiveFile === undefined) {
      answerMissing(response);
    } else {
      answerWhole(response, readFileSync(archiveFile));
    }
  }
  const servers: Server[] = [];
  let port = options.port;
  try {
    for (const address of options.addresses) {
      const server = createHttpServer(handle);
      servers.push(server);
      port = await listen(server, address, port);
    }
  } catch (caught) {
    await Promise.all(servers.map(close));
    throw caught;
  }
  return {
    port,
    stop: async () => {
      await Promise.all(servers.map(close));
    },
  };
}

/** Starts the download host on every address of `options`, with one HTTP and one HTTPS port shared by them. */
export async function startDownloadHost(
  options: DownloadHostOptions,
): Promise<DownloadHost> {
  const held = new Set<Socket>();
  let cliMode: CliMode = 'run';
  function handle(request: IncomingMessage, response: ServerResponse): void {
    logRequest(options.logFile, request);
    const setMode = cliModeOf(String(request.url));
    if (setMode !== undefined) {
      cliMode = setMode;
      response.writeHead(204);
      response.end();
      return;
    }
    if (request.url === DROP_HUNG_PATH) {
      for (const socket of held) {
        socket.destroy();
      }
      held.clear();
      response.writeHead(204);
      response.end();
      return;
    }
    answer(request, response, options, held, cliMode);
  }
  const secureOptions = {
    cert: readFileSync(options.certificateFile),
    key: readFileSync(options.keyFile),
  };
  const context = createSecureContext(secureOptions);
  const servers: Server[] = [];
  let httpPort = 0;
  let httpsPort = 0;
  try {
    for (const address of options.addresses) {
      const plain = createHttpServer(handle);
      servers.push(plain);
      httpPort = await listen(plain, address, httpPort);
      const secure = createHttpsServer(
        {
          ...secureOptions,
          SNICallback: (servername, done) => {
            appendFileSync(
              options.tlsLogFile,
              `${new Date().toISOString()} ${servername}\n`,
            );
            done(null, context);
          },
        },
        handle,
      );
      servers.push(secure);
      httpsPort = await listen(secure, address, httpsPort);
    }
  } catch (caught) {
    await Promise.all(servers.map(close));
    throw caught;
  }
  return {
    httpPort,
    httpsPort,
    stop: async () => {
      for (const socket of held) {
        socket.destroy();
      }
      await Promise.all(servers.map(close));
    },
  };
}

/** The Feature tarball of the run's fixture, by name under `/features/`: the CLI refuses any name but `devcontainer-feature-<id>.tgz`. */
const FEATURE_TARBALL = 'devcontainer-feature-c92-tarball.tgz';

/** Where the download host serves the stand-in git repositories from. */
function servedGitFolder(runFolder: string): string {
  return path.join(runFolder, 'downloads', 'git');
}

/** Where the download host serves the archives the run's rows build themselves from, under `/serve/<name>/`. */
export function servedArchivesFolder(runFolder: string): string {
  return path.join(runFolder, 'downloads', 'served');
}

/** Where the download host serves Feature tarballs from. */
function servedFeaturesFolder(runFolder: string): string {
  return path.join(runFolder, 'downloads', 'features');
}

/**
 * Packs the fixture Feature under `root` into its tarball in the run's features folder, as the dev container
 * specification's Feature tarballs are: the Feature's files at the top of a gzipped tar.
 */
function packFeatureTarball(
  command: CommandRunner,
  root: string,
  runFolder: string,
): void {
  const folder = servedFeaturesFolder(runFolder);
  mkdirSync(folder, {recursive: true});
  checked(command, 'tar', [
    '-czf',
    path.join(folder, FEATURE_TARBALL),
    '-C',
    path.join(
      root,
      'tests',
      'acceptance',
      'containers-features',
      'fixtures',
      'tarball-feature',
    ),
    '.',
  ]);
}

/**
 * The stand-in archive of the editor's CLI for `platform`, made by the run in `runFolder` for a launch whose case only
 * needs the client to fetch it and the host to receive it: a gzipped tar of one script that does nothing, with no pin and
 * no token. It is not a CLI, so a step that runs it fails; the file is its path.
 */
export function standInCliArchiveOf(
  command: CommandRunner,
  runFolder: string,
  platform: string,
): string {
  const folder = path.join(runFolder, 'downloads', 'cli-stand-in', platform);
  mkdirSync(folder, {recursive: true});
  writeFileSync(path.join(folder, STAND_IN_CLI_NAME), STAND_IN_CLI_SCRIPT, {
    mode: 0o755,
  });
  const archive = path.join(folder, `cli-${platform}.tar.gz`);
  checked(command, 'tar', ['-czf', archive, '-C', folder, STAND_IN_CLI_NAME]);
  return archive;
}

/**
 * The archive of the editor's CLI that no host can run, for the `broken` mode of `/cli/`: a gzipped tar of one file under
 * the CLI's name whose bytes are no program for any platform (every byte value, so a shell refuses it as a binary).
 */
export function brokenCliArchiveOf(
  command: CommandRunner,
  runFolder: string,
): string {
  const folder = path.join(runFolder, 'downloads', 'cli-broken');
  mkdirSync(folder, {recursive: true});
  writeFileSync(
    path.join(folder, STAND_IN_CLI_NAME),
    Buffer.from([...Array.from({length: 256}).keys()]),
    {mode: 0o755},
  );
  const archive = path.join(folder, 'cli-broken.tar.gz');
  checked(command, 'tar', ['-czf', archive, '-C', folder, STAND_IN_CLI_NAME]);
  return archive;
}

/** `file` with forward slashes, as the variables carry a path on every client, Windows included. */
export function forwardSlashes(file: string): string {
  return file.replaceAll('\\', '/');
}

/**
 * The harness variables of a download host: its bases as the harness host and as the editor reach it, its log, the
 * certificate file the CLI of a launch can trust, and the address of the fixture Feature's tarball on the runner's own
 * `localhost`. With `distroAddress`, the Windows side's address a WSL 2 distro reaches the host at, its HTTP base. There is no
 * HTTPS base: the run's certificate holds DNS names and no IP address, so a client in the distro would refuse it. A row in a WSL 1 distro uses `HARNESS_DOWNLOADS_LOCAL` (the loopback, over HTTP) instead, since WSL 1
 * shares Windows' network stack.
 */
export function downloadVariables(
  host: Pick<DownloadHost, 'httpPort' | 'httpsPort'>,
  logFile: string,
  tlsLogFile: string,
  certificateFile: string,
  earlier?: {
    platform: string;
    release: Pick<ServerRelease, 'tagName' | 'commit'>;
  },
  distroAddress?: string,
  containerNumber?: string,
): Record<string, string> {
  return {
    ...(containerNumber === undefined
      ? {}
      : {
          // The base a container of the engine reaches the host at by its address, where no name is added to the container.
          HARNESS_DOWNLOADS_BRIDGE: `http://${containerNumber}:${String(host.httpPort)}`,
        }),
    ...(distroAddress === undefined
      ? {}
      : {
          HARNESS_DOWNLOADS_DISTRO_BASE: `http://${distroAddress}:${String(host.httpPort)}`,
        }),
    ...(earlier === undefined
      ? {}
      : {
          // The address the harness host reaches the earlier release's archive of its own platform at, with no placeholder.
          HARNESS_EARLIER_SERVER_URL: `http://downloads:${String(host.httpPort)}/earlier/${earlier.platform}/${serverArchiveName(earlier.platform, earlier.release)}`,
          HARNESS_EARLIER_SERVER_VERSION: earlier.release.tagName,
          HARNESS_EARLIER_SERVER_COMMIT: earlier.release.commit ?? '',
        }),
    HARNESS_DOWNLOADS_CERTIFICATE: certificateFile,
    HARNESS_FEATURE_TARBALL_URL: `https://localhost:${String(host.httpsPort)}/features/${FEATURE_TARBALL}`,
    HARNESS_DOWNLOADS_HTTP: `http://downloads:${String(host.httpPort)}`,
    HARNESS_DOWNLOADS_HTTPS: `https://downloads:${String(host.httpsPort)}`,
    HARNESS_DOWNLOADS_LICENSED: `https://${UPDATE_SERVICE_NAME}:${String(host.httpsPort)}`,
    HARNESS_DOWNLOADS_LOCAL: `http://127.0.0.1:${String(host.httpPort)}`,
    HARNESS_DOWNLOADS_LOG: logFile,
    HARNESS_DOWNLOADS_PORT: String(host.httpPort),
    HARNESS_DOWNLOADS_TLS_LOG: tlsLogFile,
  };
}

/**
 * The `docker run` arguments that give the harness host the download host's names at `containerAddress`, the client as
 * the engine's containers reach it (`clientReachOf`): Docker's `host-gateway` on Linux.
 */
export function downloadHostArguments(
  containerAddress = 'host-gateway',
): string[] {
  return DOWNLOAD_HOST_NAMES.flatMap(name => [
    '--add-host',
    `${name}:${containerAddress}`,
  ]);
}

/** The pattern of the harness host's hosts line that gives the update service's name the gateway's address. */
const UPDATE_SERVICE_LINE = `[[:space:]]${UPDATE_SERVICE_NAME.replaceAll('.', '\\.')}$`;

/**
 * The command, for the harness host's `sh` as root, that makes the update service's name resolve to the download host
 * (`pinned`) or through DNS to the service itself. The host starts pinned; unpinning keeps the line in
 * `<hosts>.update-service`, and pinning again puts it back. The hosts file is a bind mount, so it is rewritten in place,
 * never replaced.
 */
export function updateServicePinCommand(
  pinned: boolean,
  hostsFile = '/etc/hosts',
): string {
  const kept = `${hostsFile}.update-service`;
  const next = `${hostsFile}.next`;
  return pinned
    ? `cat ${kept} >> ${hostsFile} && rm ${kept}`
    : `grep '${UPDATE_SERVICE_LINE}' ${hostsFile} > ${kept} && ` +
        `grep -v '${UPDATE_SERVICE_LINE}' ${hostsFile} > ${next} && ` +
        `cat ${next} > ${hostsFile} && rm ${next}`;
}

/** The hosts line that gives the download host's own name the loopback, where the download host also listens. */
export const DOWNLOADS_LOOPBACK_LINE = '127.0.0.1 downloads';

/**
 * The command, for `sh` as root, that adds `DOWNLOADS_LOOPBACK_LINE` to `hostsFile` (`pinned`) or takes it out again.
 * The file may be a bind mount, so it is appended to and rewritten in place, never replaced. Pinning twice adds the
 * line once.
 */
export function downloadsNamePinCommand(
  pinned: boolean,
  hostsFile = '/etc/hosts',
): string {
  const next = `${hostsFile}.next`;
  return pinned
    ? `grep -qx '${DOWNLOADS_LOOPBACK_LINE}' ${hostsFile} || echo '${DOWNLOADS_LOOPBACK_LINE}' >> ${hostsFile}`
    : `{ grep -vx '${DOWNLOADS_LOOPBACK_LINE}' ${hostsFile} > ${next}; cat ${next} > ${hostsFile}; rm ${next}; }`;
}

/** Runs `body`; when it fails, runs `undo` first and then rethrows the failure, so a change made before it is never left. */
export async function undoneOnFailure<Result>(
  undo: () => Promise<void>,
  body: () => Promise<Result>,
): Promise<Result> {
  try {
    return await body();
  } catch (error) {
    await undo();
    throw error;
  }
}

/** The address of Docker's bridge gateway, where `host-gateway` points. */
export function bridgeGateway(command: CommandRunner): string {
  return checked(command, 'docker', [
    'network',
    'inspect',
    'bridge',
    '--format',
    '{{(index .IPAM.Config 0).Gateway}}',
  ]).trim();
}

/** Where the download host listens on the client, and the address the engine's containers reach it at. */
export interface ClientReach {
  /** The client's addresses the download host listens on: the loopback and at most one other, never every interface. */
  listen: string[];
  /** The value `--add-host` gives the download host's names inside a container. */
  containerAddress: string;
  /** The Windows side's address a WSL 2 distro reaches the host at, with the engine in that distro. */
  distroAddress?: string;
  /** The address itself, where `containerAddress` is a name only Docker resolves; none when the engine gives no address. */
  containerNumber?: string;
}

/** The harness host's own base image, by its digest, where the name lima gives the client is resolved. */
const LIMA_LOOKUP_IMAGE =
  'alpine:3.22@sha256:5291449c3df73caf6ed85e649dec1b9e818b39a5d8c871e97afc13e9cd5e8fa8';

/** An IPv4 address, as a lookup or a route prints it. */
const IPV4_ADDRESS = /^\d{1,3}(?:\.\d{1,3}){3}$/u;

/** The `docker info` format of the engine's operating system, which Docker Desktop's engine gives as its own name. */
export const ENGINE_SYSTEM_FORMAT = '{{.OperatingSystem}}';

/** Whether the client's engine is Docker Desktop's, by the operating system it reports; an engine that doesn't answer isn't. */
function isDockerDesktop(command: CommandRunner): boolean {
  const info = command('docker', ['info', '--format', ENGINE_SYSTEM_FORMAT]);
  return info.status === 0 && info.stdout.trim() === 'Docker Desktop';
}

/**
 * How the download host and the engine's containers reach each other on the client's `platform`.
 * On Linux the engine runs on the client, so the host also listens on Docker's bridge gateway, which `host-gateway`
 * names. With colima on macOS the engine is in a lima VM, which names the client `host.lima.internal` and forwards it to
 * the client's loopback. Docker Desktop's engine on Windows forwards `host-gateway` to the client's loopback, as on
 * Linux but with nothing else to listen on. With the engine in a WSL2 distro of its own, the distro's default route goes
 * to the Windows side's WSL adapter, so the host also listens there.
 */
export function clientReachOf(
  platform: NodeJS.Platform,
  command: CommandRunner,
): ClientReach {
  if (platform === 'darwin') {
    const lookup = checked(command, 'docker', [
      'run',
      '--rm',
      LIMA_LOOKUP_IMAGE,
      'getent',
      'hosts',
      'host.lima.internal',
    ]);
    const address = lookup.trim().split(/\s+/u)[0] ?? '';
    if (!IPV4_ADDRESS.test(address)) {
      throw new Error(
        `the engine's containers do not resolve host.lima.internal to an address (got ${JSON.stringify(lookup.trim())})`,
      );
    }
    return {
      listen: ['127.0.0.1'],
      containerAddress: address,
      containerNumber: address,
    };
  }
  if (platform === 'win32') {
    if (isDockerDesktop(command)) {
      return {listen: ['127.0.0.1'], containerAddress: 'host-gateway'};
    }
    const route = checked(command, 'wsl.exe', [
      '-e',
      'ip',
      '-4',
      'route',
      'show',
      'default',
    ]);
    const gateway = /\bvia\s+(\S+)/u.exec(route)?.[1] ?? '';
    if (!IPV4_ADDRESS.test(gateway)) {
      throw new Error(
        `the WSL distro has no IPv4 default route to the Windows host (got ${JSON.stringify(route.trim())})`,
      );
    }
    return {
      listen: ['127.0.0.1', gateway],
      containerAddress: gateway,
      distroAddress: gateway,
      containerNumber: gateway,
    };
  }
  const gateway = bridgeGateway(command);
  return {
    listen: ['127.0.0.1', gateway],
    containerAddress: 'host-gateway',
    containerNumber: gateway,
  };
}

/** The download host of a run: the variables the launches get, and its end. */
export interface RunDownloads {
  variables: Record<string, string>;
  /** The address `downloadHostArguments` gives the containers of the run. */
  containerAddress: string;
  stop(): Promise<void>;
}

/**
 * Starts the download host of a run in `runFolder`: the Alpine and glibc server archives for this machine's
 * architecture from the cache under `root`, the run's certificate, and the two ports on the client addresses
 * `clientReachOf` gives for `clientPlatform`. With `earlier`, the archives of that release too, served under `/earlier/<platform>/`; with
 * `cliSource`, the editor CLI's archives its pins name for those platforms, fetched with its own download and served under
 * `/cli/<platform>/`; with `cliStandIn`, a stand-in archive of the CLI (`standInCliArchiveOf`) there for each platform
 * the pins give none; with `macHost`, the macOS server for the architecture too.
 */
export async function startRunDownloads(
  command: CommandRunner,
  download: Download,
  root: string,
  runFolder: string,
  architecture: string = process.arch,
  checksums: Readonly<Record<string, string>> = SERVER_ARCHIVE.sha256,
  earlier?: ServerRelease,
  cliSource?: {
    pins: Readonly<Record<string, PinnedCliArchive>>;
    download: Download;
    /** The read-only folder the pinned archives are taken from, `cliArchivesFolderOf`'s. */
    archivesFolder?: string | undefined;
  },
  clientPlatform: NodeJS.Platform = process.platform,
  cliStandIn = false,
  macHost = false,
): Promise<RunDownloads> {
  const platforms = servedPlatforms(architecture);
  const archiveFiles: Record<string, string> = {};
  const earlierArchiveFiles: Record<string, string> = {};
  const cliArchiveFiles: Record<string, string> = {};
  for (const platform of platforms) {
    archiveFiles[platform] = await serverArchiveOf(
      path.join(root, '.vscode-test', 'downloads'),
      platform,
      download,
      writeFileSync,
      checksums,
    );
    if (earlier !== undefined) {
      earlierArchiveFiles[platform] = await serverArchiveOf(
        path.join(root, '.vscode-test', 'downloads'),
        platform,
        download,
        writeFileSync,
        earlier.sha256,
        earlier,
      );
    }
    const cliFile =
      cliSource === undefined
        ? undefined
        : await cliArchiveOf(
            path.join(root, '.vscode-test', 'downloads'),
            platform,
            cliSource.download,
            writeFileSync,
            cliSource.pins,
            cliSource.archivesFolder,
          );
    if (cliFile !== undefined) {
      cliArchiveFiles[platform] = cliFile;
    } else if (cliStandIn) {
      cliArchiveFiles[platform] = standInCliArchiveOf(
        command,
        runFolder,
        platform,
      );
    }
  }
  if (macHost) {
    const platform = macHostPlatform(architecture);
    archiveFiles[platform] = await serverArchiveOf(
      path.join(root, '.vscode-test', 'downloads'),
      platform,
      download,
      writeFileSync,
      checksums,
    );
  }
  for (const file of removeStaleClientArchives(
    clientCacheFolder(),
    checksums,
  )) {
    console.log(`acceptance: removed a stale server archive: ${file}`);
  }
  const folder = path.join(runFolder, 'downloads');
  mkdirSync(folder, {recursive: true});
  const certificate = makeCertificate(folder);
  packFeatureTarball(command, root, runFolder);
  const logFile = path.join(folder, 'requests.log');
  writeFileSync(logFile, '');
  const tlsLogFile = path.join(runFolder, 'downloads-tls.log');
  writeFileSync(tlsLogFile, '');
  const reach = clientReachOf(clientPlatform, command);
  const host = await startDownloadHost({
    addresses: reach.listen,
    archiveFiles,
    earlierArchiveFiles,
    cliArchiveFiles,
    ...(cliSource === undefined && !cliStandIn
      ? {}
      : {brokenCliArchiveFile: brokenCliArchiveOf(command, runFolder)}),
    defaultPlatform: platforms[0],
    ...certificate,
    logFile,
    tlsLogFile,
    templatesFolder: servedTemplatesFolder(runFolder),
    controlFolder: servedControlFolder(runFolder),
    featuresFolder: servedFeaturesFolder(runFolder),
    servedFolder: servedArchivesFolder(runFolder),
    githubFolder: path.join(
      root,
      'tests',
      'acceptance',
      'containers-volume',
      'github-api',
    ),
    gitFolder: servedGitFolder(runFolder),
  });
  return {
    variables: downloadVariables(
      host,
      forwardSlashes(logFile),
      forwardSlashes(tlsLogFile),
      forwardSlashes(certificate.certificateFile),
      earlier === undefined
        ? undefined
        : {platform: platforms[0], release: earlier},
      reach.distroAddress,
      reach.containerNumber,
    ),
    containerAddress: reach.containerAddress,
    stop: () => host.stop(),
  };
}
