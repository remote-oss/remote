import {deepStrictEqual} from 'node:assert';
import {
  BASE_PLACEHOLDERS,
  expand,
  type PlaceholderValues,
} from '../../src/index.ts';

const VALUES: PlaceholderValues = {
  operatingSystem: 'linux',
  architecture: 'x64',
  commit: 'c0ffee',
  quality: 'stable',
  version: '1.2.3',
  release: '',
  applicationName: 'fixture-editor',
};

describe('expand (F-3902 rule 3)', () => {
  it('expands all six placeholders', () => {
    deepStrictEqual(
      expand(
        'https://host.invalid/${os}/${arch}/${commit}/${quality}/${version}${release}',
        VALUES,
        BASE_PLACEHOLDERS,
      ),
      {
        kind: 'url',
        address: 'https://host.invalid/linux/x64/c0ffee/stable/1.2.3',
      },
    );
  });

  it('expands applicationName only where it is allowed', () => {
    deepStrictEqual(
      expand(
        'https://host.invalid/${applicationName}',
        VALUES,
        BASE_PLACEHOLDERS,
      ),
      {kind: 'unknownPlaceholder', name: 'applicationName'},
    );
  });

  it('expands applicationName when the names allow it', () => {
    deepStrictEqual(
      expand('https://host.invalid/${applicationName}', VALUES, [
        ...BASE_PLACEHOLDERS,
        'applicationName',
      ]),
      {kind: 'url', address: 'https://host.invalid/fixture-editor'},
    );
  });

  it('names an unknown placeholder', () => {
    deepStrictEqual(
      expand('https://host.invalid/${platform}', VALUES, BASE_PLACEHOLDERS),
      {kind: 'unknownPlaceholder', name: 'platform'},
    );
  });

  it('rejects a result that is not an http or https URL', () => {
    deepStrictEqual(
      expand('ftp://host.invalid/${os}', VALUES, BASE_PLACEHOLDERS),
      {
        kind: 'notHttpUrl',
        value: 'ftp://host.invalid/linux',
      },
    );
  });

  it('rejects a result that is not an absolute URL', () => {
    deepStrictEqual(expand('server.tar.gz', VALUES, BASE_PLACEHOLDERS), {
      kind: 'notHttpUrl',
      value: 'server.tar.gz',
    });
  });

  it('uses a value without placeholders as one URL for every host', () => {
    deepStrictEqual(expand('https://host.invalid/server.tar.gz', VALUES, []), {
      kind: 'url',
      address: 'https://host.invalid/server.tar.gz',
    });
  });
});

describe('expand with the noValue option (F-7902 rule 3)', () => {
  const OPTIONS = {noValue: true} as const;

  it('gives noValue for an empty quality, and the same for an empty version or commit', () => {
    deepStrictEqual(
      [
        expand(
          'https://host.invalid/${quality}/x',
          {...VALUES, quality: ''},
          BASE_PLACEHOLDERS,
          OPTIONS,
        ),
        expand(
          'https://host.invalid/${version}/x',
          {...VALUES, version: ''},
          BASE_PLACEHOLDERS,
          OPTIONS,
        ),
        expand(
          'https://host.invalid/${commit}/x',
          {...VALUES, commit: ''},
          BASE_PLACEHOLDERS,
          OPTIONS,
        ),
      ],
      [
        {kind: 'noValue', name: 'quality'},
        {kind: 'noValue', name: 'version'},
        {kind: 'noValue', name: 'commit'},
      ],
    );
  });

  it('names the first empty placeholder in template order', () => {
    deepStrictEqual(
      expand(
        'https://host.invalid/${version}/${quality}/x',
        {...VALUES, quality: '', version: ''},
        BASE_PLACEHOLDERS,
        OPTIONS,
      ),
      {kind: 'noValue', name: 'version'},
    );
  });

  it('leaves an empty release expanded to the empty string', () => {
    deepStrictEqual(
      expand(
        'https://host.invalid/${release}x',
        VALUES,
        BASE_PLACEHOLDERS,
        OPTIONS,
      ),
      {kind: 'url', address: 'https://host.invalid/x'},
    );
  });

  it('prefers an unknown placeholder over an empty value', () => {
    deepStrictEqual(
      expand(
        'https://host.invalid/${platform}/${quality}',
        {...VALUES, quality: ''},
        BASE_PLACEHOLDERS,
        OPTIONS,
      ),
      {kind: 'unknownPlaceholder', name: 'platform'},
    );
  });

  it('prefers noValue over a result that is not an http or https URL', () => {
    deepStrictEqual(
      expand(
        'ftp://host.invalid/${quality}',
        {...VALUES, quality: ''},
        BASE_PLACEHOLDERS,
        OPTIONS,
      ),
      {kind: 'noValue', name: 'quality'},
    );
  });

  it('gives one URL for a template without placeholders', () => {
    deepStrictEqual(expand('https://host.invalid/x', VALUES, [], OPTIONS), {
      kind: 'url',
      address: 'https://host.invalid/x',
    });
  });

  it('without the option, an empty value gives a URL with an empty segment', () => {
    deepStrictEqual(
      expand(
        'https://host.invalid/${quality}/x',
        {...VALUES, quality: ''},
        BASE_PLACEHOLDERS,
      ),
      {kind: 'url', address: 'https://host.invalid//x'},
    );
  });
});
