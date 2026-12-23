/**
 * @fileoverview The resource label formatters of the distros: one per listed distro, registered at every connect, with
 * the suffix the remote indicator shows and the hover's tooltip.
 */

import {type LabelFormatterHost, registerLabel} from 'lib-authority';
import type {DistroRow} from 'lib-wsl';
import {
  DISTRO_SUFFIX,
  DISTRO_TOOLTIP,
  DISTRO_TOOLTIP_NO_VERSION,
} from '../strings.ts';
import {withoutControls} from '../text/neutral-text.ts';
import type {Translate} from './resolver-front.ts';

/** A `$` that starts icon syntax as the status bar reads it: `$(`, an icon name with an optional `~` modifier, `)`. */
const ICON_START = /\$(?=\([A-Za-z0-9-]+(?:~[A-Za-z0-9-]+)?\))/u;

/** Every character Markdown reads as syntax, and the `$` that starts icon syntax. */
const HOVER_SYNTAX = new RegExp(
  `[\\\\_*[\\]()\`#<>!|~]|${ICON_START.source}`,
  'gu',
);

/** `name` as the suffix carries it: a backslash before each `$(` that starts icon syntax, nothing else changed. */
export function suffixNameOf(name: string): string {
  return name.replace(new RegExp(ICON_START.source, 'gu'), '\\$&');
}

/** `name` as the hover's Markdown carries it: every syntax character escaped and the control characters dropped. */
export function tooltipNameOf(name: string): string {
  return withoutControls(name).replace(HOVER_SYNTAX, '\\$&');
}

/**
 * Registers the formatter of every row, Docker Desktop's included, each time it is called: a registration replaces the
 * one before it for the same authority, and the formatters of distros no longer listed stay.
 */
export function distroLabelsOf(
  host: LabelFormatterHost,
  translate: Translate,
): (rows: readonly DistroRow[]) => void {
  const registered = new Map<string, {dispose(): void}>();
  return rows => {
    for (const entry of rows) {
      const authority = `wsl+${entry.name}`;
      const shown = tooltipNameOf(entry.name);
      const replaced = registered.get(authority);
      registered.set(
        authority,
        registerLabel(host, {
          authority,
          workspaceSuffix: translate(DISTRO_SUFFIX, suffixNameOf(entry.name)),
          workspaceTooltip:
            entry.version === 'unknown'
              ? translate(DISTRO_TOOLTIP_NO_VERSION, shown)
              : translate(DISTRO_TOOLTIP, shown, String(entry.version)),
        }),
      );
      replaced?.dispose();
    }
  };
}
