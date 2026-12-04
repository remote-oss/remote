import {deepStrictEqual} from 'node:assert';
import {createRequire} from 'node:module';
import {SshAlgorithms} from '@microsoft/dev-tunnels-ssh';

/** The name of the load step of Node's CommonJS loader, which a row may replace. */
const LOAD_STEP = '_load';

/** Node's CommonJS loader. */
type Loader = Record<
  typeof LOAD_STEP,
  (request: string, ...rest: unknown[]) => unknown
>;

describe("the ssh library's RSA keys in the proxy's bundle", () => {
  it('generates an RSA key pair on the built-in path, with node-rsa out of reach, as the bundle leaves it', async () => {
    const loader = createRequire(import.meta.url)('node:module') as Loader;
    const load = loader[LOAD_STEP];
    const asked: string[] = [];
    loader[LOAD_STEP] = (request, ...rest) => {
      if (request === 'node-rsa') {
        asked.push(request);
        throw new Error('Cannot find module node-rsa');
      }
      return load(request, ...rest);
    };
    try {
      const pair =
        await SshAlgorithms.publicKey.rsaWithSha512?.generateKeyPair(2048);
      deepStrictEqual([pair?.hasPrivateKey, asked], [true, []]);
    } finally {
      loader[LOAD_STEP] = load;
    }
  });
});
