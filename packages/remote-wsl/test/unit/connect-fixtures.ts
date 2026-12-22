import type {Logger} from 'lib-log';
import type {ProductProfile} from 'lib-product';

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
