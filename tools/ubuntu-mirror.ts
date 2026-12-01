/**
 * @fileoverview The Ubuntu mirror the acceptance hosts' Ubuntu images build from (#3406): the runner's own, when its
 * apt sources name an official Ubuntu mirror, so that an outage of archive.ubuntu.com and security.ubuntu.com fails no
 * image build where the runner's mirror answers (on GitHub's hosted runners, azure.archive.ubuntu.com); else none, and
 * the images keep their own sources. Only an official mirror is taken (archive, security or ports.ubuntu.com, or
 * <name>.archive.ubuntu.com), never a machine's custom one. Any official mirror is as safe as the default, because apt
 * checks each Release file's signature against the image's Ubuntu archive keys whichever mirror serves it.
 */

import {existsSync, readFileSync} from 'node:fs';

/** The apt source files of a runner, in the order they're read: deb822 first, as Ubuntu 24.04 writes it. */
const RUNNER_SOURCE_FILES = [
  '/etc/apt/sources.list.d/ubuntu.sources',
  '/etc/apt/sources.list',
];

/** The hosts of Canonical's own mirrors; a country or cloud mirror is `<name>.archive.ubuntu.com`. */
const OFFICIAL_HOSTS = new Set([
  'archive.ubuntu.com',
  'security.ubuntu.com',
  'ports.ubuntu.com',
]);

/** A country or cloud mirror of Ubuntu's archive, such as `azure.archive.ubuntu.com` or `us.archive.ubuntu.com`. */
const ARCHIVE_MIRROR_HOST = /^[a-z0-9-]+\.archive\.ubuntu\.com$/u;

/**
 * `address` as `<scheme>://<host>/<path>` when it names an official Ubuntu mirror's archive (`/ubuntu`, or
 * `/ubuntu-ports` on ports.ubuntu.com) over http or https with no user, port, query or fragment, else undefined.
 */
export function officialUbuntuMirror(address: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(address);
  } catch {
    return undefined;
  }
  const archive = parsed.pathname.replace(/\/+$/u, '');
  const official =
    (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
    parsed.username === '' &&
    parsed.password === '' &&
    parsed.port === '' &&
    parsed.search === '' &&
    parsed.hash === '' &&
    (OFFICIAL_HOSTS.has(parsed.hostname) ||
      ARCHIVE_MIRROR_HOST.test(parsed.hostname)) &&
    (archive === '/ubuntu' ||
      (archive === '/ubuntu-ports' && parsed.hostname === 'ports.ubuntu.com'));
  return official
    ? `${parsed.protocol}//${parsed.hostname}${archive}`
    : undefined;
}

/** The URIs an apt source file names: a deb822 file's `URIs:` fields and a one-line list's `deb` lines. */
export function sourceUris(text: string): string[] {
  return text.split('\n').flatMap(line => {
    const deb822 = /^URIs:\s*(.*)$/u.exec(line.trim());
    if (deb822 !== null) {
      return (deb822[1] ?? '').split(/\s+/u).filter(entry => entry !== '');
    }
    const oneLine = /^deb\s+(?:\[[^\]]*\]\s+)?(\S+)/u.exec(line.trim());
    return oneLine === null ? [] : [oneLine[1] ?? ''];
  });
}

/** A file's text, or undefined when it isn't there. */
function textIfThere(file: string): string | undefined {
  return existsSync(file) ? readFileSync(file, 'utf8') : undefined;
}

/**
 * The runner's Ubuntu mirror for the images: the first official archive mirror its apt sources name, leaving out
 * security.ubuntu.com (which serves only the -security suites a runner points at it), or undefined.
 */
export function runnerUbuntuMirror(
  read: (file: string) => string | undefined = textIfThere,
): string | undefined {
  for (const file of RUNNER_SOURCE_FILES) {
    const text = read(file);
    if (text === undefined) {
      continue;
    }
    for (const address of sourceUris(text)) {
      const mirror = officialUbuntuMirror(address);
      if (mirror !== undefined && !mirror.includes('//security.')) {
        return mirror;
      }
    }
  }
  return undefined;
}
