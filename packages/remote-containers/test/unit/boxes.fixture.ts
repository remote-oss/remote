import type {BoxCounter} from '../../src/engine/pausable-timer.ts';

/** The boxes of a row: what a check asks of them, and how the row opens and closes them. */
export function boxesOf(initial = 0): {
  counter: BoxCounter;
  change: (open: number) => void;
} {
  let open = initial;
  const listeners: Array<(boxes: number) => void> = [];
  return {
    counter: {
      openBoxes: () => open,
      onBoxes: listener => {
        listeners.push(listener);
        return () => undefined;
      },
    },
    change: boxes => {
      open = boxes;
      listeners.forEach(listener => {
        listener(boxes);
      });
    },
  };
}
