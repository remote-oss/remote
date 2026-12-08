import {deepStrictEqual} from 'node:assert';
import {
  checkoutOfPayload,
  headOf,
  ownerNumberOf,
} from '../../src/volumes/pull-request-head.ts';

const FORK = {
  full_name: 'fork/r',
  owner: {login: 'fork'},
  clone_url: 'https://github.com/fork/r.git',
};

describe('the head of a pull request (F-0703 BR-4, BR-5, 6.2, card #1975 part B)', () => {
  it('F-0703 BR-4, BR-5, 6.2: a distinct repository is a fork, the base repository (in any letter case) is the same, no repository is missing', () => {
    deepStrictEqual(
      [
        headOf({ref: 'topic', repo: FORK}, 'o/r'),
        headOf({ref: 'topic', repo: {...FORK, full_name: 'O/R'}}, 'o/r'),
        headOf({ref: 'topic', repo: null}, 'o/r'),
        headOf(undefined, 'o/r'),
      ],
      [
        {
          kind: 'fork',
          login: 'fork',
          cloneUrl: 'https://github.com/fork/r.git',
          branch: 'topic',
        },
        {kind: 'same', branch: 'topic'},
        {kind: 'missing'},
        {kind: 'missing'},
      ],
    );
  });

  it('F-0703 7.E5: a head with a branch, a login or an address no git call or configuration key may carry is unusable', () => {
    const unsafe = [
      {ref: '-x', repo: FORK},
      {ref: 'a b', repo: FORK},
      {ref: 'a..b', repo: FORK},
      {ref: 'a\nb', repo: FORK},
      {ref: 'x.lock', repo: FORK},
      {ref: 'x@{1}', repo: FORK},
      {ref: '', repo: FORK},
      {repo: FORK},
      {ref: 'topic', repo: {...FORK, owner: {login: '-x'}}},
      {ref: 'topic', repo: {...FORK, owner: {login: 'a b'}}},
      {ref: 'topic', repo: {...FORK, owner: {}}},
      {ref: 'topic', repo: {...FORK, clone_url: 'file:///etc'}},
      {ref: 'topic', repo: {...FORK, clone_url: 'https://u:p@h/x'}},
      {ref: 'topic', repo: {...FORK, clone_url: 7}},
      {
        ref: 'topic',
        repo: {...FORK, clone_url: 'http://github.com/fork/r.git'},
      },
      {
        ref: 'topic',
        repo: {...FORK, clone_url: 'https://github.com/fork/r?x=1'},
      },
      {
        ref: 'topic',
        repo: {...FORK, clone_url: 'https://github.com/fork/r#frag'},
      },
      {
        ref: 'topic',
        repo: {...FORK, clone_url: 'https://github.com/fork/r .git'},
      },
      {ref: 'topic', repo: {...FORK, clone_url: 'https://github.com/fork/r@x'}},
    ];
    deepStrictEqual(
      unsafe.map(head => headOf(head, 'o/r').kind),
      unsafe.map(() => 'unusable'),
    );
  });

  it('F-0703 BR-4: a branch with a slash, a dot or non-ASCII letters is usable as it is', () => {
    deepStrictEqual(
      ['feature/a.b', 'ünï-1', 'v1.2'].map(branch =>
        headOf({ref: branch, repo: FORK}, 'o/r'),
      ),
      ['feature/a.b', 'ünï-1', 'v1.2'].map(branch => ({
        kind: 'fork',
        login: 'fork',
        cloneUrl: 'https://github.com/fork/r.git',
        branch,
      })),
    );
  });

  it('F-0703 BR-4: the payload’s checkout reads back what it carries, and any member of the wrong kind gives nothing', () => {
    const good = {
      number: 7,
      baseOwner: 'o',
      baseName: 'r',
      head: {
        kind: 'fork',
        login: 'fork',
        cloneUrl: 'https://github.com/fork/r.git',
        branch: 'topic',
      },
    };
    const wrong = [
      {...good, number: 0},
      {...good, number: 1.5},
      {...good, number: '7'},
      {...good, baseOwner: 'a b'},
      {...good, baseName: ''},
      {...good, head: {...good.head, login: '-x'}},
      {...good, head: {kind: 'same', branch: '-x'}},
      {...good, head: {kind: 'other'}},
      {...good, head: undefined},
      7,
    ];
    deepStrictEqual(
      [
        checkoutOfPayload(good),
        ...[
          {kind: 'same', branch: 'b'},
          {kind: 'missing'},
          {kind: 'unusable'},
        ].map(head => checkoutOfPayload({...good, head})?.head),
        ...wrong.map(value => checkoutOfPayload(value)),
      ],
      [
        good,
        {kind: 'same', branch: 'b'},
        {kind: 'missing'},
        {kind: 'unusable'},
        ...wrong.map(() => undefined),
      ],
    );
  });

  it('F-0703 BR-4, BR-5: the value of the owner-number key is the base owner, the base name and the segment as typed, never the number', () => {
    const checkout = {
      number: 1,
      baseOwner: 'o',
      baseName: 'r',
      head: {kind: 'missing'},
    } as const;
    deepStrictEqual(
      ['7', '1abc', '01'].map(segment => ownerNumberOf(checkout, segment)),
      ['o#r#7', 'o#r#1abc', 'o#r#01'],
    );
  });
});
