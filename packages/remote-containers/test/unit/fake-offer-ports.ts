import type {OfferPorts} from '../../src/engine/provider-offer.ts';

/** The editor's side of an offer: the flags it stores, the messages it showed, and the buttons `answer` presses in turn. */
export function offerFakesOf(
  answer: () => string | undefined,
  initial: Iterable<[string, unknown]> = [],
): {
  ports: Omit<OfferPorts, 'translate'>;
  flags: Map<string, unknown>;
  shown: Array<[string, readonly string[]]>;
} {
  const flags = new Map<string, unknown>(initial);
  const shown: Array<[string, readonly string[]]> = [];
  const ports: Omit<OfferPorts, 'translate'> = {
    global: {
      get: key => flags.get(key),
      update: (key, value) => {
        flags.set(key, value);
        return Promise.resolve();
      },
    },
    show: (message, buttons) => {
      shown.push([message, buttons]);
      return Promise.resolve(answer());
    },
  };
  return {ports, flags, shown};
}
