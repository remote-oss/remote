/**
 * @fileoverview The download of Docker Desktop's installer: HTTPS only, from the host of the address it starts at and
 * never from another, into a file under a temporary name that takes its own only when it holds as many bytes as the
 * response announced. A partial file is never left under the installer's name, and a download that stalls fails.
 */

/** The answer to a request: a redirect to follow, or a body with its status and the size the response announced. */
export type DownloadResponse =
  | {kind: 'redirect'; location: string}
  | {
      kind: 'body';
      status: number;
      /** The size the response announced, or none when it announced none. */
      length: number | undefined;
      chunks: AsyncIterable<Uint8Array>;
      /** Ends the response without reading the rest of it. */
      stop(): void;
    };

/** A file being written. */
interface DownloadFile {
  write(chunk: Uint8Array): Promise<void>;
  close(): Promise<void>;
}

/** What the download needs of the network and the disk. */
export interface DownloadHost {
  /**
   * Asks for `address` and answers with the first response, which a redirect leaves to the caller to follow. The request
   * is given up when `cancellation` aborts.
   */
  request(
    address: string,
    cancellation: AbortSignal,
  ): Promise<DownloadResponse>;
  /** Creates the file `path`, an existing one emptied. */
  create(path: string): Promise<DownloadFile>;
  /** Gives the file `from` the name `to`, replacing a file of that name. */
  rename(from: string, to: string): Promise<void>;
  /** Removes `path`; a file that is not there is no failure. */
  remove(path: string): Promise<void>;
}

/** How a download is bounded. */
export interface DownloadBounds {
  /** How long a request may wait for its response, and the body may give no bytes, before the download fails, in milliseconds. */
  stallMilliseconds: number;
  /** How many redirects are followed. */
  redirects: number;
}

/** The bounds of a download: half a minute without an answer or a byte, and five redirects. */
const DOWNLOAD_BOUNDS: DownloadBounds = {
  stallMilliseconds: 30_000,
  redirects: 5,
};

/** The suffix of the name a download is written under until it is complete. */
const TEMPORARY_SUFFIX = '.download';

/** The address `location` names from `base`, or none for text that is no address. */
function resolvedAddress(location: string, base: string): URL | undefined {
  try {
    return new URL(location, base);
  } catch {
    return undefined;
  }
}

/** The first response of one request to `address`, or a failure once `milliseconds` pass with no response. */
async function answerWithin(
  host: DownloadHost,
  address: string,
  milliseconds: number,
): Promise<DownloadResponse> {
  const cancellation = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const silence = new Promise<never>((resolve, reject) => {
    timer = setTimeout(() => {
      cancellation.abort();
      reject(
        new Error(`${address} gave no answer for ${String(milliseconds)} ms`),
      );
    }, milliseconds);
  });
  try {
    return await Promise.race([
      host.request(address, cancellation.signal),
      silence,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** The first response for `address`, following the redirects that stay on `host` over HTTPS, or the reason it fails. */
async function bodyOf(
  host: DownloadHost,
  address: string,
  bounds: DownloadBounds,
): Promise<Extract<DownloadResponse, {kind: 'body'}>> {
  const first = new URL(address);
  if (first.protocol !== 'https:') {
    throw new Error(`${address} is not an https address`);
  }
  let current = first;
  for (let followed = 0; followed <= bounds.redirects; followed += 1) {
    const response = await answerWithin(
      host,
      current.href,
      bounds.stallMilliseconds,
    );
    if (response.kind === 'body') {
      return response;
    }
    const next = resolvedAddress(response.location, current.href);
    if (next === undefined) {
      throw new Error(`the redirect to "${response.location}" is no address`);
    }
    if (next.protocol !== 'https:') {
      throw new Error(`the redirect to ${next.href} is not over https`);
    }
    if (next.hostname.toLowerCase() !== first.hostname.toLowerCase()) {
      throw new Error(`the redirect to ${next.href} leaves ${first.hostname}`);
    }
    current = next;
  }
  throw new Error(`more than ${String(bounds.redirects)} redirects`);
}

/** The next chunk of `iterator`, or a failure after `stallMilliseconds` with none. */
async function nextWithin(
  iterator: AsyncIterator<Uint8Array>,
  stallMilliseconds: number,
  stalled: () => void,
): Promise<IteratorResult<Uint8Array>> {
  let timer: NodeJS.Timeout | undefined;
  const stall = new Promise<never>((resolve, reject) => {
    timer = setTimeout(() => {
      stalled();
      reject(new Error(`no bytes for ${String(stallMilliseconds)} ms`));
    }, stallMilliseconds);
  });
  try {
    return await Promise.race([iterator.next(), stall]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Downloads `address` to `destination`: written as `<destination>.download`, and renamed to `destination` once it holds
 * exactly the bytes the response announced. Any failure removes the temporary file and rejects with its reason; the
 * installer's own name is never given to a partial file.
 */
export async function downloadInstaller(
  host: DownloadHost,
  address: string,
  destination: string,
  bounds: DownloadBounds = DOWNLOAD_BOUNDS,
): Promise<void> {
  const temporary = `${destination}${TEMPORARY_SUFFIX}`;
  let file: DownloadFile | undefined;
  try {
    const response = await bodyOf(host, address, bounds);
    if (response.status !== 200) {
      response.stop();
      throw new Error(`${address} answered ${String(response.status)}`);
    }
    if (response.length === undefined || response.length <= 0) {
      response.stop();
      throw new Error(`${address} announced no size`);
    }
    file = await host.create(temporary);
    const iterator = response.chunks[Symbol.asyncIterator]();
    let received = 0;
    for (;;) {
      const next = await nextWithin(iterator, bounds.stallMilliseconds, () => {
        response.stop();
      });
      if (next.done === true) {
        break;
      }
      await file.write(next.value);
      received += next.value.byteLength;
    }
    await file.close();
    file = undefined;
    if (received !== response.length) {
      throw new Error(
        `${address} gave ${String(received)} bytes of the ${String(response.length)} it announced`,
      );
    }
    await host.rename(temporary, destination);
  } catch (caught) {
    await file?.close().catch(() => undefined);
    await host.remove(temporary);
    throw caught;
  }
}
