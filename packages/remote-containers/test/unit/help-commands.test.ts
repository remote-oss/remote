import {deepStrictEqual} from 'node:assert';
import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {
  HELP_ADDRESSES,
  HELP_TEMPLATES,
  type HelpPorts,
  helpHandlersOf,
} from '../../src/help/help-commands.ts';

/** The id of the extension the ports speak for. */
const EXTENSION_ID = 'remote-oss.remote-containers';

/** What a recording port recorded. */
interface Asked {
  external: string[];
  commands: Array<[string, ...unknown[]]>;
  logLines: string[];
}

/** A fresh recording port, what it recorded, and the way to make the issue reporter reject. */
function portsOf(failReporter = false): {ports: HelpPorts; asked: Asked} {
  const asked: Asked = {external: [], commands: [], logLines: []};
  const ports: HelpPorts = {
    openExternal: address => {
      asked.external.push(address);
      return Promise.resolve();
    },
    executeCommand: (command, ...commandArguments) => {
      asked.commands.push([command, ...commandArguments]);
      return failReporter
        ? Promise.reject(new Error('the command is not registered'))
        : Promise.resolve();
    },
    extensionId: EXTENSION_ID,
    logger: {error: message => asked.logLines.push(message)},
    translate: template => template,
  };
  return {ports, asked};
}

/** Runs one handler of a fresh set and returns the recording, settled. */
function runHandler(
  name: 'getHelp' | 'getStarted' | 'reportIssue' | 'provideFeedback',
  failReporter = false,
): Promise<{ports: HelpPorts; asked: Asked}> {
  const found = portsOf(failReporter);
  const handler = helpHandlersOf(found.ports)[name];
  return Promise.resolve(handler.execute()).then(() => found);
}

describe('the help commands', () => {
  it('Help opens the documentation address', async () => {
    const {asked} = await runHandler('getHelp');
    deepStrictEqual(asked.external, [HELP_ADDRESSES.documentation]);
  });

  it('Get Started opens the getting-started address', async () => {
    const {asked} = await runHandler('getStarted');
    deepStrictEqual(asked.external, [HELP_ADDRESSES.getStarted]);
  });

  it('Provide Feedback opens the feedback address', async () => {
    const {asked} = await runHandler('provideFeedback');
    deepStrictEqual(asked.external, [HELP_ADDRESSES.feedback]);
  });

  it('Report Issue opens the issue reporter for the extension, with the issue body it names', async () => {
    const {asked} = await runHandler('reportIssue');
    deepStrictEqual(asked.commands, [
      [
        'workbench.action.openIssueReporter',
        {
          extensionId: EXTENSION_ID,
          issueBody: HELP_TEMPLATES.S188,
        },
      ],
    ]);
  });

  it('opens the address again each time it runs, and asks nothing else', async () => {
    const {ports, asked} = portsOf();
    const handlers = helpHandlersOf(ports);
    await handlers.getHelp.execute();
    await handlers.getHelp.execute();
    deepStrictEqual(
      [asked.external, asked.commands, asked.logLines],
      [[HELP_ADDRESSES.documentation, HELP_ADDRESSES.documentation], [], []],
    );
  });

  it("the issue reporter's rejection is logged once, and nothing is shown", async () => {
    const {asked} = await runHandler('reportIssue', true);
    deepStrictEqual(
      [asked.external, asked.logLines],
      [
        [],
        [
          'the editor cannot open the issue reporter, so the issue body went nowhere',
        ],
      ],
    );
  });
});

/** The part of the manifest the rows read. */
interface HelpContribution {
  readonly contributes: {
    readonly commands: Array<{command: string}>;
    readonly menus: {
      readonly commandPalette: Array<{command: string; when?: string}>;
    };
    readonly remoteHelp: Record<string, unknown>;
  };
  readonly enabledApiProposals: string[];
}

const PACKAGE = path.join(import.meta.dirname, '..', '..');
const REPOSITORY = path.join(PACKAGE, '..', '..');

/** The package's manifest, as the rows read it. */
function manifestOf(): HelpContribution {
  return JSON.parse(
    readFileSync(path.join(PACKAGE, 'package.json'), 'utf8'),
  ) as HelpContribution;
}

/** The file or folder of this repository that an address on its web host names. */
function pageOf(address: string): string {
  const [, page] = /\/(?:blob|tree)\/main\/(.+)$/.exec(address) ?? [];
  return path.join(REPOSITORY, page ?? '');
}

describe('the remote help of the manifest', () => {
  it("F-0105 AC-26: the three fields are absolute https URLs of this repository's own, no reportIssue or feedback field, and contribRemoteHelp is declared", () => {
    const manifest = manifestOf();
    const help = manifest.contributes.remoteHelp;
    const addresses = [help.documentation, help.getStarted, help.issues];
    deepStrictEqual(
      [
        Object.keys(help).sort(),
        help.remoteName,
        addresses.every(
          address =>
            typeof address === 'string' &&
            address.startsWith('https://github.com/remote-oss/remote'),
        ),
        manifest.enabledApiProposals.includes('contribRemoteHelp'),
      ],
      [
        ['documentation', 'getStarted', 'issues', 'remoteName'],
        [
          'dev-container',
          'attached-container',
          'exec',
          'k8s-container',
          'apple-container',
        ],
        true,
        true,
      ],
    );
  });

  it('the addresses name pages that exist in this repository: the guide folder and its README', () => {
    const help = manifestOf().contributes.remoteHelp;
    deepStrictEqual(
      [
        existsSync(path.join(pageOf(String(help.documentation)), 'README.md')),
        existsSync(pageOf(String(help.getStarted))),
      ],
      [true, true],
    );
  });

  it('the palette offers Get Started and Provide Feedback where the clauses say, and lists neither Help nor Report Issue', () => {
    const palette = manifestOf().contributes.menus.commandPalette;
    function whenOf(command: string): string | undefined {
      return palette.find(entry => entry.command === command)?.when;
    }
    deepStrictEqual(
      [
        whenOf('remote-containers.getStarted'),
        whenOf('remote-containers.provideFeedback'),
        whenOf('remote-containers.getHelp'),
        whenOf('remote-containers.reportIssue'),
      ],
      [
        "(remoteName == '' && !virtualWorkspace) && !remote-containers:standingDown || remoteName == wsl && !remote-containers:standingDown || remoteName == ssh-remote && !remote-containers:standingDown || remoteName == tunnel && !remote-containers:standingDown",
        'remoteName == dev-container && !remote-containers:standingDown || remoteName == attached-container && !remote-containers:standingDown || remoteName == exec && !remote-containers:standingDown || remoteName == k8s-container && !remote-containers:standingDown || remoteName == apple-container && !remote-containers:standingDown',
        undefined,
        undefined,
      ],
    );
  });
});
