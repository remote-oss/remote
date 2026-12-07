import {deepStrictEqual} from 'node:assert';
import {readFileSync} from 'node:fs';
import path from 'node:path';

interface Property {
  pattern?: string;
  items?: {pattern?: string; oneOf?: Array<{pattern?: string}>};
  description?: string;
}

const SCHEMA = JSON.parse(
  readFileSync(
    path.join(import.meta.dirname, '../../resources/attach-config.schema.json'),
    'utf8',
  ),
) as {properties: Record<string, Property>};

/** Whether the pattern of the property `name` accepts each of `texts`, in the order given. */
function accepts(pattern: string | undefined, texts: string[]): boolean[] {
  const expression = new RegExp(pattern ?? '(?!)', 'u');
  return texts.map(text => expression.test(text));
}

describe('the schema of the attach configuration files (card #3829, F-0602 3.3)', () => {
  it('F-0602 3.3 (c3829-schema-properties): it declares the ten properties of the table, each with its text', () => {
    deepStrictEqual(
      [
        Object.keys(SCHEMA.properties),
        SCHEMA.properties.workspaceFolder?.description,
        SCHEMA.properties.remoteUser?.description,
      ],
      [
        [
          'workspaceFolder',
          'extensions',
          'settings',
          'forwardPorts',
          'portsAttributes',
          'otherPortsAttributes',
          'remoteEnv',
          'remoteUser',
          'userEnvProbe',
          'postAttachCommand',
        ],
        'The path of the workspace folder inside the container.',
        'The user VS Code Server will be started with. The default is the same user as the container.',
      ],
    );
  });

  it('F-0602 AC-38, AC-16 (c3829-schema-extensions): an extensions entry must start with a letter or digit, so a leading minus is a schema warning, and an @version suffix is allowed', () => {
    deepStrictEqual(
      accepts(SCHEMA.properties.extensions?.items?.pattern, [
        'ms-vscode.hexeditor',
        'ms-vscode.hexeditor@1.11.1',
        'a.b@1.0.0-rc.1',
        '-ms-vscode.hexeditor',
        'ms-vscode.hexeditor@1.11',
        'nopublisher',
      ]),
      [true, true, true, false, false, false],
    );
  });

  it('F-0602 3.3 (c3829-schema-ports): a forwardPorts string is host:port', () => {
    deepStrictEqual(
      accepts(SCHEMA.properties.forwardPorts?.items?.oneOf?.[1]?.pattern, [
        'localhost:8123',
        'db:5432',
        '8123',
        'local host:1',
      ]),
      [true, true, false, false],
    );
  });
});
