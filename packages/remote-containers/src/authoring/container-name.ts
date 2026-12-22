/**
 * @fileoverview The "Dev container name" step of New Dev Container: the default name of a template, the first of its
 * `-2`, `-3` successors that no Docker volume holds, and the screen that asks for the name over a quick pick the
 * caller's port makes. The screen has two rows, Create Dev Container and Additional Options, or, while the text is a
 * name that can't be used, one row that says why and does nothing.
 */

import {
  containerNameMessageOf,
  emptyNameMessage,
} from '../volumes/volume-name-rules.ts';
import {filled} from '../surfaces/filled.ts';
import type {CatalogueTemplate} from './catalogue.ts';
import {type OptionRow, type QuickInputPorts, shown} from './option-screens.ts';

/** The English template of each text of the screen, by its string id. */
const NAME_TEMPLATES = {
  S029: 'Additional Options...',
  S099: 'Create Dev Container',
  S120: 'Dev container name',
} as const;

/** What the name step ended with. */
export type NameAnswer =
  /** `name` is the text of the box when Create Dev Container was chosen. */
  | {kind: 'create'; name: string}
  /** `name` is the text of the box when Additional Options was chosen. */
  | {kind: 'additional'; name: string}
  | {kind: 'back'}
  | {kind: 'escape'};

/** What the screen is shown with. */
export interface NameScreen {
  title: string;
  /** The text the box starts with. */
  text: string;
  /** The names of the Docker volumes that exist, as they were when the step opened. */
  taken: ReadonlySet<string>;
}

/** The last segment of an id, with a tag or digest left off. */
const LAST_SEGMENT = /([^/:@]*)(?:[:@][^/]*)?$/;

/**
 * The name the step starts with for `template`: its id lowercased, or the last segment of a custom id's path, with no
 * tag.
 */
export function defaultNameOf(template: CatalogueTemplate): string {
  const segment = LAST_SEGMENT.exec(template.id)?.[1] ?? template.id;
  return segment.toLowerCase();
}

/** `base` when no volume holds it, else the first of `base-2`, `base-3`, and so on that none does. */
export function freeNameOf(base: string, taken: ReadonlySet<string>): string {
  let name = base;
  for (let suffix = 2; taken.has(name); suffix += 1) {
    name = `${base}-${String(suffix)}`;
  }
  return name;
}

/** The value of the row that starts creation. */
const CREATE = 'create';
/** The value of the row that goes on to the options. */
const ADDITIONAL = 'additional';

/**
 * Asks for the name of the dev container. Enter on either row with the box empty shows the empty-name line until the
 * text changes; a row that says why a name can't be used does nothing when it is chosen.
 */
export function askName(
  screen: NameScreen,
  ports: QuickInputPorts,
  cancellation: AbortSignal,
): Promise<NameAnswer> {
  function text(name: keyof typeof NAME_TEMPLATES): string {
    return filled(ports.translate, NAME_TEMPLATES[name], []);
  }
  return shown<NameAnswer>(
    ports,
    cancellation,
    {escape: {kind: 'escape'}, back: {kind: 'back'}},
    (picker, finish) => {
      function announce(message: string): void {
        picker.items = [{label: message, alwaysShow: true, value: ''}];
        picker.activeItems = [];
      }
      function show(typed: string): void {
        const message = containerNameMessageOf(
          typed,
          screen.taken.has(typed),
          ports.translate,
        );
        if (message !== undefined) {
          announce(message);
          return;
        }
        const create: OptionRow = {
          label: text('S099'),
          description: typed,
          alwaysShow: true,
          value: CREATE,
        };
        picker.items = [
          create,
          {label: text('S029'), alwaysShow: true, value: ADDITIONAL},
        ];
        picker.activeItems = [create];
      }
      picker.title = screen.title;
      picker.placeholder = text('S120');
      picker.canSelectMany = false;
      picker.value = screen.text;
      show(screen.text);
      picker.onDidChangeValue(show);
      picker.onDidAccept(() => {
        const [selected] = picker.selectedItems;
        if (selected === undefined || selected.value === '') {
          return;
        }
        if (picker.value === '') {
          announce(emptyNameMessage(ports.translate));
        } else {
          finish({
            kind: selected.value === CREATE ? 'create' : 'additional',
            name: picker.value,
          });
        }
      });
    },
  );
}
