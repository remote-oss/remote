/**
 * @fileoverview The picks of one run of the wizard, as a chain: a pick stays shown while its step works and until the
 * next pick replaces it, it stays open when the focus leaves it, and the run's end hides the pick still shown. A run
 * that fails leaves its pick shown, under the editor's command-error dialog, and the user closes it.
 */

/** The members of a quick pick the chain reads and changes. */
interface ChainedPicker {
  ignoreFocusOut: boolean;
  onDidAccept(listener: () => void): unknown;
  show(): void;
  hide(): void;
  dispose(): void;
}

/** The picks of one run of the wizard. */
export interface PickChain {
  /** `create`, whose picks join the chain. */
  chained<Picker extends ChainedPicker>(create: () => Picker): () => Picker;
  /** Hides the pick still shown: the run gave its outcome. */
  ended(): void;
  /** Leaves the pick shown: the run failed, and an accept on it from then on only disposes it. */
  failed(): void;
}

/** A new chain, for one run of the wizard. */
export function pickChainOf(): PickChain {
  let shown: ChainedPicker | undefined = undefined;
  let over = false;
  let failed = false;
  return {
    chained:
      <Picker extends ChainedPicker>(create: () => Picker) =>
      (): Picker => {
        const picker = create();
        shown = picker;
        return new Proxy(picker, {
          get(target, key) {
            if (key === 'onDidAccept') {
              return (listener: () => void) =>
                target.onDidAccept(() => {
                  if (failed) {
                    target.dispose();
                  } else {
                    listener();
                  }
                });
            }
            if (key === 'show') {
              return () => {
                target.ignoreFocusOut = true;
                target.show();
              };
            }
            if (key === 'hide') {
              return () => {
                if (over) {
                  target.hide();
                }
              };
            }
            const value: unknown = Reflect.get(target, key, target);
            return typeof value === 'function'
              ? (value as (...values: unknown[]) => unknown).bind(target)
              : value;
          },
        });
      },
    ended: () => {
      over = true;
      shown?.hide();
    },
    failed: () => {
      over = true;
      failed = true;
    },
  };
}
