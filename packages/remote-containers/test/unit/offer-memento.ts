import type {IntentMemento} from '../../src/state/timed-store.ts';

/** A global state that keeps its values in `flags`. */
export function mementoOf(flags: Map<string, unknown>): IntentMemento {
  return {
    get: key => flags.get(key),
    update: (key, value) => {
      flags.set(key, value);
      return Promise.resolve();
    },
  };
}
