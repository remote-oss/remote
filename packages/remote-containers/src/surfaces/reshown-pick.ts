/**
 * @fileoverview The More Actions pick that an external open re-shows, built for either window that shows it.
 */

/** The window a re-showing pick is shown by; the `vscode` namespace and the editor adapters have it. */
export interface ReshownPickWindow {
  showQuickPick(
    items: readonly string[],
    options: {placeHolder: string; ignoreFocusOut?: boolean},
  ): PromiseLike<string | undefined>;
}

/**
 * The More Actions pick that re-shows after an external open: it is asked with `ignoreFocusOut`, so the blur of the
 * open never hides the re-shown pick. Both ports that serve such a pick — the failure presenter's and the
 * already-remote dialog's — build it here, so one row of its options covers both.
 */
export function reshownPickOf(
  window: ReshownPickWindow,
): (
  placeholder: string,
  labels: readonly string[],
) => PromiseLike<string | undefined> {
  return (placeholder, labels) =>
    window.showQuickPick(labels, {
      placeHolder: placeholder,
      ignoreFocusOut: true,
    });
}
