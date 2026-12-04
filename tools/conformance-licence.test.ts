import {deepStrictEqual} from 'node:assert';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  acceptanceStoreOf,
  classifyServerLicence,
  ensureAccepted,
} from '../packages/lib-server/src/index.ts';
import {licenceTermsUrl} from '../packages/lib-product/src/index.ts';
import {packageIdentity, replayWorkflow} from './conformance-files.ts';
import {acceptedState, main} from './conformance-licence.ts';
import {messageOf} from './repository.ts';

/** An editor's product.json that lists licence lines and names its own terms page. */
const LICENSED = JSON.stringify({
  applicationName: 'code',
  serverLicense: ['The server licence.'],
  serverLicenseUrl: 'https://example.com/server-terms',
});

const silent: Parameters<typeof ensureAccepted>[3] = {
  scope: [],
  trace: () => undefined,
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => silent,
};

/**
 * What the build's gate writes, and the page its modal names, when the user chooses "Accept and Continue" for a server
 * the replay's stand-in host serves, on the editor whose product.json is `productJsonText`.
 */
async function acceptedByTheGate(
  productJsonText: string,
): Promise<{entries: Record<string, unknown>; dialog: string | undefined}> {
  const profile = JSON.parse(productJsonText) as {
    serverLicense: string[];
    serverLicenseUrl: string;
  };
  const entries: Record<string, unknown> = {};
  let dialog: string | undefined;
  const serverLicenseEmpty = profile.serverLicense.length === 0;
  await ensureAccepted(
    classifyServerLicence(
      {
        step: 'override',
        downloadUrl: 'http://127.0.0.1:28473/server/commit/archive',
        serverLicenseEmpty,
        updateUrl: '',
      },
      {serverLicenseEmpty, serverLicenseUrl: profile.serverLicenseUrl},
    ),
    acceptanceStoreOf({
      get: stateKey => entries[stateKey],
      update: (stateKey, value) => {
        entries[stateKey] = value;
        return Promise.resolve();
      },
    }),
    {
      askUser: termsUrl => {
        dialog = termsUrl;
        return Promise.resolve('accept');
      },
    },
    silent,
    new AbortController().signal,
  );
  return {entries, dialog};
}

describe('conformance-licence: the licence acceptance a replay gives each slot (#3767)', () => {
  it("#3767: the entry is the one the build's gate stores on Accept and Continue for the same product.json, and the dialog is the page its modal names", async () => {
    deepStrictEqual(
      await acceptedState(LICENSED),
      await acceptedByTheGate(LICENSED),
    );
  });

  it("#3767: a product.json without licence lines gets the product table's page, not its own link", async () => {
    const unlisted = JSON.stringify({
      serverLicense: [],
      serverLicenseUrl: 'https://example.com/server-terms',
    });
    deepStrictEqual(
      (await acceptedState(unlisted)).dialog,
      licenceTermsUrl(true, ''),
    );
  });

  it('#3767: an unreadable product.json is refused, never given a default entry', async () => {
    const refusals = await Promise.all(
      ['{"serverLicense": 3}', 'not json'].map(text =>
        acceptedState(text).then(
          () => 'no refusal',
          (error: unknown) => messageOf(error),
        ),
      ),
    );
    deepStrictEqual(
      [refusals[0], refusals[1]?.startsWith('product.json is unreadable: ')],
      [
        'product.json is unreadable: serverLicense is not a list of strings',
        true,
      ],
    );
  });

  it('#3767: the command line prints the file for one product.json and refuses anything else', async () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'conformance-licence-'));
    try {
      const productJson = path.join(folder, 'product.json');
      writeFileSync(productJson, LICENSED);
      const printed: string[] = [];
      await main([productJson], text => printed.push(text));
      const refusals = await Promise.all(
        [[], [productJson, productJson]].map(argv =>
          main(argv, () => undefined).then(
            () => 'no refusal',
            (error: unknown) => messageOf(error),
          ),
        ),
      );
      const usage = 'usage: conformance-licence.ts <product.json>';
      deepStrictEqual(
        {printed, refusals},
        {
          printed: [`${JSON.stringify(await acceptedState(LICENSED))}\n`],
          refusals: [usage, usage],
        },
      );
    } finally {
      rmSync(folder, {recursive: true, force: true});
    }
  });

  it("#3767, #3785: each package's identity file names as its global state the variable the replay job sets from this tool's output", () => {
    const workflow = replayWorkflow();
    const written =
      /node tools\/conformance-licence\.ts "[^"]+" > "\$file"\n\s+cat "\$file"\n\s+echo "(?<variable>[A-Z_]+)=\$file" >> "\$GITHUB_ENV"/u.exec(
        workflow,
      )?.groups?.variable;
    deepStrictEqual(
      ['remote-containers', 'remote-ssh'].map(
        name =>
          (
            packageIdentity(name) as {
              reimplementation: {global_state: string};
            }
          ).reimplementation.global_state,
      ),
      [written, written],
    );
  });
});
