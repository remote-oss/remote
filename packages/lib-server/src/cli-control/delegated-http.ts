/**
 * @fileoverview The HTTP requests the editor command-line program delegates to the client (`makehttpreq`), which it
 * makes when its own request fails: which one the client answers, and the messages of the answer. The client answers
 * one request only, the first `serve`'s download of the connect's own server archive; it refuses every other at once.
 */

import {encode} from '@msgpack/msgpack';

/** One delegated request. */
export interface DelegatedRequest {
  address: string;
  method: string;
  requestId: number;
}

/** The request a `makehttpreq` notification carries, or nothing when its parameters do not have that shape. */
export function delegatedRequestOf(
  params: Readonly<Record<string, unknown>>,
): DelegatedRequest | undefined {
  const {url: address, method, req_id: requestId} = params;
  return typeof address === 'string' &&
    typeof method === 'string' &&
    typeof requestId === 'number'
    ? {address, method, requestId}
    : undefined;
}

/** What the client knows when a request comes. */
export interface DelegationState {
  /** The address of the connect's own server archive. */
  expectedAddress: string;
  /** Whether the first `serve` is waiting for its reply. */
  firstServeWaiting: boolean;
  /** Whether a request was already answered. */
  answered: boolean;
}

/** Whether the client answers a request, or the rule that refuses it. */
export type DelegationVerdict =
  | {kind: 'answer'}
  | {kind: 'refuse'; rule: 'outsideServe' | 'repeated' | 'method' | 'address'};

/**
 * Whether the client answers `request`: only a GET of the connect's own archive address, while the first `serve`
 * waits, and only once.
 */
export function delegationVerdict(
  request: DelegatedRequest,
  state: DelegationState,
): DelegationVerdict {
  if (!state.firstServeWaiting) {
    return {kind: 'refuse', rule: 'outsideServe'};
  }
  if (state.answered) {
    return {kind: 'refuse', rule: 'repeated'};
  }
  if (request.method !== 'GET') {
    return {kind: 'refuse', rule: 'method'};
  }
  return request.address === state.expectedAddress
    ? {kind: 'answer'}
    : {kind: 'refuse', rule: 'address'};
}

/** The `httpheaders` notification that starts the answer to request `requestId`. */
export function httpHeadersMessage(
  requestId: number,
  status: number,
  headers: ReadonlyArray<readonly [string, string]>,
): Uint8Array {
  return encode({
    method: 'httpheaders',
    params: {status_code: status, headers, req_id: requestId},
  });
}

/** The `httpbody` notification that carries `segment` of the answer to request `requestId`, the last one when `complete`. */
export function httpBodyMessage(
  requestId: number,
  segment: Uint8Array,
  complete: boolean,
): Uint8Array {
  return encode({
    method: 'httpbody',
    params: {segment, complete, req_id: requestId},
  });
}
