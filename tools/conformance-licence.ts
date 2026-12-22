/**
 * @fileoverview The server licence acceptance a conformance replay gives each slot's profile before its editor starts.
 * The stand-in host's server comes under the server licence terms, so a fresh profile asks for their acceptance on its
 * first connect, and every replayed case starts on a fresh profile. The replay job writes the entry
 * the build's own store records when the user chooses "Accept and Continue" for the terms page the editor's
 * product.json gives, so no copied key or value can drift from the build under test (#3767). The runner puts the entry
 * in the extension's global state, and fails a case at once when a dialog still names the terms page.
 *
 * usage: node tools/conformance-licence.ts <product.json>
 *          prints the runner's global state file, {"entries": {<key>: <value>}, "dialog": <terms page>}
 */
import {readFileSync} from 'node:fs';
import {
  acceptanceKey,
  acceptanceStoreOf,
} from '../packages/lib-server/src/index.ts';
import {
  licenceTermsUrl,
  readProfile,
} from '../packages/lib-product/src/index.ts';
import {isMainModule} from './repository.ts';

/** The runner's global state file: the extension's entries, and the text of the dialog they keep away. */
interface GlobalState {
  entries: Record<string, unknown>;
  dialog: string;
}

/**
 * What the build's store records when the user accepts the server licence terms of the editor whose product.json is
 * `productJsonText`, and the terms page its modal names.
 */
export async function acceptedState(
  productJsonText: string,
): Promise<GlobalState> {
  const reading = readProfile(productJsonText);
  if (reading.kind === 'unreadable') {
    throw new Error(`product.json is unreadable: ${reading.reason}`);
  }
  const {serverLicense, serverLicenseUrl} = reading.profile;
  const termsUrl = licenceTermsUrl(
    serverLicense.length === 0,
    serverLicenseUrl,
  );
  const entries: Record<string, unknown> = {};
  await acceptanceStoreOf({
    get: stateKey => entries[stateKey],
    update: (stateKey, value) => {
      entries[stateKey] = value;
      return Promise.resolve();
    },
  }).accept(acceptanceKey(termsUrl));
  return {entries, dialog: termsUrl};
}

/** The command line. */
export async function main(
  argv: readonly string[],
  write: (text: string) => void,
): Promise<void> {
  const [productJson] = argv;
  if (productJson === undefined || argv.length !== 1) {
    throw new Error('usage: conformance-licence.ts <product.json>');
  }
  write(
    `${JSON.stringify(await acceptedState(readFileSync(productJson, 'utf8')))}\n`,
  );
}

if (isMainModule(import.meta.url)) {
  await main(process.argv.slice(2), text => process.stdout.write(text));
}
