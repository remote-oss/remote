import {deepStrictEqual, match} from 'node:assert';
import {readFileSync} from 'node:fs';
import {parseEffectiveOptions} from '../../src/index.ts';

function fixtureText(name: string): string {
  const fixture = JSON.parse(
    readFileSync(
      new URL(`../fixtures/effective/${name}.json`, import.meta.url),
      'utf8',
    ),
  ) as {source: string; text: string};
  return fixture.text;
}

describe('parseEffectiveOptions (the options of the ssh -G output)', () => {
  it('F-2105.BR-1: the recorded options, local forwards included', () => {
    deepStrictEqual(parseEffectiveOptions(fixtureText('recorded')), {
      options: {
        hostName: '127.0.0.1',
        user: 'dev',
        port: '2222',
        connectTimeout: '21',
        remoteCommand: 'echo "hi there"',
        localForwards: ['8080 [127.0.0.1]:80', '8081 [127.0.0.1]:81'],
        clearAllForwardings: false,
        proxied: false,
      },
    });
  });

  it('F-2105.BR-2: the bare options leave the unset ones out', () => {
    deepStrictEqual(parseEffectiveOptions(fixtureText('bare')), {
      options: {
        hostName: '192.0.2.10',
        user: 'dev',
        port: '22',
        localForwards: [],
        clearAllForwardings: false,
        proxied: false,
      },
    });
  });

  it('F-2105.BR-2: connecttimeout 0 is a value', () => {
    deepStrictEqual(
      parseEffectiveOptions('hostname h\nuser u\nport 22\nconnecttimeout 0'),
      {
        options: {
          hostName: 'h',
          user: 'u',
          port: '22',
          connectTimeout: '0',
          localForwards: [],
          clearAllForwardings: false,
          proxied: false,
        },
      },
    );
  });

  it('F-2107.BR-1: remotecommand none leaves the option out', () => {
    deepStrictEqual(
      parseEffectiveOptions('hostname h\nuser u\nport 22\nremotecommand none'),
      {
        options: {
          hostName: 'h',
          user: 'u',
          port: '22',
          localForwards: [],
          clearAllForwardings: false,
          proxied: false,
        },
      },
    );
  });

  it('F-2107.BR-1 (provisional): a remotecommand without a value leaves the option out', () => {
    deepStrictEqual(
      parseEffectiveOptions('hostname h\nuser u\nport 22\nremotecommand'),
      {
        options: {
          hostName: 'h',
          user: 'u',
          port: '22',
          localForwards: [],
          clearAllForwardings: false,
          proxied: false,
        },
      },
    );
  });

  it('F-2105.6.2 (provisional): keywords in any case fold to lower case', () => {
    deepStrictEqual(parseEffectiveOptions('HostName h\nUSER dev\nPort 22'), {
      options: {
        hostName: 'h',
        user: 'dev',
        port: '22',
        localForwards: [],
        clearAllForwardings: false,
        proxied: false,
      },
    });
  });

  it('F-2107.BR-1: a remote command keeps its inner blanks', () => {
    deepStrictEqual(
      parseEffectiveOptions(
        "hostname h\nuser u\nport 22\nremotecommand sh -c 'a  b'",
      ),
      {
        options: {
          hostName: 'h',
          user: 'u',
          port: '22',
          remoteCommand: "sh -c 'a  b'",
          localForwards: [],
          clearAllForwardings: false,
          proxied: false,
        },
      },
    );
  });

  it('F-2202.BR-21: local forwards in printed order', () => {
    deepStrictEqual(
      parseEffectiveOptions(
        'hostname h\nuser u\nport 22\n' +
          'localforward 1 [127.0.0.1]:2\n' +
          'localforward 1 [127.0.0.1]:2\n' +
          'localforward 3 [127.0.0.1]:4',
      ),
      {
        options: {
          hostName: 'h',
          user: 'u',
          port: '22',
          localForwards: [
            '1 [127.0.0.1]:2',
            '1 [127.0.0.1]:2',
            '3 [127.0.0.1]:4',
          ],
          clearAllForwardings: false,
          proxied: false,
        },
      },
    );
  });

  it('F-2202.BR-21: the first hostname wins', () => {
    deepStrictEqual(
      parseEffectiveOptions('hostname first\nhostname second\nuser u\nport 22'),
      {
        options: {
          hostName: 'first',
          user: 'u',
          port: '22',
          localForwards: [],
          clearAllForwardings: false,
          proxied: false,
        },
      },
    );
  });

  it('S4 contract: the six known options, the rest ignored', () => {
    deepStrictEqual(
      parseEffectiveOptions(
        'hostname h\nuser u\nport 22\nidentityfile ~/x\ncompression no',
      ),
      {
        options: {
          hostName: 'h',
          user: 'u',
          port: '22',
          localForwards: [],
          clearAllForwardings: false,
          proxied: false,
        },
      },
    );
  });

  it('S4 contract: CRLF line ends', () => {
    deepStrictEqual(
      parseEffectiveOptions('hostname h\r\nuser u\r\nport 22\r\n'),
      {
        options: {
          hostName: 'h',
          user: 'u',
          port: '22',
          localForwards: [],
          clearAllForwardings: false,
          proxied: false,
        },
      },
    );
  });

  it('S4 contract: blank lines between the basic lines', () => {
    deepStrictEqual(parseEffectiveOptions('hostname h\n\nuser u\n\nport 22'), {
      options: {
        hostName: 'h',
        user: 'u',
        port: '22',
        localForwards: [],
        clearAllForwardings: false,
        proxied: false,
      },
    });
  });

  for (const [given, text] of [
    ['without hostname', 'user u\nport 22'],
    ['without user', 'hostname h\nport 22'],
    ['without port', 'hostname h\nuser u'],
    ['empty', ''],
  ] as const) {
    it(`S4 contract: text ${given} is a parse error`, () => {
      match(
        JSON.stringify(parseEffectiveOptions(text)),
        /^\{"parseError":".+"\}$/,
      );
    });
  }
});

describe('clearAllForwardings (F-2104.BR-11)', () => {
  it('F-2104.BR-11: ssh -G printing clearallforwardings yes is true', () => {
    deepStrictEqual(
      parseEffectiveOptions(
        'hostname h\nuser u\nport 22\nclearallforwardings yes',
      ),
      {
        options: {
          hostName: 'h',
          user: 'u',
          port: '22',
          localForwards: [],
          clearAllForwardings: true,
          proxied: false,
        },
      },
    );
  });

  it('F-2104.BR-11: clearallforwardings no is false', () => {
    deepStrictEqual(
      parseEffectiveOptions(
        'hostname h\nuser u\nport 22\nclearallforwardings no',
      ),
      {
        options: {
          hostName: 'h',
          user: 'u',
          port: '22',
          localForwards: [],
          clearAllForwardings: false,
          proxied: false,
        },
      },
    );
  });

  it('F-2104.BR-11: an absent clearallforwardings is false', () => {
    deepStrictEqual(parseEffectiveOptions('hostname h\nuser u\nport 22'), {
      options: {
        hostName: 'h',
        user: 'u',
        port: '22',
        localForwards: [],
        clearAllForwardings: false,
        proxied: false,
      },
    });
  });

  it('F-2104.BR-11: a mixed-case keyword and value are true', () => {
    deepStrictEqual(
      parseEffectiveOptions(
        'hostname h\nuser u\nport 22\nClearAllForwardings YES',
      ),
      {
        options: {
          hostName: 'h',
          user: 'u',
          port: '22',
          localForwards: [],
          clearAllForwardings: true,
          proxied: false,
        },
      },
    );
  });

  it('F-2102.BR-14: each form of controlmaster ssh -G prints is read, and controlpath none is no path', () => {
    /** The two connection sharing options read from `ssh -G` lines that follow the three basic ones. */
    function sharingOf(
      lines: string,
    ): [string | undefined, string | undefined] {
      const parsed = parseEffectiveOptions(
        `hostname h\nuser u\nport 22\n${lines}`,
      );
      return 'options' in parsed
        ? [parsed.options.controlMaster, parsed.options.controlPath]
        : [undefined, undefined];
    }
    deepStrictEqual(
      [
        sharingOf('controlmaster true'),
        sharingOf('controlmaster false'),
        sharingOf('controlmaster auto\ncontrolpath /c/cm-%r@%h-%p'),
        sharingOf('controlmaster ask'),
        sharingOf('controlmaster autoask'),
        sharingOf('ControlMaster AUTO'),
        sharingOf('controlmaster false\ncontrolpath none'),
        sharingOf('controlpath'),
        sharingOf(''),
      ],
      [
        ['true', undefined],
        ['false', undefined],
        ['auto', '/c/cm-%r@%h-%p'],
        ['ask', undefined],
        ['autoask', undefined],
        ['auto', undefined],
        ['false', undefined],
        [undefined, undefined],
        [undefined, undefined],
      ],
    );
  });
});

describe('proxied (F-2310 AC-5)', () => {
  function proxiedOf(lines: string): boolean | undefined {
    const parsed = parseEffectiveOptions(
      `hostname h\nuser u\nport 22\n${lines}`,
    );
    return 'options' in parsed ? parsed.options.proxied : undefined;
  }

  it('#5803: a proxyjump value is proxied', () => {
    deepStrictEqual(proxiedOf('proxyjump jump@bastion:2222'), true);
  });

  it('#5803: a proxycommand value is proxied', () => {
    deepStrictEqual(proxiedOf('proxycommand nc %h %p'), true);
  });

  it('#5803: proxyjump none and proxycommand none are not proxied', () => {
    deepStrictEqual(proxiedOf('proxyjump none\nproxycommand none'), false);
  });

  it('#5803: no proxy keyword at all is not proxied', () => {
    deepStrictEqual(proxiedOf(''), false);
  });
});
