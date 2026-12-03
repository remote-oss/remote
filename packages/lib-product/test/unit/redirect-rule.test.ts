import {deepStrictEqual, strictEqual} from 'node:assert';
import {
  cliRedirectRule,
  redirectAllows,
  userRedirectHosts,
} from '../../src/index.ts';
import {redirectRuleFor} from '../../src/redirect-rule.ts';

const LISTED = {
  serverDownloadRedirectHosts: ['CDN.example.com', 'cdn.example.com'],
};

describe('redirectAllows (card server-22)', () => {
  it('the rule any allows every host', () => {
    strictEqual(
      redirectAllows({kind: 'any'}, 'anything.example.invalid'),
      true,
    );
  });

  it('a list matches exactly and ignoring case', () => {
    const rule = {kind: 'hosts', hosts: ['cdn.example.com']} as const;
    strictEqual(redirectAllows(rule, 'CDN.Example.com'), true);
  });

  it('a list matches neither a sub-domain nor a parent', () => {
    const rule = {kind: 'hosts', hosts: ['cdn.example.com']} as const;
    deepStrictEqual(
      [
        redirectAllows(rule, 'a.cdn.example.com'),
        redirectAllows(rule, 'example.com'),
      ],
      [false, false],
    );
  });
});

describe('redirectRuleFor (card server-22)', () => {
  it('an override gives any host', () => {
    deepStrictEqual(redirectRuleFor(LISTED, 'override', 'dl.example.com'), {
      kind: 'any',
    });
  });

  it("a product template gives the host first, the table's hosts, then the listed ones, lower case, without repeats", () => {
    deepStrictEqual(redirectRuleFor(LISTED, 'productTemplate', 'GitHub.com'), {
      kind: 'hosts',
      hosts: [
        'github.com',
        'objects.githubusercontent.com',
        'release-assets.githubusercontent.com',
        'cdn.example.com',
      ],
    });
  });

  it("a built-in table source gives the host and the table's, and ignores the list", () => {
    deepStrictEqual(redirectRuleFor(LISTED, 'builtInTable', 'dl.example.com'), {
      kind: 'hosts',
      hosts: ['dl.example.com'],
    });
  });

  it('an entry that is not a host name is kept and matches nothing', () => {
    const rule = redirectRuleFor(
      {serverDownloadRedirectHosts: ['not a host']},
      'productTemplate',
      'dl.example.com',
    );
    deepStrictEqual(
      [
        redirectAllows(rule, 'dl.example.com'),
        redirectAllows(rule, 'x.invalid'),
      ],
      [true, false],
    );
  });
});

describe('cliRedirectRule (card server-22, athena on #1047)', () => {
  it("is the product-template rule for the address's host, with the listed hosts and the table's", () => {
    deepStrictEqual(
      cliRedirectRule(
        LISTED,
        'https://GitHub.com/example/releases/download/1/cli.tar.gz',
      ),
      {
        kind: 'hosts',
        hosts: [
          'github.com',
          'objects.githubusercontent.com',
          'release-assets.githubusercontent.com',
          'cdn.example.com',
        ],
      },
    );
  });
});

describe('the user’s redirect hosts (card #3738, ADR-0006 decision 7a)', () => {
  const SETTING_KEY = 'remote.serverDownloadRedirectHosts';
  const USER = {
    hosts: ['Mirror.Example.net', 'mirror.example.net', 'cdn.example.com'],
    settingKey: SETTING_KEY,
  };

  it('join the product template’s rule, lower-cased and without repeats', () => {
    deepStrictEqual(
      redirectRuleFor(LISTED, 'productTemplate', 'dl.example.com', USER),
      {
        kind: 'hosts',
        hosts: ['dl.example.com', 'cdn.example.com', 'mirror.example.net'],
        settingKey: SETTING_KEY,
      },
    );
  });

  it('join the built-in table’s rule, which product.json’s list does not', () => {
    deepStrictEqual(
      redirectRuleFor(LISTED, 'builtInTable', 'dl.example.com', USER),
      {
        kind: 'hosts',
        hosts: ['dl.example.com', 'mirror.example.net', 'cdn.example.com'],
        settingKey: SETTING_KEY,
      },
    );
  });

  it('join the CLI download’s rule', () => {
    const rule = cliRedirectRule(
      {serverDownloadRedirectHosts: []},
      'https://dl.example.com/cli.tar.gz',
      USER,
    );
    deepStrictEqual(
      [
        redirectAllows(rule, 'mirror.example.net'),
        redirectAllows(rule, 'other.example.net'),
      ],
      [true, false],
    );
  });

  it('leave the override at any host', () => {
    deepStrictEqual(
      redirectRuleFor(LISTED, 'override', 'dl.example.com', USER),
      {kind: 'any'},
    );
  });

  it('match exactly: a sub-domain of a listed host is refused', () => {
    const rule = redirectRuleFor(LISTED, 'productTemplate', 'dl.example.com', {
      hosts: ['mirror.example.net'],
      settingKey: SETTING_KEY,
    });
    deepStrictEqual(
      [
        redirectAllows(rule, 'a.mirror.example.net'),
        redirectAllows(rule, 'mirror.example.net'),
      ],
      [false, true],
    );
  });
});

describe('userRedirectHosts (card #3738)', () => {
  it('keeps host names in lower case once, and names the entries that are not', () => {
    deepStrictEqual(
      userRedirectHosts([
        ' Mirror.Example.net ',
        'mirror.example.net',
        'localhost',
        'https://x.example.net',
        'x.example.net:8080',
        '*.example.net',
        'a/b',
        '',
        '-a.example.net',
        7,
      ]),
      {
        hosts: ['mirror.example.net', 'localhost'],
        ignored: [
          'https://x.example.net',
          'x.example.net:8080',
          '*.example.net',
          'a/b',
          '',
          '-a.example.net',
          '7',
        ],
      },
    );
  });

  it('reads a value that is not a list as no hosts', () => {
    deepStrictEqual(
      [userRedirectHosts(undefined), userRedirectHosts('a.example.net')],
      [
        {hosts: [], ignored: []},
        {hosts: [], ignored: []},
      ],
    );
  });
});
