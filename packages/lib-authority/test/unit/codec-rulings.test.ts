import {readFileSync, readdirSync} from 'node:fs';
import {deepStrictEqual, strictEqual} from 'node:assert';
import path from 'node:path';
import {
  containerCodec,
  decodeAuthority,
  encodeAuthority,
  sshRemoteCodec,
  wslCodec,
} from '../../src/index.ts';
import type {DecodedTarget} from '../../src/index.ts';
import {wslCodecOf} from '../../src/codecs/wsl.ts';

/** The lower-case hex of a text, as the JSON form of a host is written. */
function hexOf(text: string): string {
  return Buffer.from(text, 'utf-8').toString('hex');
}

/** The refusal reason a decode earns, naming it instead of the shape. */
function reasonOf(
  outcome: {malformed: {reason: string}} | {target: unknown},
): string | undefined {
  return 'malformed' in outcome ? outcome.malformed.reason : undefined;
}

/** The target an authority decodes to; the test table's rows all decode. */
function targetOf(authority: string): DecodedTarget {
  const outcome = decodeAuthority(authority);
  if ('malformed' in outcome) {
    throw new Error(
      `expected ${authority} to decode, got ${outcome.malformed.reason}`,
    );
  }
  return outcome;
}

describe('codec rulings (card authority-01b table)', () => {
  it('F-5901 rule 1: a BOM before the JSON is a refusal of its own', () => {
    const payload = hexOf('\uFEFF{"hostName":"h"}');
    strictEqual(reasonOf(decodeAuthority(`ssh-remote+${payload}`)), 'badJson');
  });

  it('F-5901 rule 1: a BOM before a non-object is the plain host as written', () => {
    const payload = hexOf('\uFEFFa');
    const outcome = decodeAuthority(`ssh-remote+${payload}`);
    deepStrictEqual('target' in outcome ? outcome.target : undefined, {
      kind: 'plain',
      text: payload,
    });
  });

  it('ruling-2325: a non-break or an ideographic space in a host name decodes as written', () => {
    deepStrictEqual(
      ['a\u00A0b', 'a\u3000b'].map(
        text => targetOf(`ssh-remote+${text}`).target,
      ),
      [
        {kind: 'plain', text: 'a\u00A0b'},
        {kind: 'plain', text: 'a\u3000b'},
      ],
    );
  });

  it('ruling-2325: the line and paragraph separators in a host name decode as written', () => {
    deepStrictEqual(
      ['a\u2028b', 'a\u2029b'].map(
        text => targetOf(`ssh-remote+${text}`).target,
      ),
      [
        {kind: 'plain', text: 'a\u2028b'},
        {kind: 'plain', text: 'a\u2029b'},
      ],
    );
  });

  it('ruling-2325: the C1 control range in a host name decodes as written', () => {
    deepStrictEqual(
      ['a\u0085b', 'a\u009Fb'].map(
        text => targetOf(`ssh-remote+${text}`).target,
      ),
      [
        {kind: 'plain', text: 'a\u0085b'},
        {kind: 'plain', text: 'a\u009Fb'},
      ],
    );
  });

  it('ruling-2325: the same rule in the JSON form decodes as written', () => {
    const payload = hexOf('{"hostName":"a\u0085b"}');
    deepStrictEqual(targetOf(`ssh-remote+${payload}`).target, {
      kind: 'host',
      hostName: 'a\u0085b',
    });
  });

  it('F-5901 rule 3: a JSON user that is empty is absent, and encode keeps it plain', () => {
    const payload = hexOf('{"hostName":"h","user":""}');
    deepStrictEqual(
      [
        targetOf(`ssh-remote+${payload}`).target,
        sshRemoteCodec.encode({kind: 'host', hostName: 'h', user: ''}),
      ],
      [{kind: 'host', hostName: 'h'}, 'h'],
    );
  });

  it('F-5901 rule 3: a JSON user that is empty with a port encodes without the key', () => {
    const payload = hexOf('{"hostName":"h","user":"","port":22}');
    deepStrictEqual(
      [
        targetOf(`ssh-remote+${payload}`).target,
        encodeAuthority(targetOf(`ssh-remote+${payload}`)),
      ],
      [
        {kind: 'host', hostName: 'h', port: 22},
        `ssh-remote+${hexOf('{"hostName":"h","port":22}')}`,
      ],
    );
  });

  it('F-5901 rule 4: the wsl default-distro label is its id, and a named distro is the distro', () => {
    deepStrictEqual(
      [wslCodec.label({distro: ''}), wslCodec.label({distro: 'Ubuntu'})],
      ['wsl.defaultDistro', 'Ubuntu'],
    );
  });

  it('F-5901 rule 5: no codec but the registry mentions the registry', () => {
    const codecsDir = path.join(
      import.meta.dirname,
      '..',
      '..',
      'src',
      'codecs',
    );
    deepStrictEqual(
      readdirSync(codecsDir)
        .filter(name => name.endsWith('.ts'))
        .filter(
          name =>
            name !== 'registry.ts' &&
            /registry/i.test(readFileSync(path.join(codecsDir, name), 'utf8')),
        ),
      [],
    );
  });

  it('F-5901 rule 5: the container codec decodes and re-encodes the outer through the injected codec', () => {
    const fixed = {
      family: 'ssh-remote',
      target: {kind: 'plain', text: 'h'},
      rawHostString: 'h',
    } satisfies DecodedTarget;
    const outer = {decode: () => fixed, encode: () => 'ssh-remote+h'};
    const codec = containerCodec('dev-container', outer);
    const decoded = codec.decode('abcd@ssh-remote+h');
    deepStrictEqual(
      [
        'target' in decoded ? decoded.target : undefined,
        codec.encode({
          payload: 'abcd',
          outer: {
            family: 'ssh-remote',
            target: {kind: 'plain', text: 'h'},
            rawHostString: 'h',
          },
        }),
      ],
      [
        {
          payload: 'abcd',
          outer: {
            family: 'ssh-remote',
            target: {kind: 'plain', text: 'h'},
            rawHostString: 'h',
          },
        },
        'abcd@ssh-remote+h',
      ],
    );
  });

  it('F-5901 rule 5: the wsl codec takes the outer by injection, a fake proving it', () => {
    const fixed = {
      family: 'ssh-remote',
      target: {kind: 'plain', text: 'x'},
      rawHostString: 'x',
    } satisfies DecodedTarget;
    const fakeOuter = {
      decode: () => fixed,
      encode: () => 'ssh-remote+x',
    };
    const outcome = wslCodecOf(fakeOuter).decode('Ubuntu@x');
    deepStrictEqual(
      'target' in outcome ? outcome.target.outer : undefined,
      fixed,
    );
  });

  it('the existing authority-01 tests: a host that carries a user is unchanged through the registry round-trip', () => {
    deepStrictEqual(
      [targetOf(`ssh-remote+${hexOf('{"hostName":"h","user":"u"}')}`)],
      [
        {
          family: 'ssh-remote',
          target: {kind: 'host', hostName: 'h', user: 'u'},
          rawHostString: hexOf('{"hostName":"h","user":"u"}'),
        },
      ],
    );
  });
});
