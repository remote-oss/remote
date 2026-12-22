/**
 * @fileoverview The template pick of the wizard that adds a dev container configuration, over a quick pick the caller's
 * port makes: the chooser that offers an existing Dockerfile or Compose file first, then the list of templates, flat or curated, with
 * a custom template id in place of a listed one. The pick touches no file: what the caller read of the folder is given.
 */

import type {TemplateMetadataResult} from '../cli/cli-lines.ts';
import type {Translate} from '../surfaces/engine-dialogs.ts';
import {filled} from '../surfaces/filled.ts';
import {failureText} from '../surfaces/failure-strings.ts';
import {CONTAINERS_INTRODUCTION} from '../surfaces/recovery-presenter.ts';
import type {CatalogueTemplate} from './catalogue.ts';
import type {StoredSlot} from './user-data-store.ts';
import {type QuickPicker, shownPick} from './quick-pick.ts';
import {
  curatedTemplates,
  type FolderFacts,
  isCurated,
} from './curated-templates.ts';

/** The English template of each text of the pick, by its string id. */
const PICK_TEMPLATES = {
  S024: 'Add Dev Container Configuration Files',
  S040: 'Apply this custom template instead of one of the listed templates.',
  S148: 'Documentation on predefined container templates',
  S189: "From '{0}'",
  S094: 'Copy existing configuration to workspace',
  S095: 'Copy the configuration from your user data folder to the workspace folder',
  S190: 'From a predefined container configuration template...',
  S198: 'How would you like to create your container configuration?',
  S257: 'Open File',
  S287: "Refer to the existing '{0}' in the container configuration",
  S302: 'Select a container configuration template or enter a custom template id',
  S323: 'Show All Templates...',
  S325: 'Show all available predefined container templates.',
  S388: "Use '{0}' as template...",
  S390: 'Use a base configuration from the container template registry',
} as const;

/** The family of an entry the chooser offers to refer to: a Dockerfile, or a Compose file. */
export type ReuseFamily = 'dockerfile' | 'compose';

/** The template each family's entry stands for, by the last part of its id. */
const EXISTING_TEMPLATE_IDS: Readonly<Record<ReuseFamily, string>> = {
  dockerfile: 'docker-existing-dockerfile',
  compose: 'docker-existing-docker-compose',
};

/** The fewest non-empty `/` segments of a custom template id. */
const CUSTOM_SEGMENTS = 3;

/** What the pick ends with. */
export type TemplateChoice =
  | {kind: 'listed'; template: CatalogueTemplate}
  | {
      kind: 'custom';
      templateId: string;
      metadata?: Readonly<Record<string, unknown>>;
    }
  | {
      kind: 'reuse';
      template: CatalogueTemplate;
      entry: string;
      family: ReuseFamily;
    }
  /** Copy the stored configuration of the folder's slot into the workspace. */
  | {kind: 'copyStored'; slot: StoredSlot}
  /** The row's Open File button: show the slot's configuration and end the command. */
  | {kind: 'openStored'; slot: StoredSlot}
  | {kind: 'learnMore'}
  | {kind: 'cancelled'}
  | {kind: 'failed'; cause: string};

/** What a row of the pick does when it is accepted. */
type RowAction =
  | {kind: 'template'; template: CatalogueTemplate}
  | {kind: 'custom'; value: string}
  | {kind: 'reuse'; entry: string; family: ReuseFamily}
  | {kind: 'copyStored'; slot: StoredSlot}
  | {kind: 'chooseTemplate'}
  | {kind: 'showAll'}
  | {kind: 'learnMore'};

/** One row of the pick, with what it does. */
export interface PickRow {
  label: string;
  description?: string;
  detail?: string;
  alwaysShow?: boolean;
  /** The editor's icon of the verified owner. */
  iconPath?: unknown;
  /** The buttons of the row, each with the icon and the tooltip the editor shows. */
  buttons?: ReadonlyArray<{iconPath: unknown; tooltip: string}>;
  action: RowAction;
}

/** The members of the editor's quick pick the pick uses. */
export type TemplatePicker = QuickPicker<PickRow>;

/** What the pick needs of its surroundings. */
export interface TemplatePickPorts {
  createQuickPick(): TemplatePicker;
  /** The editor's icon that marks a verified owner. */
  verifiedIcon: unknown;
  /** The editor's icon of a button that opens a file. */
  openFileIcon: unknown;
  /** Opens a page outside the editor. */
  openExternal(address: string): unknown;
  /** The metadata of the template `templateId` names, as the CLI gives it. */
  templateMetadata(
    templateId: string,
    cancellation: AbortSignal,
  ): Promise<TemplateMetadataResult>;
  /**
   * The start of the ids of the templates our curated table may show: the catalogue's own collection's. Nothing when
   * the catalogue has none, which leaves the flat list whatever the folder holds.
   */
  curatedPrefix: string | undefined;
  /** Whether a template carries the verified mark. */
  isVerified(template: CatalogueTemplate): boolean;
  translate: Translate;
}

/** What the caller asks for. */
export interface TemplatePickRequest {
  /** The title of the quick input, S024 for the command that adds the configuration. */
  title: string;
  folder: FolderFacts;
  catalogue: readonly CatalogueTemplate[];
  /** The folder's slot in the user data folder when the pick may offer to copy its configuration into the workspace. */
  storedSlot: StoredSlot | undefined;
  /** Whether the pick may offer the folder's own Dockerfile and Compose files first: in a single-folder window only. */
  reuse: boolean;
}

function text(
  ports: TemplatePickPorts,
  name: keyof typeof PICK_TEMPLATES,
  values: readonly string[] = [],
): string {
  return filled(ports.translate, PICK_TEMPLATES[name], values);
}

function learnMoreRow(ports: TemplatePickPorts): PickRow {
  return {
    label: failureText('S218', [], ports.translate),
    description: text(ports, 'S148'),
    alwaysShow: true,
    action: {kind: 'learnMore'},
  };
}

/** The entries of the folder's root whose name says `test`, by character code: a file or a folder. */
function entriesWhere(
  folder: FolderFacts,
  test: (name: string) => boolean,
): string[] {
  return folder.rootEntries
    .filter(entry => entry.kind !== 'other' && test(entry.name.toLowerCase()))
    .map(entry => entry.name)
    .sort((left, right) => (left < right ? -1 : 1));
}

/**
 * The entries the chooser offers to refer to: the Dockerfile family (a name holding `dockerfile`), then the Compose
 * family (a name holding `compose` that ends in `.yml` or `.yaml`), each in any letter case and by character code. A
 * name of both families is offered once in each.
 */
function reuseEntries(
  folder: FolderFacts,
): Array<{entry: string; family: ReuseFamily}> {
  return [
    ...entriesWhere(folder, name => name.includes('dockerfile')).map(entry => ({
      entry,
      family: 'dockerfile' as const,
    })),
    ...entriesWhere(
      folder,
      name =>
        name.includes('compose') &&
        (name.endsWith('.yml') || name.endsWith('.yaml')),
    ).map(entry => ({entry, family: 'compose' as const})),
  ];
}

/** The last part of a template's id. */
function lastPartOf(template: CatalogueTemplate): string {
  return template.id.slice(template.id.lastIndexOf('/') + 1);
}

/** The rows of the chooser that offers an existing Dockerfile or Compose file, with the template pick first. */
function chooserRows(
  entries: ReadonlyArray<{entry: string; family: ReuseFamily}>,
  storedSlot: StoredSlot | undefined,
  ports: TemplatePickPorts,
): PickRow[] {
  return [
    {
      label: text(ports, 'S190'),
      detail: text(ports, 'S390'),
      action: {kind: 'chooseTemplate'},
    },
    ...(storedSlot !== undefined
      ? [
          {
            label: text(ports, 'S094'),
            detail: text(ports, 'S095'),
            buttons: [
              {iconPath: ports.openFileIcon, tooltip: text(ports, 'S257')},
            ],
            action: {kind: 'copyStored', slot: storedSlot},
          } satisfies PickRow,
        ]
      : []),
    ...entries.map(({entry, family}): PickRow => ({
      label: text(ports, 'S189', [entry]),
      detail: text(ports, 'S287', [entry]),
      action: {kind: 'reuse', entry, family},
    })),
    learnMoreRow(ports),
  ];
}

/** A template as a row. */
function templateRow(
  template: CatalogueTemplate,
  ports: TemplatePickPorts,
): PickRow {
  return {
    label: template.name,
    description: template.owner,
    ...(ports.isVerified(template) ? {iconPath: ports.verifiedIcon} : {}),
    action: {kind: 'template', template},
  };
}

/** The templates by name, ties in the order they came in. */
function byName(templates: readonly CatalogueTemplate[]): CatalogueTemplate[] {
  return [...templates].sort((left, right) =>
    left.name.localeCompare(right.name),
  );
}

/** The template pick: the list of templates, flat or curated, with custom ids. */
function templatePick(
  request: TemplatePickRequest,
  ports: TemplatePickPorts,
  cancellation: AbortSignal,
): Promise<TemplateChoice> {
  const prefix = ports.curatedPrefix;
  const curatedList =
    prefix !== undefined && isCurated(request.folder)
      ? byName(curatedTemplates(request.catalogue, request.folder, prefix))
      : undefined;
  const flat = byName(request.catalogue);
  let showingAll = false;
  return shownPick<PickRow, TemplateChoice>(
    () => ports.createQuickPick(),
    cancellation,
    (picker, finish) => {
      /** The curated templates while the curated list shows; none once Show All Templates was taken. */
      function curated(): CatalogueTemplate[] | undefined {
        return showingAll ? undefined : curatedList;
      }
      function showAllRow(): PickRow {
        return {
          label: text(ports, 'S323'),
          detail: text(ports, 'S325'),
          alwaysShow: true,
          action: {kind: 'showAll'},
        };
      }
      function rowsFor(value: string): PickRow[] {
        const list = curated();
        const templates = list ?? flat;
        const extra = list === undefined ? [] : [showAllRow()];
        const typedId = value.trim();
        const segments = typedId.split('/');
        if (segments.length >= CUSTOM_SEGMENTS && !segments.includes('')) {
          return [
            {
              label: text(ports, 'S388', [typedId]),
              detail: text(ports, 'S040'),
              alwaysShow: true,
              action: {kind: 'custom', value: typedId},
            },
            learnMoreRow(ports),
            ...extra,
          ];
        }
        return [
          ...extra,
          learnMoreRow(ports),
          ...templates.map(each => templateRow(each, ports)),
        ];
      }
      function show(value: string): void {
        const rows = rowsFor(value);
        picker.items = rows;
        const first = rows.find(
          each =>
            each.action.kind === 'template' || each.action.kind === 'custom',
        );
        picker.activeItems = first === undefined ? [] : [first];
      }
      picker.title = request.title;
      picker.placeholder = text(ports, 'S302');
      show('');
      picker.onDidChangeValue(show);
      picker.onDidAccept(() => {
        const [selected] = picker.selectedItems;
        const action = selected?.action;
        if (action === undefined) {
          return;
        }
        if (action.kind === 'showAll') {
          showingAll = true;
          show(picker.value);
        } else if (action.kind === 'learnMore') {
          void ports.openExternal(CONTAINERS_INTRODUCTION);
          finish({kind: 'learnMore'});
        } else if (action.kind === 'template') {
          finish({kind: 'listed', template: action.template});
        } else if (action.kind === 'custom') {
          void ports
            .templateMetadata(action.value, cancellation)
            .then(result => {
              finish({
                kind: 'custom',
                templateId: action.value,
                ...(result.kind === 'metadata'
                  ? {metadata: result.metadata}
                  : {}),
              });
            });
        }
      });
    },
  );
}

/** The chooser that offers an existing Dockerfile or Compose file, which goes on to the template pick when asked. */
async function chooserPick(
  entries: ReadonlyArray<{entry: string; family: ReuseFamily}>,
  request: TemplatePickRequest,
  ports: TemplatePickPorts,
  cancellation: AbortSignal,
): Promise<TemplateChoice> {
  let chosen: RowAction | undefined;
  const outcome = await shownPick<PickRow, TemplateChoice>(
    () => ports.createQuickPick(),
    cancellation,
    (picker, finish) => {
      const rows = chooserRows(entries, request.storedSlot, ports);
      picker.title = request.title;
      picker.placeholder = text(ports, 'S198');
      picker.items = rows;
      picker.activeItems = rows.slice(0, 1);
      picker.onDidTriggerItemButton(event => {
        const {action} = event.item;
        if (action.kind === 'copyStored') {
          finish({kind: 'openStored', slot: action.slot});
        }
      });
      picker.onDidAccept(() => {
        const [selected] = picker.selectedItems;
        chosen = selected?.action;
        if (chosen?.kind === 'chooseTemplate') {
          finish({kind: 'cancelled'});
        } else if (chosen?.kind === 'learnMore') {
          void ports.openExternal(CONTAINERS_INTRODUCTION);
          finish({kind: 'learnMore'});
        } else if (chosen?.kind === 'copyStored') {
          finish({kind: 'copyStored', slot: chosen.slot});
        } else if (chosen?.kind === 'reuse') {
          const {entry, family} = chosen;
          const wanted = EXISTING_TEMPLATE_IDS[family];
          const existing = request.catalogue.find(
            template => lastPartOf(template) === wanted,
          );
          finish(
            existing === undefined
              ? {
                  kind: 'failed',
                  cause: `the catalogue has no ${wanted} template`,
                }
              : {kind: 'reuse', template: existing, entry, family},
          );
        }
      });
    },
  );
  return chosen?.kind === 'chooseTemplate'
    ? templatePick(request, ports, cancellation)
    : outcome;
}

/**
 * Asks which template the configuration starts from. A folder whose root holds a Dockerfile-family or Compose-family
 * entry is asked first whether to refer to it; the list of templates is flat, or curated when the folder holds a
 * significant file.
 */
export function pickTemplate(
  request: TemplatePickRequest,
  ports: TemplatePickPorts,
  cancellation: AbortSignal,
): Promise<TemplateChoice> {
  const entries = request.reuse ? reuseEntries(request.folder) : [];
  return entries.length === 0 && request.storedSlot === undefined
    ? templatePick(request, ports, cancellation)
    : chooserPick(entries, request, ports, cancellation);
}
