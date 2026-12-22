/**
 * @fileoverview RedirectRule: which hosts a server download may follow a redirect to, as the resolution step that
 * chose the source decides it.
 */

import {allowedRedirectHosts} from './product-table.ts';
import type {ProductProfile} from './profile.ts';
import type {ResolutionStep} from './resolution-step.ts';

/** Which hosts a download may follow a redirect to: any host, or only the ones listed (lower case). */
export type RedirectRule =
  | {readonly kind: 'any'}
  | {
      readonly kind: 'hosts';
      readonly hosts: readonly string[];
      /** The setting where the user adds hosts, which a refusal names; none when the caller has no such setting. */
      readonly settingKey?: string;
    };

/** Whether `rule` lets a download reach `host` (compared in lower case, exact; no wildcard, no port). */
export function redirectAllows(rule: RedirectRule, host: string): boolean {
  return rule.kind === 'any' || rule.hosts.includes(host.toLowerCase());
}

/** A host name as the user's list holds one: lower-case labels of letters, digits and inner hyphens, joined by dots. */
const HOST_NAME =
  /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/;

/** The user's list of extra redirect hosts: the entries that are host names (lower case, no repeats), and the ones that are not. */
export interface UserRedirectHosts {
  readonly hosts: readonly string[];
  readonly ignored: readonly string[];
}

/** The user's own list of redirect hosts, read by `userRedirectHosts`, and the key of the setting it came from. */
export interface RedirectSetting {
  readonly hosts: readonly string[];
  readonly settingKey: string;
}

/**
 * Reads the user's setting value `value`: anything but an array is an empty list, an entry that is not a string or is
 * not a host name once lower-cased and trimmed is ignored, and the hosts have no repeats.
 */
export function userRedirectHosts(value: unknown): UserRedirectHosts {
  const entries: unknown[] = Array.isArray(value) ? value : [];
  const hosts = new Set<string>();
  const ignored: string[] = [];
  for (const entry of entries) {
    const name = typeof entry === 'string' ? entry.trim().toLowerCase() : '';
    if (HOST_NAME.test(name)) {
      hosts.add(name);
    } else {
      ignored.push(String(entry));
    }
  }
  return {hosts: [...hosts], ignored};
}

/**
 * The redirect rule of a download whose source `step` chose, at `host`: whoever chose the source decides which hosts
 * its download may reach. An override allows any host; the other steps allow the source host and the table's hosts
 * for it, a product template also the hosts product.json lists, and every one of them the hosts the user lists in
 * `setting`. The list is lower case and has no repeats, and the rule keeps the setting's key for a refusal to name.
 */
export function redirectRuleFor(
  profile: Pick<ProductProfile, 'serverDownloadRedirectHosts'>,
  step: ResolutionStep,
  host: string,
  setting?: RedirectSetting,
): RedirectRule {
  if (step === 'override') {
    return {kind: 'any'};
  }
  const listed =
    step === 'productTemplate' ? profile.serverDownloadRedirectHosts : [];
  const hosts = [
    host,
    ...allowedRedirectHosts(host),
    ...listed,
    ...(setting?.hosts ?? []),
  ].map(name => name.toLowerCase());
  return {
    kind: 'hosts',
    hosts: [...new Set(hosts)],
    ...(setting === undefined ? {} : {settingKey: setting.settingKey}),
  };
}

/**
 * The redirect rule of the CLI archive's download from `address`: the CLI's only source is the product's template
 * (ADR-0006 decision 7), so it is the product-template rule for the address's host, with the user's hosts in `setting`.
 */
export function cliRedirectRule(
  profile: Pick<ProductProfile, 'serverDownloadRedirectHosts'>,
  address: string,
  setting?: RedirectSetting,
): RedirectRule {
  return redirectRuleFor(
    profile,
    'productTemplate',
    new URL(address).hostname,
    setting,
  );
}
