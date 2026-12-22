import {deepStrictEqual} from 'node:assert';
import path from 'node:path';
import {uploadProblems} from './publish-proof.ts';
import {TemporaryWorkspace} from './temporary-workspace.ts';

/**
 * A stand-in publisher: given `publish <vsix> -r <registry>` after its mode, it uploads as the mode says. `asIs` sends
 * the VSIX's bytes with the token in the Authorization header; the others each get one thing wrong.
 */
const FAKE_PUBLISHER = `
import {readFileSync} from 'node:fs';
const [mode, , vsix, , registry] = process.argv.slice(2);
const bytes = mode === 'otherBytes' ? Buffer.from('other') : readFileSync(vsix);
const query = mode === 'tokenInQuery' ? '?token=' + process.env.OVSX_PAT : '';
const headers = mode === 'tokenInQuery'
  ? {'content-type': 'text/plain'}
  : {'content-type': 'application/octet-stream', authorization: 'Bearer ' + process.env.OVSX_PAT};
await fetch(registry + '/api/version');
if (mode === 'twoUploads') {
  await fetch(registry + '/api/-/publish', {method: 'POST', headers, body: bytes});
}
if (mode !== 'noUpload') {
  await fetch(registry + '/api/-/publish' + query, {method: 'POST', headers, body: bytes});
}
if (mode === 'fails') {
  process.stderr.write('stand-in publisher: refused\\n');
  process.exit(3);
}
`;

describe('publish-proof (#3385)', () => {
  let workspace: TemporaryWorkspace;
  let vsix: string;

  /** The fake publisher's command in `mode`. */
  function publisher(mode: string): string[] {
    return [process.execPath, path.join(workspace.root, 'fake.mjs'), mode];
  }

  beforeEach(() => {
    workspace = new TemporaryWorkspace('publish-proof');
    workspace.write('fake.mjs', FAKE_PUBLISHER);
    workspace.write('remote-x-0.1.0.vsix', 'PK the bytes of a VSIX');
    vsix = path.join(workspace.root, 'remote-x-0.1.0.vsix');
  });

  afterEach(() => {
    workspace.remove();
  });

  it('passes a publisher that uploads the VSIX as it is, as octet-stream, with the token in its Authorization header', async () => {
    deepStrictEqual(await uploadProblems(publisher('asIs'), vsix), []);
  });

  it('names an upload of other bytes, the token in the query without its header, a publisher that fails, and one that uploads none or two', async () => {
    deepStrictEqual(
      [
        await uploadProblems(publisher('otherBytes'), vsix),
        await uploadProblems(publisher('tokenInQuery'), vsix),
        await uploadProblems(publisher('fails'), vsix),
        await uploadProblems(publisher('noUpload'), vsix),
        await uploadProblems(publisher('twoUploads'), vsix),
      ],
      [
        ["the upload's body is not the VSIX's bytes"],
        [
          "the upload's content type is text/plain, not application/octet-stream",
          'the upload does not carry the token in its Authorization header',
          '/api/-/publish carries the token in its query',
        ],
        ['the publisher exited with 3: stand-in publisher: refused'],
        ['the publisher sent 0 uploads, not one'],
        ['the publisher sent 2 uploads, not one'],
      ],
    );
  });
});
