import {deepStrictEqual} from 'node:assert';
import {cacheVolumeOf} from '../../src/lifecycle/cache-volume.ts';

describe('the vscode volume cache, from the effective setting', () => {
  it('F-0419 3.2: the default, true, mounts it', () => {
    deepStrictEqual(cacheVolumeOf(true), true);
  });

  it('F-0419 AC-3: false is false', () => {
    deepStrictEqual(cacheVolumeOf(false), false);
  });

  it('F-0419 AC-30: the number 0 is false', () => {
    deepStrictEqual(cacheVolumeOf(0), false);
  });

  it('F-0419 AC-30: the string "false" is true', () => {
    deepStrictEqual(cacheVolumeOf('false'), true);
  });

  it('F-0419 BR-15: an empty string is false', () => {
    deepStrictEqual(cacheVolumeOf(''), false);
  });

  it('F-0419 BR-15: null is false', () => {
    deepStrictEqual(cacheVolumeOf(null), false);
  });
});
