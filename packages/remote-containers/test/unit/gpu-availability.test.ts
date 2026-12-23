import {deepStrictEqual} from 'node:assert';
import {gpuAvailabilityOf} from '../../src/connect/gpu-availability.ts';

describe('the GPU availability setting (card containers-202, F-0206)', () => {
  it('F-0206 BR-5, BR-16, AC-26: a value goes as the text it is written as, for the CLI to refuse one it does not know, a number or a boolean among them', () => {
    deepStrictEqual(['all', 'sometimes', 1, true].map(gpuAvailabilityOf), [
      'all',
      'sometimes',
      '1',
      'true',
    ]);
  });
});
