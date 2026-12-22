import {deepStrictEqual} from 'node:assert';
import {
  viewletContainerIdOf,
  viewletVolumeNameOf,
} from '../../src/attach/viewlet-argument.ts';

/** The argument a tree view hands to its row command, whose element is `element`. */
function rowOf(element: unknown): Record<string, unknown> {
  return {['_' + 'item']: element};
}

const FULL_ID = 'a1b2c3d4'.repeat(8);

describe('the row a Container Tools menu hands over (F-0603 BR-5)', () => {
  it('F-0603 BR-5, AC-3, AC-11, AC-12, AC-14 (c3826-viewlet-container-argument): the full id of the element is the container, and a short id, a name, a wrong shape, a handle or nothing is none', () => {
    deepStrictEqual(
      [
        rowOf({id: FULL_ID, name: 'web'}),
        rowOf({id: FULL_ID.slice(0, 12), name: 'web'}),
        rowOf({id: FULL_ID.toUpperCase()}),
        rowOf({id: `${FULL_ID}0`}),
        rowOf({id: 7}),
        rowOf({name: 'web'}),
        rowOf('web'),
        rowOf(null),
        {id: FULL_ID},
        'web',
        null,
        undefined,
      ].map(viewletContainerIdOf),
      [
        FULL_ID,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      ],
    );
  });

  it('F-0603 BR-5, AC-5: the name of the element is the volume when it has the form of a Docker volume name, and an empty name, a name that starts with a punctuation mark, one with a space, a quote, a slash or a newline, or no name is none', () => {
    deepStrictEqual(
      [
        rowOf({name: 'my_volume-1.x'}),
        rowOf({name: ''}),
        rowOf({name: '.hidden'}),
        rowOf({name: 'a b'}),
        rowOf({name: 'a"b'}),
        rowOf({name: 'a/b'}),
        rowOf({name: 'a\nb'}),
        rowOf({name: 3}),
        rowOf({}),
        undefined,
      ].map(viewletVolumeNameOf),
      [
        'my_volume-1.x',
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      ],
    );
  });
});
