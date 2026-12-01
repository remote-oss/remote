/**
 * @fileoverview The schemas the editor's own JSON support reaches from `devcontainer.json`, as the `json.schemas` user
 * setting gives them to it inline under their URLs, so that a Dev Containers launch downloads none of them: the copies
 * are kept in tests/acceptance/fixtures/devcontainer-schemas.
 */

import {readFileSync} from 'node:fs';
import path from 'node:path';

/** Each schema's URL, as the editor names it or a schema refers to it, and the file that holds its copy. */
export const DEVCONTAINER_SCHEMAS: ReadonlyArray<{url: string; file: string}> =
  [
    {
      url: 'https://raw.githubusercontent.com/devcontainers/spec/main/schemas/devContainer.schema.json',
      file: 'devContainer.schema.json',
    },
    {
      url: 'https://raw.githubusercontent.com/devcontainers/spec/main/schemas/devContainer.base.schema.json',
      file: 'devContainer.base.schema.json',
    },
    {
      url: 'https://raw.githubusercontent.com/microsoft/vscode/main/extensions/configuration-editing/schemas/devContainer.codespaces.schema.json',
      file: 'devContainer.codespaces.schema.json',
    },
    {
      url: 'https://raw.githubusercontent.com/microsoft/vscode/main/extensions/configuration-editing/schemas/devContainer.vscode.schema.json',
      file: 'devContainer.vscode.schema.json',
    },
  ];

/** The folder of the copies under the repository `root`. */
function schemaFolderOf(root: string): string {
  return path.join(
    root,
    'tests',
    'acceptance',
    'fixtures',
    'devcontainer-schemas',
  );
}

/** The `json.schemas` entries that give the editor every schema inline, read from the copies under `root`. */
export function offlineDevcontainerSchemas(
  root: string,
): Array<{url: string; schema: unknown}> {
  return [
    ...DEVCONTAINER_SCHEMAS.map(({url, file}) => ({
      url,
      schema: JSON.parse(
        readFileSync(path.join(schemaFolderOf(root), file), 'utf8'),
      ) as unknown,
    })),
    {
      url: 'vscode://schemas/custom/c3539',
      fileMatch: ['devcontainer.json'],
      schema: {properties: {devPort: {deprecationMessage: 'FILEMATCH-MARKER 3539'}}},
    } as {url: string; schema: unknown},
  ];
}

/** `settings` with the inline schemas added after any `json.schemas` entries of their own. */
export function withOfflineSchemas(
  settings: Readonly<Record<string, unknown>> | undefined,
  root: string,
): Record<string, unknown> {
  const own = settings?.['json.schemas'];
  return {
    ...settings,
    'json.schemas': [
      ...(Array.isArray(own) ? (own as unknown[]) : []),
      ...offlineDevcontainerSchemas(root),
    ],
  };
}
