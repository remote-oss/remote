/**
 * @fileoverview Every failure the container connector ends a connect with: its kind, its reason and the flags that
 * tell the resolver host what to show.
 */

import type {FailureReason, Failed} from 'lib-authority';
import type {DaemonRefusal} from '../cli/cli-lines.ts';
import type {FeatureFailure} from '../cli/failing-feature.ts';

/** The container a failed connect found, for the failure's recovery: its full id, and whether it was paused. */
export interface FailedContainer {
  containerId: string;
  paused: boolean;
}

/** A failure of `kind`; none has a hint or a diagnostic of its own. */
function failure(
  kind: string,
  flags: {retryable?: boolean; silent?: boolean},
  reason?: FailureReason,
): Failed {
  return {
    kind,
    ...(reason === undefined ? {} : {reason}),
    retryable: flags.retryable ?? false,
    silent: flags.silent ?? false,
    userAlreadyNotified: false,
    hints: [],
    diagnostics: [],
  };
}

/** The generic reason: the dialog shows the string S034. */
const GENERIC: FailureReason = {id: 'S034'};

/** The authority is not a payload the connector reads. */
export function malformedAuthority(): Failed {
  return failure('malformedAuthority', {});
}

/** The target has an outer hop: the engine would be a remote one. */
export function remoteEngine(): Failed {
  return failure('remoteEngine', {}, GENERIC);
}

/** The second check of the engine failed; `stringId` is the text it gives. */
export function engineCheckFailed(stringId: 'S339' | 'S104' | 'S144'): Failed {
  return failure('engineCheckFailed', {}, {id: stringId});
}

/** The container found cannot be used; a paused one has a kind of its own, with the same reason. */
export function containerUnusable(status: string): Failed {
  return failure(
    status === 'paused' ? 'containerPaused' : 'containerUnusable',
    {},
    GENERIC,
  );
}

/** The string of each refusal the Docker daemon words: a mount it rejects, a port that is already taken. */
const REFUSAL_REASONS: Record<DaemonRefusal, FailureReason> = {
  invalidMount: {id: 'S018'},
  portAllocated: {id: 'S019'},
};

/** The container could not be found, started or created; `refusal` is why the daemon refused, when it said. */
export function containerSetupFailed(refusal?: DaemonRefusal): Failed {
  return failure(
    'containerSetupFailed',
    {},
    refusal === undefined ? GENERIC : REFUSAL_REASONS[refusal],
  );
}

/** A Dockerfile build failed on the archived Debian 8 update repository: the dialog says so (S343). */
export function obsoleteDebian(): Failed {
  return failure('buildFailed', {}, {id: 'S343'});
}

/** The clone into the volume failed; the dialog quotes what git wrote. */
export function cloneFailed(gitText: string): Failed {
  return failure('cloneFailed', {}, {id: 'S193', values: [gitText]});
}

/** The bootstrap container lacks a tool the clone needs: the Docker CLI (S344) or Git (S345). */
export function bootstrapToolMissing(stringId: 'S344' | 'S345'): Failed {
  return failure('cloneFailed', {}, {id: stringId});
}

/** The commit the source names could not be checked out after the clone of `repository`. */
export function checkoutFailed(repository: string): Failed {
  return failure(
    'cloneFailed',
    {},
    {
      id: 'S193',
      values: [
        {id: 'errorPrefixed', values: [{id: 'S176', values: [repository]}]},
      ],
    },
  );
}

/** A mount of the configuration targets `/vscode` or below while the cache volume is on; `property` names where it is written. */
export function vscodeMountReserved(property: string, target: string): Failed {
  return failure(
    'containerSetupFailed',
    {},
    {
      id: 'vscodeMountReserved',
      values: [property, target],
    },
  );
}

/** The string of the detail of each way a Feature's key fails to resolve. */
const FEATURE_REASONS: Record<FeatureFailure, FailureReason> = {
  empty: {id: 'S163'},
  legacy: {id: 'S220'},
  notFound: {id: 'S357'},
};

/** The container could not be set up because a Feature's key could not be resolved; the dialog says how. */
export function featureResolutionFailed(failureOfKey: FeatureFailure): Failed {
  return failure('containerSetupFailed', {}, FEATURE_REASONS[failureOfKey]);
}

/**
 * A Feature the control manifest disallows stopped the build. The dialog says S059, or S060 when the check stopped a
 * running container, and its Learn More button opens `learnMoreUrl`, which a hint carries.
 */
export function disallowedFeature(
  featureId: string,
  stoppedContainer: boolean,
  learnMoreUrl: string | undefined,
): Failed {
  return {
    ...failure(
      'disallowedFeature',
      {},
      {
        id: stoppedContainer ? 'S060' : 'S059',
        values: [featureId],
      },
    ),
    hints:
      learnMoreUrl === undefined
        ? []
        : [
            {
              status: 'disallowedFeature',
              message: featureId,
              mitigations: [],
              resources: [learnMoreUrl],
            },
          ],
  };
}

/** A CLI command other than `up` failed inside the connect; `description` is the CLI's own account of the failure. */
export function commandFailed(description: string): Failed {
  return failure(
    'containerSetupFailed',
    {},
    {id: 'S420', values: [description]},
  );
}

/** The configuration's image or Dockerfile entry has the wrong type; `configFile` is the configuration's path. */
export function configurationInvalid(configFile: string): Failed {
  return failure(
    'configurationInvalid',
    {},
    {id: 'S081', values: [configFile]},
  );
}

/** No place is known to download the server from for this editor. */
export function noServerSource(applicationName: string): Failed {
  return failure(
    'noServerSource',
    {},
    {
      id: 'noServerSource',
      values: ['remote-oss.remote-containers', applicationName],
    },
  );
}

/** The container's machine is not one the server runs on; `stringId` tells the kind. */
export function unsupportedPlatform(
  stringId: 'S031' | 'S359',
  machineName: string,
): Failed {
  return failure(
    'unsupportedPlatform',
    {},
    {id: stringId, values: [machineName]},
  );
}

/** The container lacks something the server needs; `text` is the check's own output. */
export function requirementsNotMet(text: string): Failed {
  return failure('requirementsNotMet', {}, {text});
}

/** The server could not be installed or started. */
export function serverFailed(): Failed {
  return failure('serverFailed', {}, GENERIC);
}

/** The dev container CLI could not be placed on the host, or its folder could not be prepared there. */
export function cliNotPlaced(): Failed {
  return failure('cliNotPlaced', {}, GENERIC);
}

/** The host listener or the relay into the container could not be set up. */
export function relayFailed(): Failed {
  return failure('relayFailed', {}, GENERIC);
}

/** The folder is not trusted: the window opens it as a local folder, and the editor is told nothing. */
export function trustDeclined(): Failed {
  return failure('trustDeclined', {silent: true});
}

/** The connect was cancelled; the editor is told nothing. */
export function cancelled(): Failed {
  return failure('cancelled', {silent: true});
}

/** The profile refused the clone's trust confirmation; the window goes back to a local one, and nothing is shown. */
export function cloneConsentRefused(): Failed {
  return {
    ...failure('cloneConsentRefused', {silent: true}),
    userAlreadyNotified: true,
    leaving: true,
  };
}

/** The user left a clone with no configuration without choosing one; the window goes back to a local one, and nothing is shown. */
export function volumeLeft(): Failed {
  return {
    ...failure('volumeLeft', {silent: true}),
    userAlreadyNotified: true,
    leaving: true,
  };
}

/** The container is stopped, missing or restarted; the editor is told nothing. */
export function containerGone(): Failed {
  return failure('containerGone', {silent: true});
}

/** The connection is lost but may come back; the editor retries by itself. */
export function transportLost(): Failed {
  return failure('transportLost', {retryable: true});
}

/** The attached container is neither found by its name nor by the id recorded for it; `name` keeps its slash. */
export function attachedNotFound(name: string): Failed {
  return failure('attachedNotFound', {}, {id: 'S053', values: [name]});
}

/** The attached container is not running; `suffix` is the label's " @ <engine>" part, empty for the default engine. */
export function attachedNotRunning(
  image: string,
  name: string,
  suffix: string,
): Failed {
  return failure(
    'attachedNotRunning',
    {},
    {id: 'S054', values: [image, name, suffix]},
  );
}

/** The set-up, the Alpine step or anything after them in an attach failed. */
export function attachFailed(): Failed {
  return failure('attachFailed', {}, {id: 'S033'});
}

/** The profile did not accept the attach warning; the window goes back to a local one, and nothing is shown. */
export function attachWarningRefused(): Failed {
  return {
    ...failure('attachWarningRefused', {silent: true}),
    userAlreadyNotified: true,
  };
}
