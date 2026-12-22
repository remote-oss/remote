/**
 * @fileoverview The client's download of a server archive: the download port of the library over an HTTP function the
 * caller gives, with the bounds and the allowed hosts of its request. The library makes no request of its own and
 * reads no proxy setting; the extension gives the editor's patched `fetch`, so the editor's proxy settings apply.
 */

import {createWriteStream} from 'node:fs';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {Readable, Writable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {type RedirectRule, redirectAllows} from 'lib-product';
import type {
  BodyCut,
  DownloadPort,
  DownloadRequest,
  DownloadResult,
  RelayOutcome,
  RelayRequest,
  RelaySink,
} from './ports.ts';

/** The one HTTP call the download makes: a GET that follows no redirect by itself. */
export type HttpGet = (
  address: string,
  init: {
    redirect: 'manual';
    signal: AbortSignal;
    headers?: {Authorization: string};
  },
) => Promise<Response>;

const MAXIMUM_REDIRECTS = 10;

/** What a refusal adds when the rule names the user's setting: where the host would be allowed. */
function refusalHint(rule: RedirectRule): string {
  return rule.kind === 'hosts' && rule.settingKey !== undefined
    ? ` (not in the product's hosts or ${rule.settingKey})`
    : '';
}

/** The hex SHA-256 a response announced in `X-SHA256`, in any letter case, when the header is exactly 64 hex digits. */
function announcedSha256Of(header: string | null): string | undefined {
  return header !== null && /^[0-9a-f]{64}$/i.test(header) ? header : undefined;
}

/**
 * The final response of a download and the address it came from, following redirects only to hosts the rule allows,
 * with the SHA-256 that any hop of the chain announced (the latest hop's, when several did).
 */
async function finalResponse(
  httpGet: HttpGet,
  request: RelayRequest,
): Promise<
  | {response: Response; address: string; announcedSha256: string | undefined}
  | {refused: string}
> {
  let address = request.address;
  let announcedSha256: string | undefined;
  const firstProtocol = new URL(address).protocol;
  for (let redirects = 0; redirects <= MAXIMUM_REDIRECTS; redirects++) {
    const {hostname, protocol} = new URL(address);
    if (!redirectAllows(request.redirect, hostname)) {
      return {
        refused: `redirected to ${hostname}${refusalHint(request.redirect)}`,
      };
    }
    if (protocol !== firstProtocol && protocol === 'http:') {
      return {refused: `redirected to ${hostname} over http`};
    }
    const authorization = request.authorizationFor(address);
    const response = await httpGet(address, {
      redirect: 'manual',
      signal: request.cancellation,
      ...(authorization === undefined
        ? {}
        : {headers: {Authorization: authorization}}),
    });
    announcedSha256 =
      announcedSha256Of(response.headers.get('x-sha256')) ?? announcedSha256;
    const next = response.headers.get('location');
    if (response.status < 300 || response.status >= 400 || next === null) {
      return {response, address, announcedSha256};
    }
    await response.body?.cancel();
    address = new URL(next, address).toString();
  }
  return {refused: 'too many redirects'};
}

/** The failure of a final response that asked for credentials: no retry can succeed, so the text says what to add. */
function unauthorizedFailure(
  status: number,
  address: string,
): Extract<DownloadResult, {kind: 'failed'}> {
  const {hostname} = new URL(address);
  return {
    kind: 'failed',
    detail: `Server returned ${String(status)}: the source at ${hostname} asks for credentials. Add a "machine ${hostname}" entry with a login and a password to your netrc file, or put the token in the address template of the server download setting (?token=...)`,
    cause: 'unauthorized',
    status,
  };
}

/** The length a response announced, when the header is a plain number; any other text announces nothing. */
function announcedLengthOf(header: string | null): number | undefined {
  return header !== null && /^\d+$/.test(header) ? Number(header) : undefined;
}

/** How a body's reading ended. */
type BodyEnding = 'done' | BodyCut;

/** The bounds and the progress of a body's reading. */
type BodyBounds = Pick<
  DownloadRequest,
  'stallMilliseconds' | 'maximumBytes' | 'onPercent'
>;

/** Writes the body to the destination, ending it as `stalled` or `tooLarge` when the bounds say so. */
async function writeBody(
  body: ReadableStream<Uint8Array>,
  request: DownloadRequest,
  announcedLength: number | undefined,
): Promise<BodyEnding> {
  await mkdir(path.dirname(request.destination), {recursive: true});
  return drainBody(
    body,
    request,
    announcedLength,
    createWriteStream(request.destination, {flags: 'wx', mode: 0o600}),
  );
}

/** Pipes the body into `sink`, ending it as `stalled` or `tooLarge` when the bounds say so. */
async function drainBody(
  body: ReadableStream<Uint8Array>,
  request: BodyBounds,
  announcedLength: number | undefined,
  sink: Writable,
): Promise<BodyEnding> {
  const ceiling = announcedLength ?? request.maximumBytes;
  const stream = Readable.fromWeb(body as never);
  let received = 0;
  const state: {ending: BodyEnding} = {ending: 'done'};
  let stall: NodeJS.Timeout | undefined;
  function armStall(): void {
    clearTimeout(stall);
    stall = setTimeout(() => {
      state.ending = 'stalled';
      stream.destroy();
    }, request.stallMilliseconds);
  }
  armStall();
  stream.on('data', (chunk: Buffer) => {
    received += chunk.length;
    armStall();
    if (received > ceiling) {
      state.ending = 'tooLarge';
      stream.destroy();
    } else if (announcedLength !== undefined) {
      request.onPercent(Math.floor((received * 100) / announcedLength));
    }
  });
  try {
    await pipeline(stream, sink);
  } catch (caught) {
    if (state.ending === 'done') {
      throw caught;
    }
  } finally {
    clearTimeout(stall);
  }
  return state.ending;
}

/** Whether an error came from the client's file system (it names the system call and the path), not the network. */
function isFileError(caught: unknown): boolean {
  return (
    typeof caught === 'object' &&
    caught !== null &&
    'syscall' in caught &&
    'path' in caught
  );
}

/** The download port over `httpGet`. */
export function downloadPortOf(httpGet: HttpGet): DownloadPort {
  return {
    download: async (request): Promise<DownloadResult> => {
      try {
        const final = await finalResponse(httpGet, request);
        if ('refused' in final) {
          return {kind: 'failed', detail: final.refused};
        }
        const {response} = final;
        if (response.status === 401 || response.status === 403) {
          await response.body?.cancel();
          return unauthorizedFailure(response.status, final.address);
        }
        if (!response.ok || response.body === null) {
          return {
            kind: 'failed',
            detail: `HTTP ${String(response.status)}`,
            cause: 'httpStatus',
            status: response.status,
          };
        }
        const announcedLength = announcedLengthOf(
          response.headers.get('content-length'),
        );
        const ending = await writeBody(response.body, request, announcedLength);
        if (ending !== 'done') {
          return {
            kind: 'failed',
            detail: ending,
            cause: ending,
          };
        }
        return {
          kind: 'downloaded',
          facts: {
            ...(announcedLength === undefined ? {} : {announcedLength}),
            ...(final.announcedSha256 === undefined
              ? {}
              : {announcedSha256: final.announcedSha256}),
          },
          finalAddress: response.url === '' ? final.address : response.url,
        };
      } catch (caught) {
        return request.cancellation.aborted
          ? {kind: 'cancelled'}
          : {
              kind: 'failed',
              detail: caught instanceof Error ? caught.message : String(caught),
              ...(isFileError(caught) ? {cause: 'clientFile' as const} : {}),
            };
      }
    },
    relay: (request, sink) => relayDownload(httpGet, request, sink),
  };
}

/** The status of a refused relay: a redirect the rule refuses, or a delegated request the client does not answer. */
export const REFUSED_STATUS = 403;

/** The status a relay answers with when the request itself failed. */
const FAILED_STATUS = 502;

/**
 * Relays the archive at the request's address to `sink`, following redirects only to hosts the rule allows. A
 * redirect the rule refuses, a final status other than success and a request that fails each start the sink with an
 * error status and no body; a body the bounds cut ends early, which the receiver sees as a short archive.
 */
async function relayDownload(
  httpGet: HttpGet,
  request: RelayRequest,
  sink: RelaySink,
): Promise<RelayOutcome> {
  let started = false;
  function refuse(status: number, detail: string): RelayOutcome {
    if (!started) {
      sink.start(status, []);
    }
    return {kind: 'refused', status, detail};
  }
  try {
    const final = await finalResponse(httpGet, request);
    if ('refused' in final) {
      return refuse(REFUSED_STATUS, final.refused);
    }
    const {response} = final;
    if (!response.ok || response.body === null) {
      await response.body?.cancel();
      return refuse(
        response.ok ? FAILED_STATUS : response.status,
        `HTTP ${String(response.status)}`,
      );
    }
    const announcedLength = announcedLengthOf(
      response.headers.get('content-length'),
    );
    sink.start(
      response.status,
      announcedLength === undefined
        ? []
        : [['content-length', String(announcedLength)]],
    );
    started = true;
    const ending = await drainBody(
      response.body,
      request,
      announcedLength,
      new Writable({
        write: (chunk: Uint8Array, encoding, done) => {
          sink.write(chunk);
          done();
        },
      }),
    );
    return ending === 'done' ? {kind: 'relayed'} : {kind: 'cut', ending};
  } catch (caught) {
    return refuse(
      FAILED_STATUS,
      caught instanceof Error ? caught.message : String(caught),
    );
  }
}
