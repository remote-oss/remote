/**
 * @fileoverview The one Copilot instructions entry this extension generates for a new container: the name of its
 * operating system and the command-line tools its PATH holds, the last entry of the instructions setting.
 */

import type {Translate} from '../surfaces/engine-dialogs.ts';
import {filled} from '../surfaces/filled.ts';
import {COPILOT_INSTRUCTIONS} from './layer-settings.ts';

/** The command-line tools whose presence on the container's PATH the entry names, in the order it names them. */
export const PATH_TOOLS: readonly string[] = [
  'git',
  'curl',
  'wget',
  'ssh',
  'make',
  'gcc',
  'python3',
  'node',
  'npm',
  'docker',
];

/** The templates of the entry's text: its sentence, and what the tools place reads when the PATH holds none of them. */
const COPILOT_TEMPLATES = {
  copilotInstructions:
    'This workspace runs in a dev container on {0}. Command-line tools on its PATH: {1}.',
  noToolsFound: 'none found',
} as const;

/** The entry's text for the system `osName` and the `tools` found, as the translation of its templates gives it. */
export function copilotInstructionsText(
  osName: string,
  tools: readonly string[],
  translate: Translate,
): string {
  return filled(translate, COPILOT_TEMPLATES.copilotInstructions, [
    osName,
    tools.length === 0
      ? translate(COPILOT_TEMPLATES.noToolsFound)
      : tools.join(', '),
  ]);
}

/**
 * The settings with `{text}` as the last entry of the Copilot instructions, which comes first in the object: the
 * layers' entries stay before it, and a configuration whose layers set none gets the key with that one entry.
 */
export function withGeneratedInstructions(
  settings: Readonly<Record<string, unknown>>,
  text: string,
): Record<string, unknown> {
  const earlier = settings[COPILOT_INSTRUCTIONS];
  return {
    [COPILOT_INSTRUCTIONS]: [
      ...(Array.isArray(earlier) ? (earlier as unknown[]) : []),
      {text},
    ],
    ...Object.fromEntries(
      Object.entries(settings).filter(([key]) => key !== COPILOT_INSTRUCTIONS),
    ),
  };
}
