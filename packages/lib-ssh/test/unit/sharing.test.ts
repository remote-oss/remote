import {deepStrictEqual} from 'node:assert';
import {
  type ClientPlatform,
  type EffectiveOptions,
  sharingTurnedOff,
} from '../../src/index.ts';

/** The keywords turned off for a host with `effective` on `platform`. */
function turnedOff(
  platform: ClientPlatform,
  effective: Pick<EffectiveOptions, 'controlMaster' | 'controlPath'>,
): string[] {
  return sharingTurnedOff(effective, platform);
}

describe('the connection sharing a Windows client turns off (F-2102 BR-14)', () => {
  it('BR-14: on Windows the ControlMaster that is not no and the ControlPath that is not none', () => {
    deepStrictEqual(
      [
        turnedOff('windows', {controlMaster: 'auto'}),
        turnedOff('windows', {controlMaster: 'true'}),
        turnedOff('windows', {controlPath: '/c/cm'}),
        turnedOff('windows', {controlMaster: 'ask', controlPath: '/c/cm'}),
        turnedOff('windows', {controlMaster: 'false', controlPath: '/c/cm'}),
      ],
      [
        ['ControlMaster'],
        ['ControlMaster'],
        ['ControlPath'],
        ['ControlMaster', 'ControlPath'],
        ['ControlPath'],
      ],
    );
  });

  it('BR-14: the no states of ControlMaster, an unset one and an unset ControlPath turn nothing off', () => {
    deepStrictEqual(
      [
        turnedOff('windows', {}),
        turnedOff('windows', {controlMaster: 'false'}),
        turnedOff('windows', {controlMaster: 'no'}),
      ],
      [[], [], []],
    );
  });

  it('BR-11: on Linux and macOS nothing is turned off, whatever the configuration asks for', () => {
    deepStrictEqual(
      [
        turnedOff('linux', {controlMaster: 'auto', controlPath: '/c/cm'}),
        turnedOff('macOS', {controlMaster: 'auto', controlPath: '/c/cm'}),
      ],
      [[], []],
    );
  });
});
