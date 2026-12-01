import {deepStrictEqual} from 'node:assert';
import {
  DEVCONTAINER_SCHEMAS,
  offlineDevcontainerSchemas,
  withOfflineSchemas,
} from './devcontainer-schemas.ts';
import {REPOSITORY_ROOT} from './repository.ts';

/** Every `$ref` in `value` that names another document, resolved against `base`. */
function documentRefs(value: unknown, base: string): string[] {
  if (Array.isArray(value)) {
    return value.flatMap(each => documentRefs(each, base));
  }
  if (typeof value !== 'object' || value === null) {
    return [];
  }
  return Object.entries(value).flatMap(([key, member]) =>
    key === '$ref' && typeof member === 'string' && !member.startsWith('#')
      ? [new URL(member.split('#')[0] ?? '', base).href]
      : documentRefs(member, base),
  );
}

describe('the editor’s devcontainer.json schemas, inline (card #3539)', () => {
  it('#3539: every copy is read as a schema object under its URL', () => {
    deepStrictEqual(
      offlineDevcontainerSchemas(REPOSITORY_ROOT).map(({url, schema}) => [
        url,
        typeof schema === 'object' && schema !== null,
      ]),
      DEVCONTAINER_SCHEMAS.map(({url}) => [url, true]),
    );
  });

  it('#3539: every network document a schema refers to is one of the copies, so the editor downloads none', () => {
    const urls = DEVCONTAINER_SCHEMAS.map(({url}) => url);
    deepStrictEqual(
      offlineDevcontainerSchemas(REPOSITORY_ROOT)
        .flatMap(({url, schema}) => documentRefs(schema, url))
        .filter(ref => /^https?:/u.test(ref) && !urls.includes(ref)),
      [],
    );
  });

  it('#3539: a launch’s own json.schemas entries come first, and settings without any get the copies alone', () => {
    const own = {fileMatch: ['own.json'], url: 'https://example.invalid/own'};
    const added = withOfflineSchemas(
      {'json.schemas': [own], other: 1},
      REPOSITORY_ROOT,
    );
    deepStrictEqual(
      [
        added.other,
        (added['json.schemas'] as unknown[])[0],
        (added['json.schemas'] as unknown[]).length,
        (
          withOfflineSchemas(undefined, REPOSITORY_ROOT)[
            'json.schemas'
          ] as unknown[]
        ).length,
        (
          withOfflineSchemas({'json.schemas': 'not a list'}, REPOSITORY_ROOT)[
            'json.schemas'
          ] as unknown[]
        ).length,
      ],
      [1, own, 5, 4, 4],
    );
  });
});
