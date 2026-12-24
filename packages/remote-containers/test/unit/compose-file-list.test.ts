import {deepStrictEqual} from 'node:assert';
import {
  composeFileEnvironmentOf,
  type ComposeFileSources,
} from '../../src/compose/compose-file-list.ts';

/** The sources of a row: the `.env` text, the process environment and the delimiter, none unless given. */
function sourcesOf(parts: Partial<ComposeFileSources>): ComposeFileSources {
  return {processEnvironment: {}, envText: undefined, delimiter: ':', ...parts};
}

describe('the COMPOSE_FILE list split on COMPOSE_PATH_SEPARATOR (F-0413 6.4a, card #5999)', () => {
  it('F-0413 6.4a (c5999-env): a .env that sets the list and the separator gives the list re-joined with the platform’s delimiter, `:` on Linux and `;` on Windows', () => {
    const envText = 'COMPOSE_FILE=a.yml,b.yml\nCOMPOSE_PATH_SEPARATOR=,\n';
    deepStrictEqual(
      [
        composeFileEnvironmentOf(sourcesOf({envText, delimiter: ':'})),
        composeFileEnvironmentOf(sourcesOf({envText, delimiter: ';'})),
      ],
      [{COMPOSE_FILE: 'a.yml:b.yml'}, {COMPOSE_FILE: 'a.yml;b.yml'}],
    );
  });

  it('F-0413 6.4a (c5999-process): the process environment that sets both gives the same', () => {
    deepStrictEqual(
      composeFileEnvironmentOf(
        sourcesOf({
          processEnvironment: {
            COMPOSE_FILE: 'a.yml,b.yml',
            COMPOSE_PATH_SEPARATOR: ',',
          },
        }),
      ),
      {COMPOSE_FILE: 'a.yml:b.yml'},
    );
  });

  it('F-0413 6.4a (c5999-precedence): the process environment’s list and its separator each win over the .env’s', () => {
    const envText =
      'COMPOSE_FILE=env.yml,env2.yml+env3.yml\nCOMPOSE_PATH_SEPARATOR=,\n';
    deepStrictEqual(
      [
        composeFileEnvironmentOf(
          sourcesOf({
            envText,
            processEnvironment: {COMPOSE_FILE: 'p.yml,p2.yml'},
          }),
        ),
        composeFileEnvironmentOf(
          sourcesOf({
            envText,
            processEnvironment: {COMPOSE_PATH_SEPARATOR: '+'},
          }),
        ),
      ],
      [
        {COMPOSE_FILE: 'p.yml:p2.yml'},
        {COMPOSE_FILE: 'env.yml,env2.yml:env3.yml'},
      ],
    );
  });

  it('F-0413 6.4a (c5999-mixed): the list from the .env and the separator from the process environment', () => {
    deepStrictEqual(
      composeFileEnvironmentOf(
        sourcesOf({
          envText: 'COMPOSE_FILE=a.yml|b.yml\n',
          processEnvironment: {COMPOSE_PATH_SEPARATOR: '|'},
        }),
      ),
      {COMPOSE_FILE: 'a.yml:b.yml'},
    );
  });

  it('F-0413 6.4a (c5999-none): no separator, no list, an empty value or nothing at all gives nothing, so the CLI reads what it reads today', () => {
    deepStrictEqual(
      [
        composeFileEnvironmentOf(
          sourcesOf({envText: 'COMPOSE_FILE=a.yml:b.yml\n'}),
        ),
        composeFileEnvironmentOf(
          sourcesOf({envText: 'COMPOSE_PATH_SEPARATOR=,\n'}),
        ),
        composeFileEnvironmentOf(
          sourcesOf({
            envText: 'COMPOSE_FILE=\nCOMPOSE_PATH_SEPARATOR=,\n',
            processEnvironment: {COMPOSE_FILE: ''},
          }),
        ),
        composeFileEnvironmentOf(
          sourcesOf({envText: 'COMPOSE_FILE=a.yml\nCOMPOSE_PATH_SEPARATOR=\n'}),
        ),
        composeFileEnvironmentOf(
          sourcesOf({envText: 'COMPOSE_FILE=   \nCOMPOSE_PATH_SEPARATOR=,\n'}),
        ),
        composeFileEnvironmentOf(
          sourcesOf({
            envText: 'COMPOSE_FILE=a.yml\nCOMPOSE_PATH_SEPARATOR=   \n',
          }),
        ),
        composeFileEnvironmentOf(sourcesOf({})),
      ],
      [{}, {}, {}, {}, {}, {}, {}],
    );
  });

  it('F-0413 6.4a (c5999-form): the .env is read as the CLI reads it: the first line that sets the name, trimmed, with a carriage return and empty entries dropped', () => {
    deepStrictEqual(
      composeFileEnvironmentOf(
        sourcesOf({
          envText:
            '# note\r\nCOMPOSE_FILE=a.yml,,b.yml,\r\nCOMPOSE_FILE=other.yml\r\nCOMPOSE_PATH_SEPARATOR=,  \r\n',
        }),
      ),
      {COMPOSE_FILE: 'a.yml:b.yml'},
    );
  });

  it('F-0413 6.4a (c5999-quoted): one matching pair of single or double quotes around the .env’s list and separator is removed', () => {
    deepStrictEqual(
      [
        composeFileEnvironmentOf(
          sourcesOf({
            envText: 'COMPOSE_FILE="a.yml,b.yml"\nCOMPOSE_PATH_SEPARATOR=,\n',
          }),
        ),
        composeFileEnvironmentOf(
          sourcesOf({
            envText: "COMPOSE_FILE='a.yml|b.yml'\nCOMPOSE_PATH_SEPARATOR='|'\n",
          }),
        ),
      ],
      [{COMPOSE_FILE: 'a.yml:b.yml'}, {COMPOSE_FILE: 'a.yml:b.yml'}],
    );
  });

  it('F-0413 6.4a (c5999-quoted-alone): a quoted list with no separator is passed with its quotes removed, and an unquoted one from the process environment is not', () => {
    deepStrictEqual(
      [
        composeFileEnvironmentOf(
          sourcesOf({envText: 'COMPOSE_FILE="a.yml:b.yml"\n'}),
        ),
        composeFileEnvironmentOf(
          sourcesOf({
            envText: "COMPOSE_FILE='a.yml;b.yml'\n",
            delimiter: ';',
          }),
        ),
        composeFileEnvironmentOf(
          sourcesOf({processEnvironment: {COMPOSE_FILE: 'a.yml:b.yml'}}),
        ),
      ],
      [{COMPOSE_FILE: 'a.yml:b.yml'}, {COMPOSE_FILE: 'a.yml;b.yml'}, {}],
    );
  });

  it('F-0413 6.4a (c5999-quoted-edges): an unmatched or unterminated quote, an empty quoted value, and a double-quoted value with a backslash or a dollar sign give nothing', () => {
    const edges = [
      'COMPOSE_FILE="a.yml,b.yml\nCOMPOSE_PATH_SEPARATOR=,\n',
      'COMPOSE_FILE=\'a.yml,b.yml"\nCOMPOSE_PATH_SEPARATOR=,\n',
      'COMPOSE_FILE=a.yml,b.yml"\nCOMPOSE_PATH_SEPARATOR=,\n',
      'COMPOSE_FILE=""\nCOMPOSE_PATH_SEPARATOR=,\n',
      'COMPOSE_FILE="a.yml,b\\c.yml"\nCOMPOSE_PATH_SEPARATOR=,\n',
      'COMPOSE_FILE="a.yml,$B.yml"\nCOMPOSE_PATH_SEPARATOR=,\n',
      'COMPOSE_FILE="a.yml,b.yml"\nCOMPOSE_PATH_SEPARATOR=",\n',
    ];
    deepStrictEqual(
      edges.map(envText => composeFileEnvironmentOf(sourcesOf({envText}))),
      edges.map(() => ({})),
    );
  });

  it('F-0413 6.4a (c5999-single-quoted-escapes): a single-quoted value with a backslash or a dollar sign is read as written', () => {
    deepStrictEqual(
      composeFileEnvironmentOf(
        sourcesOf({
          envText: "COMPOSE_FILE='a.yml,$b.yml'\nCOMPOSE_PATH_SEPARATOR=,\n",
        }),
      ),
      {COMPOSE_FILE: 'a.yml:$b.yml'},
    );
  });

  it('F-0413 6.4a (c5999-same): a list the CLI reads the same way, one that already uses the delimiter, gives nothing', () => {
    deepStrictEqual(
      composeFileEnvironmentOf(
        sourcesOf({
          envText: 'COMPOSE_FILE=a.yml:b.yml\nCOMPOSE_PATH_SEPARATOR=:\n',
        }),
      ),
      {},
    );
  });

  it('F-0413 6.4a (c5999-delimiter-in-entry): a file name that holds the delimiter gives nothing, since the CLI would split it', () => {
    deepStrictEqual(
      composeFileEnvironmentOf(
        sourcesOf({
          envText: 'COMPOSE_FILE=a:b.yml,c.yml\nCOMPOSE_PATH_SEPARATOR=,\n',
        }),
      ),
      {},
    );
  });
});
