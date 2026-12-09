/**
 * @fileoverview resolveServerArchive: where the server archive for a host comes from. The first source that gives
 * a URL wins: the extension's override setting, the product's own template, the built-in table; else there is none.
 */

import {
  type Expansion,
  expand,
  fill,
  type PlaceholderName,
  type PlaceholderValues,
} from './expand.ts';
import type {OverridePolicy, SettingsLayer} from './policies.ts';
import type {ResolutionStep} from './resolution-step.ts';
import {BUILT_IN_SOURCES} from './product-table.ts';
import type {ProductProfile} from './profile.ts';
import {
  type RedirectRule,
  type RedirectSetting,
  redirectRuleFor,
} from './redirect-rule.ts';

/** The host's platform, as the server archives name it. */
export interface HostPlatform {
  readonly operatingSystem: string;
  readonly architecture: string;
}

/** The override value the caller's adapter read, with the layer it came from. */
export interface OverrideValue {
  readonly value: string;
  readonly layer: SettingsLayer;
}

/** Why a template gave no URL. */
export type TemplateProblem = Exclude<Expansion, {kind: 'url'}>;

/** A source that was tried and skipped, for the caller's log. */
export interface SkippedSource {
  readonly step: Exclude<ResolutionStep, 'override'>;
  readonly problem: TemplateProblem;
}

/** The outcome of resolving the archive. */
export type ArchiveResolution =
  | {
      readonly kind: 'resolved';
      readonly address: string;
      /**
       * The same source for the CLI, which fills in the host's `${os}` and `${arch}` itself: the winning template
       * expanded with every other value.
       */
      readonly cliServerTemplate: string;
      readonly step: ResolutionStep;
      /** The hosts the download may be redirected to, by the step that chose the source. */
      readonly redirect: RedirectRule;
      /** The facts the licence gate needs. */
      readonly urlHost: string;
      readonly serverLicenseEmpty: boolean;
      readonly skipped: readonly SkippedSource[];
    }
  | {
      readonly kind: 'noSource';
      readonly applicationName: string;
      readonly settingKey: string;
      readonly skipped: readonly SkippedSource[];
    }
  | {
      readonly kind: 'invalidOverride';
      readonly settingKey: string;
      readonly problem: TemplateProblem;
    };

/** The update service's platform token for the host's operating system and architecture: `linux-alpine` for Alpine on x64, else the two joined by a dash. */
export function updateServicePlatform(
  operatingSystem: string,
  architecture: string,
): string {
  return operatingSystem === 'alpine' && architecture === 'x64'
    ? 'linux-alpine'
    : `${operatingSystem}-${architecture}`;
}

/** A place the archive may come from: the text of its template, and the placeholder names the text may use. */
interface Source {
  readonly textFor: (values: PlaceholderValues) => string;
  readonly allowedNames: readonly PlaceholderName[];
}

function resolvedAt(
  profile: ProductProfile,
  source: Source,
  address: string,
  values: PlaceholderValues,
  step: ResolutionStep,
  skipped: readonly SkippedSource[],
  setting: RedirectSetting | undefined,
): ArchiveResolution {
  const urlHost = new URL(address).hostname;
  const cliValues = {
    ...values,
    operatingSystem: '${os}',
    architecture: '${arch}',
  };
  return {
    kind: 'resolved',
    address,
    cliServerTemplate: fill(
      source.textFor(cliValues),
      cliValues,
      source.allowedNames,
    ).text,
    step,
    redirect: redirectRuleFor(profile, step, urlHost, setting),
    urlHost,
    serverLicenseEmpty: profile.serverLicense.length === 0,
    skipped,
  };
}

function baseUrlText(base: string, values: PlaceholderValues): string {
  const platform = updateServicePlatform(
    values.operatingSystem,
    values.architecture,
  );
  const archivePath = `/commit:${values.commit}/server-${platform}/${values.quality}`;
  return `${base.replace(/\/+$/, '')}${archivePath}`;
}

function overrideSource(
  override: OverrideValue,
  policy: OverridePolicy,
): Source {
  return policy.acceptsBaseUrl && !override.value.includes('${')
    ? {
        textFor: values => baseUrlText(override.value, values),
        allowedNames: [],
      }
    : {textFor: () => override.value, allowedNames: policy.placeholders};
}

function expandSource(
  source: Source,
  values: PlaceholderValues,
  refusesEmptyValues: boolean,
): Expansion {
  return expand(source.textFor(values), values, source.allowedNames, {
    noValue: refusesEmptyValues,
  });
}

/**
 * Resolves the archive for `host`. An override counts when it comes from a layer the policy allows, whatever its
 * value; an unusable one is `invalidOverride`. An unusable product template or table entry is skipped and reported.
 * `redirectSetting` holds the extra redirect hosts the user lists.
 */
export function resolveServerArchive(
  profile: ProductProfile,
  host: HostPlatform,
  policy: OverridePolicy,
  override?: OverrideValue,
  redirectSetting?: RedirectSetting,
): ArchiveResolution {
  const values: PlaceholderValues = {
    operatingSystem: host.operatingSystem,
    architecture: host.architecture,
    commit: profile.commit,
    quality: profile.quality,
    version: profile.version,
    release: profile.release,
    applicationName: profile.applicationName,
  };
  if (override !== undefined && policy.layers.includes(override.layer)) {
    const source = overrideSource(override, policy);
    const expansion = expandSource(source, values, policy.refusesEmptyValues);
    return expansion.kind === 'url'
      ? resolvedAt(
          profile,
          source,
          expansion.address,
          values,
          'override',
          [],
          redirectSetting,
        )
      : {
          kind: 'invalidOverride',
          settingKey: policy.settingKey,
          problem: expansion,
        };
  }
  const candidates: Array<[Exclude<ResolutionStep, 'override'>, string]> = [];
  if (profile.serverDownloadUrlTemplate !== '') {
    candidates.push(['productTemplate', profile.serverDownloadUrlTemplate]);
  }
  const builtIn = BUILT_IN_SOURCES.find(
    source => source.applicationName === profile.applicationName,
  );
  if (builtIn !== undefined) {
    candidates.push(['builtInTable', builtIn.template]);
  }
  const skipped: SkippedSource[] = [];
  for (const [step, template] of candidates) {
    const source: Source = {
      textFor: () => template,
      allowedNames: policy.placeholders,
    };
    const expansion = expandSource(source, values, policy.refusesEmptyValues);
    if (expansion.kind === 'url') {
      return resolvedAt(
        profile,
        source,
        expansion.address,
        values,
        step,
        skipped,
        redirectSetting,
      );
    }
    skipped.push({step, problem: expansion});
  }
  return {
    kind: 'noSource',
    applicationName: profile.applicationName,
    settingKey: policy.settingKey,
    skipped,
  };
}
