import type {RedirectRule} from 'lib-product';

/** What the download's response announced about the body, to check it against. */
export interface DownloadFacts {
  /** The hex SHA-256 the redirect chain announced, in any letter case. */
  announcedSha256?: string;
  /** The number of bytes the response announced. */
  announcedLength?: number;
}

/** Why a download failed when a bound of the request ended it, rather than the network. */
export type DownloadFailureCause =
  | 'stalled'
  | 'deadline'
  | 'tooLarge'
  | 'httpStatus'
  | 'unauthorized'
  | 'clientFile';

/** What a download on the client ended with. */
export type DownloadResult =
  | {
      kind: 'downloaded';
      facts: DownloadFacts;
      /** The address of the final response, after any redirects. */
      finalAddress: string;
    }
  | {
      kind: 'failed';
      detail: string;
      cause?: DownloadFailureCause;
      /** The HTTP status of an error answer, with the cause `httpStatus` or `unauthorized`. */
      status?: number;
    }
  | {kind: 'cancelled'};

/** The limits of one download, which the policy gives and the port enforces. */
export interface DownloadBounds {
  /** The most the whole download may take; the library ends the wait at this time even if the port does not. */
  deadlineMilliseconds: number;
  /** The longest the body may stay silent: a download that receives no bytes for this long ends as `stalled`. */
  stallMilliseconds: number;
  /**
   * The most bytes the body may have. A body longer than the length the response announced, or longer than this
   * ceiling when it announced none, ends as `tooLarge`.
   */
  maximumBytes: number;
}

/** One download: the archive at `address`, written to the file `destination`, its folders created as needed. */
export interface DownloadRequest extends DownloadBounds {
  address: string;
  destination: string;
  /** Ends the download: the caller's cancellation, and the deadline. */
  cancellation: AbortSignal;
  /**
   * The hosts the download may be redirected through and end on: any host, or only the listed ones. The port stops
   * at the first redirect to a host the rule does not allow; the library checks the final address again.
   */
  redirect: RedirectRule;
  /**
   * The `Authorization` value for a request to `address`, or undefined when it gets none. The port asks for every
   * request of the redirect chain, so that no credential crosses a host change.
   */
  authorizationFor: (address: string) => string | undefined;
  /** Receives the share downloaded so far, an integer from 0 to 100, while the body arrives. */
  onPercent: (percent: number) => void;
}

/**
 * The client's network access, wired by the extension to the editor's proxy-aware path. The library makes no
 * request of its own and reads no proxy setting.
 */
export interface DownloadPort {
  /**
   * Downloads the archive. A failure carries the text the user is shown with it. The file is no longer written to
   * when the promise settles, a cancellation included, because the caller deletes it right after. A download that
   * the deadline cut may leave its temporary file where the system still holds it open (on Windows); the sweep of the
   * cache folder removes such leftovers.
   */
  download(request: DownloadRequest): Promise<DownloadResult>;
  /**
   * Relays the archive to `sink` instead of a file, following redirects only to hosts the rule allows. A refused
   * redirect, a final status other than success and a failed request each start the sink with an error status and no
   * body; a body a bound cuts ends early, which the receiver sees as a short archive.
   */
  relay(request: RelayRequest, sink: RelaySink): Promise<RelayOutcome>;
}

/** Where a relayed download goes: its status and headers once, then the body's segments. */
export interface RelaySink {
  start(
    status: number,
    headers: ReadonlyArray<readonly [string, string]>,
  ): void;
  write(segment: Uint8Array): void;
}

/** One relayed download: a download whose body goes to a sink, not to a file. */
export type RelayRequest = Omit<DownloadRequest, 'destination'>;

/** Why a body's reading ended before its end: no bytes for the stall bound, or more than the size allows. */
export type BodyCut = 'stalled' | 'tooLarge';

/** How a relayed download ended. */
export type RelayOutcome =
  | {kind: 'relayed'}
  | {kind: 'refused'; status: number; detail: string}
  | {kind: 'cut'; ending: BodyCut};

/** The client's files the transfer creates, checks, keeps or removes. */
export interface ClientFilePort {
  /** Deletes a file; a file that does not exist is not an error. A failure to delete is ignored by the caller. */
  remove(file: string): Promise<void>;
  /** Whether a file exists. */
  exists(file: string): Promise<boolean>;
  /** Whether anything is at the path: a file, a folder, or a link to either. */
  entryExists(file: string): Promise<boolean>;
  /** The size of a file in bytes. */
  size(file: string): Promise<number>;
  /** The SHA-256 of a file's bytes as lower-case hex. */
  sha256(file: string): Promise<string>;
  /**
   * Renames a file in one step, so that no reader sees a half-written destination. A failure carries its text; a
   * destination that already exists may be replaced or may be a failure.
   */
  rename(
    source: string,
    destination: string,
  ): Promise<{kind: 'renamed'} | {kind: 'failed'; detail: string}>;
  /**
   * Copies `source` into a new folder of its own in `folder`, under the manual bootstrap's fixed archive name with its
   * `.done` marker file beside it, and gives the copy's path; the folder is left in place. Anything at `source` that is
   * not a regular file (a folder, a named pipe, a socket or a device) is copied as an empty file, since the client
   * never checks what it copies and a pipe would never end. A copy that fails carries the file system's text.
   */
  stage(
    source: string,
    folder: string,
  ): Promise<
    {kind: 'staged'; archive: string} | {kind: 'failed'; detail: string}
  >;
}

/** The client's netrc, read by the extension; the library reads no file of its own. */
export interface CredentialsPort {
  /** The text of the netrc file, or undefined when there is none. */
  readNetrc(): Promise<string | undefined>;
}
