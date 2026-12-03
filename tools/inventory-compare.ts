/**
 * @fileoverview inventory-compare: what a package's fidelity found reads of its manifest and of its stripped identifier
 * inventory (tools/inventory-fixture.ts), laid side by side: every setting by key with its schema fields and description,
 * every command by id with its title, category, enablement and icon, every menu entry and the remote help. The found is
 * `deepStrictEqual(actual, expected)` over what this gives, so a difference is named by the assertion's diff.
 */

/** A setting of the inventory fixture, the fields the fidelity found compares. */
interface InventorySetting {
  key: string;
  declared?: boolean;
  type: string | string[];
  default?: unknown;
  scope?: string;
  descriptionForm?: string;
  enum?: unknown[];
  enumDescriptions?: string[];
  minimum?: number;
  maximum?: number;
  pattern?: string;
  tags?: string[];
  items?: Record<string, unknown> | string;
  /** Whether the setting is our own decision: the inventory then names only its kind, default, scope and deprecation. */
  invented?: boolean;
  additionalProperties?: Record<string, unknown>;
  deprecationMessage?: string;
  markdownDeprecationMessage?: string;
  description: string;
}

/** A command of the inventory fixture. */
interface InventoryCommand {
  id: string;
  title: string;
  category: string;
  enablement?: string | null;
  icon?: string;
}

/** The inventory fixture the fidelity found compares with. */
export interface InventoryFixture {
  settings: InventorySetting[];
  commands: InventoryCommand[];
  menus: Array<{menu: string; command: string; group?: string; when: string}>;
  remoteHelp: Record<string, unknown>;
}

/** The part of a manifest's `contributes` the found reads. */
export interface Contributions {
  commands?: Array<Record<string, unknown>>;
  configuration?: {properties?: Record<string, Record<string, unknown>>};
  menus?: Record<string, Array<Record<string, unknown>>>;
  remoteHelp?: Record<string, unknown>;
}

/** The name inside a `%name%` reference, or null when the value is not a key. */
export function nlsKey(value: unknown): string | null {
  return /^%[\w.]+%$/.test(String(value)) ? String(value).slice(1, -1) : null;
}

/** The English text of a manifest string: the table's text of a `%key%` reference, or the string itself. */
function englishText(
  strings: Record<string, unknown>,
  value: unknown,
): unknown {
  const key = nlsKey(value);
  return key === null ? value : strings[key];
}

/** The fields of a setting schema the fidelity found compares, with a single-element type array unwrapped. */
function settingFields(
  strings: Record<string, unknown>,
  value: Record<string, unknown>,
  typeArray?: string[],
): Record<string, unknown> {
  return {
    type:
      typeArray !== undefined
        ? typeArray.length === 1
          ? typeArray[0]
          : typeArray
        : value.type,
    default: value.default,
    scope: value.scope,
    enum: value.enum,
    enumDescriptions: value.enumDescriptions,
    minimum: value.minimum,
    maximum: value.maximum,
    pattern: value.pattern,
    tags: value.tags,
    items: value.items,
    additionalProperties: value.additionalProperties,
    deprecationMessage: englishText(strings, value.deprecationMessage),
    markdownDeprecationMessage: englishText(
      strings,
      value.markdownDeprecationMessage,
    ),
  };
}

/** The keys an invented setting is compared by: our own decision fixes the rest of its schema. */
const INVENTED_FIELDS = [
  'type',
  'default',
  'scope',
  'deprecationMessage',
  'markdownDeprecationMessage',
] as const;

/** `fields` whole, or for an invented setting only the keys of INVENTED_FIELDS. */
function comparedFields(
  fields: Record<string, unknown>,
  invented: boolean,
): Record<string, unknown> {
  return invented
    ? Object.fromEntries(INVENTED_FIELDS.map(name => [name, fields[name]]))
    : fields;
}

/** Which field holds a setting's description text. */
function descriptionForm(schema: Record<string, unknown>): string {
  return schema.markdownDescription !== undefined
    ? 'markdownDescription'
    : 'description';
}

/** The order two menu entries are compared in: by menu, command, group and clause, since the order of a menu's array carries no meaning. */
function byMenuEntry(
  left: {menu: string; command: string; group?: unknown; when?: unknown},
  right: {menu: string; command: string; group?: unknown; when?: unknown},
): number {
  function key(entry: typeof left): string {
    return JSON.stringify([entry.menu, entry.command, entry.group, entry.when]);
  }
  return key(left).localeCompare(key(right));
}

/**
 * The manifest of a package, as `contributes` and its English strings, against the inventory: `actual` is what the
 * manifest says of each declared setting, command, menu entry and the remote help, and `expected` what the inventory
 * says of them.
 */
export function inventoryFidelity(options: {
  contributes: Contributions;
  strings: Record<string, unknown>;
  inventory: InventoryFixture;
}): {actual: unknown; expected: unknown} {
  const {contributes, strings, inventory} = options;
  const properties = contributes.configuration?.properties ?? {};
  const declared = inventory.settings.filter(
    setting => setting.declared !== false,
  );
  const menuEntries = Object.entries(contributes.menus ?? {}).flatMap(
    ([menu, entries]) =>
      entries.map(entry => ({menu, command: String(entry.command), entry})),
  );
  return {
    actual: {
      settings: declared.map(found => {
        const schema = properties[found.key] ?? {};
        const descriptionKey = nlsKey(schema[descriptionForm(schema)]);
        return {
          key: found.key,
          fields: comparedFields(
            settingFields(strings, schema, found.type as string[]),
            found.invented === true,
          ),
          form: descriptionForm(schema),
          formIsKey: descriptionKey !== null,
          nlsValue: descriptionKey === null ? null : strings[descriptionKey],
        };
      }),
      commands: inventory.commands.map(found => {
        const entry = (contributes.commands ?? []).find(
          command => String(command.command) === found.id,
        );
        const titleKey = String(entry?.title).replace(/^%|%$/g, '');
        const title = strings[titleKey];
        return {
          id: found.id,
          title: typeof title === 'string' ? title : '',
          category: String(englishText(strings, entry?.category)),
          enablement: entry?.enablement ?? null,
          icon: entry?.icon ?? null,
        };
      }),
      menus: menuEntries
        .map(found => ({
          menu: found.menu,
          command: found.command,
          group: found.entry.group,
          when: found.entry.when,
        }))
        .sort(byMenuEntry),
      remoteHelp: contributes.remoteHelp,
    },
    expected: {
      settings: declared.map(found => ({
        key: found.key,
        fields: comparedFields(
          settingFields(
            strings,
            found as unknown as Record<string, unknown>,
            found.type as string[],
          ),
          found.invented === true,
        ),
        form:
          found.descriptionForm === 'markdownDescription'
            ? 'markdownDescription'
            : 'description',
        formIsKey: true,
        nlsValue: found.description,
      })),
      commands: inventory.commands.map(found => ({
        id: found.id,
        title: found.title,
        category: found.category,
        enablement: found.enablement ?? null,
        icon: found.icon ?? null,
      })),
      menus: inventory.menus
        .map(found => ({
          menu: found.menu,
          command: found.command,
          group: found.group,
          when: found.when,
        }))
        .sort(byMenuEntry),
      remoteHelp: inventory.remoteHelp,
    },
  };
}
