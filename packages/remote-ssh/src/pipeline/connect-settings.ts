/**
 * @fileoverview The settings a connect reads, each read when its step needs it, so a change takes effect at the next
 * connect: the server's per-host values, the connection's request, the terms, the tunnel's path and the shared
 * connection's switches. The values are as the editor reports them; the steps judge them.
 */

import type {ClientPlatform} from 'lib-ssh';
import {
  type DefaultForwards,
  effectiveUseLocalServer,
  parseDefaultForwards,
  type TunnelSettings,
} from 'lib-forwarding';
import {readSetting, type SettingHost} from 'lib-identifiers';
import type {LocalDownloadMode} from 'lib-server';
import type {OverrideValue} from 'lib-product';
import {settings} from '../identifiers.generated.ts';
import type {ConnectionRequestSettings} from './connection-request.ts';
import type {RawServerSettings} from './host-settings.ts';
import type {TermsSettings} from './terms-steps.ts';

/** A setting's value, as the editor reports it. */
export function valueOf(
  host: SettingHost,
  entry: keyof typeof settings,
): unknown {
  return readSetting(host, settings[entry]);
}

/** The settings the client search lists in its own form, which the settings listing leaves to it. */
const LISTED_BY_THE_SEARCH: ReadonlyArray<keyof typeof settings> = [
  'path',
  'permitPtyAllocation',
];

/**
 * The settings of the log's listing: every setting of the table but those the client search lists, each with its id
 * and its effective value; `remote.SSH.useExecServer` is false while the manual bootstrap is on.
 */
export function listedSettings(
  host: SettingHost,
): Array<readonly [string, unknown]> {
  const bootstrapping = localDownloadModeOf(host) === 'manualBootstrap';
  return (Object.keys(settings) as Array<keyof typeof settings>)
    .filter(entry => !LISTED_BY_THE_SEARCH.includes(entry))
    .map(
      entry =>
        [
          settings[entry].id,
          bootstrapping && entry === 'useExecServer'
            ? false
            : valueOf(host, entry),
        ] as const,
    );
}

/** A switch's value: true only for the boolean true. */
export function switchOf(
  host: SettingHost,
  entry: keyof typeof settings,
): boolean {
  return valueOf(host, entry) === true;
}

/** A setting read by JavaScript truthiness: any value but `false`, `0`, `''`, `null`, `undefined` and `NaN` is on. */
function truthyOf(host: SettingHost, entry: keyof typeof settings): boolean {
  return Boolean(valueOf(host, entry));
}

/** A setting's text, or the empty text for any other value. */
export function textOf(
  host: SettingHost,
  entry: keyof typeof settings,
): string {
  const value = valueOf(host, entry);
  return typeof value === 'string' ? value : '';
}

/** The undeclared value of `remote.SSH.localServerDownload` that turns the manual bootstrap on. */
const MANUAL_BOOTSTRAP_VALUE = 'manual-bootstrap';

/**
 * Where a connect may download the server archive: `off` when `remote.SSH.allowLocalServerDownload` is
 * false, else `remote.SSH.localServerDownload` when it is `always` or `off`, `manualBootstrap` for its undeclared value
 * `manual-bootstrap`, else `auto`.
 */
export function localDownloadModeOf(host: SettingHost): LocalDownloadMode {
  if (valueOf(host, 'allowLocalServerDownload') === false) {
    return 'off';
  }
  const mode = valueOf(host, 'localServerDownload');
  if (mode === MANUAL_BOOTSTRAP_VALUE) {
    return 'manualBootstrap';
  }
  return mode === 'always' || mode === 'off' ? mode : 'auto';
}

/** `remote.SSH.useExecServer` as a connect uses it: false while the manual bootstrap is on, whatever is configured. */
export function effectiveUseExecServer(host: SettingHost): boolean {
  return (
    switchOf(host, 'useExecServer') &&
    localDownloadModeOf(host) !== 'manualBootstrap'
  );
}

/** `remote.SSH.enableAgentForwarding`: on unless it is the boolean false, as its default of true reads. */
export function agentForwardingOf(host: SettingHost): boolean {
  return valueOf(host, 'enableAgentForwarding') !== false;
}

/** The ports of `remote.SSH.defaultForwardedPorts`: the requests, and the entries that were skipped and why. */
export function defaultForwardsOf(host: SettingHost): DefaultForwards {
  return parseDefaultForwards(valueOf(host, 'defaultForwardedPorts'));
}

/** `remote.SSH.enableX11Forwarding`: on unless it is the boolean false, as its default of true reads. */
export function x11ForwardingOf(host: SettingHost): boolean {
  return valueOf(host, 'enableX11Forwarding') !== false;
}

/** The per-host server settings, as written. */
export function serverSettingsOf(host: SettingHost): RawServerSettings {
  return {
    serverInstallPath: valueOf(host, 'serverInstallPath'),
    bindHost: valueOf(host, 'bindHost'),
    serverPickPortsFromRange: valueOf(host, 'serverPickPortsFromRange'),
    httpProxy: valueOf(host, 'httpProxy'),
    httpsProxy: valueOf(host, 'httpsProxy'),
    reconnectionGraceTime: valueOf(host, 'reconnectionGraceTime'),
    defaultExtensions: valueOf(host, 'defaultExtensions'),
    useFlock: valueOf(host, 'useFlock'),
    lockfilesInTmp: valueOf(host, 'lockfilesInTmp'),
    useCurlAndWgetConfigurationFiles: valueOf(
      host,
      'useCurlAndWgetConfigurationFiles',
    ),
  };
}

/** The settings of the connection's request. */
export function connectionSettingsOf(
  host: SettingHost,
): ConnectionRequestSettings {
  return {
    configFile: textOf(host, 'configFile'),
    connectTimeout: valueOf(host, 'connectTimeout'),
    permitPtyAllocation: valueOf(host, 'permitPtyAllocation'),
    externalAskpass: switchOf(host, 'externalSSHAskpass'),
  };
}

/** The settings the terms read, with the shared connection as the connect uses it: off in socket mode. */
export function termsSettingsOf(
  host: SettingHost,
  platform: ClientPlatform,
): TermsSettings {
  return {
    useLocalServer: effectiveUseLocalServer(tunnelSettingsOf(host, platform)),
    useLocalServerSetting: switchOf(host, 'useLocalServer'),
    remotePlatform: valueOf(host, 'remotePlatform'),
    windowsRemotes: valueOf(host, 'windowsRemotes'),
    enableRemoteCommand: truthyOf(host, 'enableRemoteCommand'),
  };
}

/**
 * The settings that choose the window tunnel's path and whether the shared connection is used. On a Windows client the
 * shared connection is never used, whatever `remote.SSH.useLocalServer` says: its `ssh` would ask its questions through an
 * askpass program that Windows cannot start safely, and each window's own `ssh` asks them through the login terminal.
 */
export function tunnelSettingsOf(
  host: SettingHost,
  platform: ClientPlatform,
): TunnelSettings {
  return {
    listenOnSocket: switchOf(host, 'remoteServerListenOnSocket'),
    useLocalServer: platform !== 'windows' && switchOf(host, 'useLocalServer'),
    enableDynamicForwarding: switchOf(host, 'enableDynamicForwarding'),
  };
}

/**
 * The user's server download template and its layer. The setting applies to the whole application, so the value the
 * editor holds for the user is the default profile's; an empty or non-text value is no override.
 */
export function overrideOf(host: SettingHost): OverrideValue | undefined {
  const {globalValue} = host.inspectSetting(
    settings.serverDownloadUrlTemplate.id,
  );
  return typeof globalValue === 'string' && globalValue !== ''
    ? {value: globalValue, layer: 'defaultProfileUser'}
    : undefined;
}

/** The user's own value of `remote.SSH.serverDownloadRedirectHosts`: the one the editor holds for the user, whatever it is. */
export function redirectHostsOf(host: SettingHost): unknown {
  return host.inspectSetting(settings.serverDownloadRedirectHosts.id)
    .globalValue;
}

/** Whether a connect runs in terminal mode: each window its own `ssh`, when the shared connection is not in effect. */
export function terminalModeOf(
  host: SettingHost,
  platform: ClientPlatform,
): boolean {
  return !effectiveUseLocalServer(tunnelSettingsOf(host, platform));
}
