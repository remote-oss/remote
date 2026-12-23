/**
 * @fileoverview The payload of a dev-container authority whose workspace is a Docker volume: the clone request
 * carried through the window's reload, as the lowercase hex of a JSON text, and its reading back. The member names are
 * those the volume flows have always written, so an Open Recent entry of an earlier session still reads.
 */

import {decodeAuthority, encodeAuthority} from 'lib-authority';
import {engineOf, pinnedSettingsOf} from '../authority/payload.ts';
import type {PinnedEngine} from '../engine/effective-engine.ts';
import {recordOf} from '../json-record.ts';
import {
  checkoutOfPayload,
  type PullRequestCheckout,
} from './pull-request-head.ts';

/** The marker that stands for a unique volume, named from its source when the clone runs. */
export const UNIQUE_VOLUME = '__UNIQUE__';

/** What a volume workspace's window was opened for. */
export interface DevContainerVolume extends PinnedEngine {
  kind: 'volume';
  /**
   * The source as typed or resolved; empty for a volume opened only to be explored, and for a volume that holds an applied
   * template (no `cloneInfo`, `inspectVolume` false), whose `folder` is opened as it is, never cloned.
   */
  repositoryPath: string;
  /** The volume's name, or `UNIQUE_VOLUME`. */
  volumeName: string;
  /** The folder under `/workspaces` the window opens. */
  folder: string;
  /** What to clone; absent for a volume opened only to be explored. */
  cloneInfo?: {
    urlToClone: string;
    ref?: string;
    pullRequestId?: string;
    pullRequest?: PullRequestCheckout;
  };
  /**
   * The file of the host, under a root of the user's `repositoryConfigurationPaths`, that the clone builds from when the
   * repository holds no configuration of its own. Found when the command runs, so a reload builds from the same file.
   */
  externalConfiguration?: string;
  /** Whether the window explores the volume instead of opening a dev container in it. */
  inspectVolume: boolean;
  /** Whether the window is the recovery container of the volume, which edits the configuration and never clones or builds. */
  recovery?: true;
}

/** Whether `target` is a volume whose folder already holds an applied template: it has no source, and nothing is cloned. */
export function holdsTemplate(target: DevContainerVolume): boolean {
  return (
    !target.inspectVolume &&
    target.repositoryPath === '' &&
    target.cloneInfo === undefined
  );
}

/** The payload of a volume target: its JSON text, members in a fixed order, as lowercase hex. */
export function volumePayloadOf(target: DevContainerVolume): string {
  const text = JSON.stringify({
    repositoryPath: target.repositoryPath,
    volumeName: target.volumeName,
    folder: target.folder,
    ...(target.cloneInfo === undefined ? {} : {cloneInfo: target.cloneInfo}),
    ...(target.externalConfiguration === undefined
      ? {}
      : {externalConfiguration: target.externalConfiguration}),
    inspectVolume: target.inspectVolume,
    ...(target.recovery === true ? {recovery: true} : {}),
    ...pinnedSettingsOf(target),
  });
  return Buffer.from(text, 'utf8').toString('hex');
}

/** The clone request of a payload, or `false` when a member has the wrong type. */
function cloneInfoOf(value: unknown): DevContainerVolume['cloneInfo'] | false {
  if (value === undefined) {
    return undefined;
  }
  const record = recordOf(value);
  if (
    typeof record?.urlToClone !== 'string' ||
    record.urlToClone === '' ||
    !(record.ref === undefined || typeof record.ref === 'string') ||
    !(
      record.pullRequestId === undefined ||
      (typeof record.pullRequestId === 'string' && record.pullRequestId !== '')
    )
  ) {
    return false;
  }
  const pullRequest =
    record.pullRequest === undefined
      ? undefined
      : checkoutOfPayload(record.pullRequest);
  if (
    record.pullRequest !== undefined &&
    (pullRequest === undefined || typeof record.pullRequestId !== 'string')
  ) {
    return false;
  }
  return {
    urlToClone: record.urlToClone,
    ...(typeof record.ref === 'string' ? {ref: record.ref} : {}),
    ...(typeof record.pullRequestId === 'string'
      ? {pullRequestId: record.pullRequestId}
      : {}),
    ...(pullRequest === undefined ? {} : {pullRequest}),
  };
}

/** The volume target a payload names, or none when it names something else or has the wrong shape. */
export function volumeTargetOf(
  payload: string,
): DevContainerVolume | undefined {
  if (!/^(?:[0-9a-f]{2})+$/.test(payload)) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, 'hex').toString('utf8'));
  } catch {
    return undefined;
  }
  const record = recordOf(parsed);
  const cloneInfo = cloneInfoOf(record?.cloneInfo);
  const engine = engineOf(record?.settings);
  if (
    typeof record?.volumeName !== 'string' ||
    record.volumeName === '' ||
    typeof record.repositoryPath !== 'string' ||
    typeof record.folder !== 'string' ||
    typeof record.inspectVolume !== 'boolean' ||
    cloneInfo === false ||
    engine === false ||
    !(record.recovery === undefined || record.recovery === true) ||
    !(
      record.externalConfiguration === undefined ||
      (typeof record.externalConfiguration === 'string' &&
        record.externalConfiguration !== '')
    )
  ) {
    return undefined;
  }
  return {
    kind: 'volume',
    repositoryPath: record.repositoryPath,
    volumeName: record.volumeName,
    folder: record.folder,
    ...(cloneInfo === undefined ? {} : {cloneInfo}),
    ...(typeof record.externalConfiguration === 'string'
      ? {externalConfiguration: record.externalConfiguration}
      : {}),
    inspectVolume: record.inspectVolume,
    ...(record.recovery === true ? {recovery: true as const} : {}),
    ...engine,
  };
}

/** The volume a window's authority names, and the authority of the outer hop (an SSH remote or a tunnel) the window came through, when it did. */
export function volumeWindowOf(
  authority: string | undefined,
): {volume: DevContainerVolume; outer: string | undefined} | undefined {
  if (authority === undefined) {
    return undefined;
  }
  const decoded = decodeAuthority(authority);
  if (
    'malformed' in decoded ||
    decoded.family !== 'dev-container' ||
    !('payload' in decoded.target)
  ) {
    return undefined;
  }
  const volume = volumeTargetOf(decoded.target.payload);
  return volume === undefined
    ? undefined
    : {
        volume,
        outer:
          decoded.target.outer === undefined
            ? undefined
            : encodeAuthority(decoded.target.outer),
      };
}

/** Whether the window of `authority` works on a volume (a clone or an explored one), which has no host folder to reopen. */
export function windowOnVolume(authority: string | undefined): boolean {
  return volumeWindowOf(authority) !== undefined;
}
