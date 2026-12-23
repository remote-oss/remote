import type {HostChannel, ScriptOutcome, ScriptRequest} from 'lib-host';
import type {Logger} from 'lib-log';
import type {ProductProfile} from 'lib-product';
import type {ProbedHost} from 'lib-server';
import type {DistroRow} from 'lib-wsl';

/** A product of its own, so that no row reads a real product's names. */
export const PROFILE: ProductProfile = {
  applicationName: 'wslfixture',
  version: '9.8.7',
  commit: 'abc123',
  quality: 'stable',
  release: '',
  serverApplicationName: 'wslfixture-server',
  serverDataFolderName: '.wslfixture-server',
  dataFolderName: '.wslfixture',
  tunnelApplicationName: 'wslfixture-tunnel',
  urlProtocol: 'wslfixture',
  serverDownloadRedirectHosts: [],
  serverDownloadUrlTemplate: '',
  cliDownloadUrlTemplate: '',
  updateUrl: '',
  downloadUrl: '',
  serverLicense: [],
  serverLicenseUrl: '',
};

/** A row of the distro list: version 2 and stopped unless the row says otherwise. */
export function distroRow(
  name: string,
  options: {isDefault?: boolean; version?: DistroRow['version']} = {},
): DistroRow {
  return {
    name,
    isDefault: options.isDefault ?? false,
    state: 'stopped',
    version: options.version ?? 2,
  };
}

/** A logger that keeps its info lines in `lines`. */
export function loggerInto(lines: string[]): Logger {
  function none(): void {
    return undefined;
  }
  return {
    trace: none,
    debug: none,
    info: (line: string) => {
      lines.push(line);
    },
    warn: none,
    error: none,
  } as unknown as Logger;
}

/** A distro's probe answer: an Ubuntu with wget, its server not installed. */
export const HOST: ProbedHost = {
  operatingSystem: 'linux',
  architecture: 'x64',
  libc: 'glibc',
  release: 'ubuntu',
  prettyName: 'Ubuntu',
  home: '/home/user',
  temporaryFolder: '/tmp',
  loginShell: '/bin/bash',
  tools: ['wget'],
  busyboxWget: false,
  sshAuthSock: '',
  display: '',
  installed: false,
  installFolder: '/home/user/.wslfixture-server/bin/abc123',
  treeComplete: false,
};

/** A channel whose every script prints `printed` and ends with `outcome`; each request is kept in `requests`. */
export function channelAnswering(
  requests: ScriptRequest[],
  printed: readonly string[] = [],
  outcome: ScriptOutcome = {kind: 'exited', status: 0},
): HostChannel {
  return {
    runScript: (request, onLine) => {
      requests.push(request);
      for (const line of printed) {
        onLine(line);
      }
      return Promise.resolve(outcome);
    },
    copyToHost: () => Promise.reject(new Error('not asked')),
    identity: () => 'Ubuntu',
    platformHint: () => 'linux',
    clientPathOnHost: localFile => Promise.resolve(localFile),
  };
}
