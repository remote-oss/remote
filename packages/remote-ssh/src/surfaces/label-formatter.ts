/**
 * @fileoverview What the window gets once its resolve has completed: the label, the workspace suffix the editor shows
 * after the workspace names, registered for the window's life and removed with the window. A connect whose resolve
 * fails registers nothing, so the editor, which keeps a registered label for good, keeps none for an authority that
 * never got that far and shows the manifest's static suffix.
 */

import {
  type DecodedTarget,
  type LabelFormatterHost,
  registerAuthorityLabel,
} from 'lib-authority';
import {workspaceSuffixOf} from '../window/label-suffix.ts';
import {ownText} from './own-strings.ts';
import type {Translate} from './strings.ts';

/** The connector's report that a connect's resolve has completed. */
export interface ResolveReports {
  onResolved(listener: (target: DecodedTarget) => void): () => void;
}

/**
 * Registers the window's label the first time a connect's resolve completes, once. Gives back what removes it,
 * which does nothing when nothing was registered.
 */
export function registerWindowLabel(
  reports: ResolveReports,
  formatter: LabelFormatterHost,
  translate: Translate,
): {dispose(): void} {
  let registration: {dispose(): void} | undefined;
  const stopHearing = reports.onResolved(target => {
    if (registration !== undefined || !('kind' in target.target)) {
      return;
    }
    registration = registerAuthorityLabel(
      formatter,
      target,
      ownText(workspaceSuffixOf(target.target), translate),
    );
  });
  return {
    dispose: () => {
      stopHearing();
      registration?.dispose();
      registration = undefined;
    },
  };
}
