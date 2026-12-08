/**
 * @fileoverview A part's time limit for a short part (merge queue proof, #4718).
 */

import {deepStrictEqual} from 'node:assert';
import {limitOf} from './acceptance-parts.ts';

describe('acceptance-parts limit (#4718)', () => {
  it('#4718: a part of five measured minutes has the least limit, thirty', () => {
    deepStrictEqual(limitOf(5), 30);
  });
});
