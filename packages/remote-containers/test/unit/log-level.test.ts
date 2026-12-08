import {deepStrictEqual} from 'node:assert';
import {logLevelOf} from '../../src/logging/log-level.ts';

describe('the level dev.containers.logLevel gives (F-0104 AC-25, BR-7a, card #4817)', () => {
  it('F-0104 AC-25: info, debug and trace are matched as they are written', () => {
    deepStrictEqual(['info', 'debug', 'trace'].map(logLevelOf), [
      'info',
      'debug',
      'trace',
    ]);
  });

  it('F-0104 AC-25, BR-7a: any other value is info, whatever its case or type', () => {
    deepStrictEqual(
      ['Info', 'DEBUG', 'verbose', ' ', 0, false].map(logLevelOf),
      ['info', 'info', 'info', 'info', 'info', 'info'],
    );
  });

  it('F-0104 AC-25, BR-7a: an empty text, null and no value are debug', () => {
    deepStrictEqual(
      [logLevelOf(''), logLevelOf(null), logLevelOf(undefined)],
      ['debug', 'debug', 'debug'],
    );
  });
});
