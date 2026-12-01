/**
 * @fileoverview The host's listening TCP addresses, read with the platform's own listing: `ss` on linux,
 * `netstat` on win32 and darwin. The containers rows ask the host for its ports through it, so a listing exists
 * for every platform a containers job runs on.
 */

import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const execFileAsync = promisify(execFile);

/** Runs a program with arguments and gives what it printed. */
export type ListingRunner = (
  file: string,
  argv: readonly string[],
) => Promise<string>;

/** The default `ListingRunner`: `execFile`, its stdout. */
async function defaultRunner(
  file: string,
  argv: readonly string[],
): Promise<string> {
  const {stdout} = await execFileAsync(file, [...argv]);
  return stdout;
}

/** The `index`th whitespace-separated field of a listing line, absent fields empty. */
function fieldOf(line: string, index: number): string {
  return line.trim().split(/\s+/)[index] ?? '';
}

/** `addresses` in order, each once. */
function dedupe(addresses: string[]): string[] {
  const kept: string[] = [];
  const seen = new Set<string>();
  for (const address of addresses) {
    if (!seen.has(address)) {
      seen.add(address);
      kept.push(address);
    }
  }
  return kept;
}

/** The local addresses of the LISTENING rows of a win32 `netstat` listing. */
function listeningOf(output: string): string[] {
  return output
    .split('\n')
    .map(line => line.trim())
    .filter(line => line !== '')
    .filter(
      line => fieldOf(line, 0) === 'TCP' && fieldOf(line, 3) === 'LISTENING',
    )
    .map(line => fieldOf(line, 1));
}

/** The darwin local field `local`, its last `.<port>` made `:<port>`, bracketed for a tcp6 address that is not `*`. */
function darwinAddressOf(proto: string, local: string): string {
  const cutAt = local.lastIndexOf('.');
  const address = local.slice(0, cutAt);
  const port = local.slice(cutAt + 1);
  return proto === 'tcp6' && address !== '*'
    ? `[${address}]:${port}`
    : `${address}:${port}`;
}

/**
 * The local addresses the host's TCP sockets listen on, each as `<address>:<port>`: an IPv4 address as written
 * (`127.0.0.1:8000`, `0.0.0.0:22`), an IPv6 one in brackets (`[::1]:8000`, `[::]:22`) and a wildcard as `*:<port>`.
 */
export async function hostListeningAddresses(
  platform: string = process.platform,
  runner: ListingRunner = defaultRunner,
): Promise<string[]> {
  if (platform === 'linux') {
    const listing = await runner('ss', ['-ltn']);
    return dedupe(
      listing
        .split('\n')
        .slice(1)
        .map(line => fieldOf(line, 3))
        .filter(address => address !== ''),
    );
  }
  if (platform === 'win32') {
    const [tcpListing, tcp6Listing] = await Promise.all([
      runner('netstat', ['-ano', '-p', 'TCP']),
      runner('netstat', ['-ano', '-p', 'TCPv6']),
    ]);
    return dedupe([...listeningOf(tcpListing), ...listeningOf(tcp6Listing)]);
  }
  if (platform === 'darwin') {
    const listing = await runner('netstat', ['-anv', '-p', 'tcp']);
    return dedupe(
      listing
        .split('\n')
        .map(line => line.trim())
        .filter(line => line !== '')
        .filter(
          line =>
            fieldOf(line, 0).startsWith('tcp') && fieldOf(line, 5) === 'LISTEN',
        )
        .map(line => darwinAddressOf(fieldOf(line, 0), fieldOf(line, 3))),
    );
  }
  throw new Error(`no listing of listening ports on ${platform}`);
}
