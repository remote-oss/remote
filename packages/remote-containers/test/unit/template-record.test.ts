import {deepStrictEqual} from 'node:assert';
import type {IntentMemento} from '../../src/state/timed-store.ts';
import {
  clearTemplateVolume,
  storeTemplateVolume,
  TEMPLATE_VOLUME_MILLISECONDS,
  templateVolumeRecorded,
} from '../../src/volumes/template-record.ts';

/** A memento that keeps its values in memory. */
function mementoOf(): IntentMemento {
  const values = new Map<string, unknown>();
  return {
    get: key => values.get(key),
    update: (key, value) => {
      values.set(key, value);
      return Promise.resolve();
    },
  };
}

describe('the record that the command made a volume (F-0806, card #1979)', () => {
  it('F-0806 BR-10: a payload is recorded once stored, and no other payload is', async () => {
    const memento = mementoOf();
    await storeTemplateVolume(memento, 'first', 1000);
    deepStrictEqual(
      [
        templateVolumeRecorded(memento, 'first', 2000),
        templateVolumeRecorded(memento, 'second', 2000),
      ],
      [true, false],
    );
  });

  it('F-0806 BR-10: a record is read until it is cleared, and clearing it leaves the others', async () => {
    const memento = mementoOf();
    await storeTemplateVolume(memento, 'first', 1000);
    await storeTemplateVolume(memento, 'second', 1000);
    await clearTemplateVolume(memento, 'first', 2000);
    deepStrictEqual(
      [
        templateVolumeRecorded(memento, 'first', 2000),
        templateVolumeRecorded(memento, 'second', 2000),
      ],
      [false, true],
    );
  });

  it('F-0806 BR-10: a record older than a day counts as none, and the next write drops it', async () => {
    const memento = mementoOf();
    await storeTemplateVolume(memento, 'old', 1000);
    const later = 1000 + TEMPLATE_VOLUME_MILLISECONDS + 1;
    const expired = templateVolumeRecorded(memento, 'old', later);
    await storeTemplateVolume(memento, 'new', later);
    deepStrictEqual(
      [
        expired,
        templateVolumeRecorded(memento, 'old', later),
        templateVolumeRecorded(memento, 'new', later),
      ],
      [false, false, true],
    );
  });

  it('F-0806 BR-10: a record of the future counts as none', async () => {
    const memento = mementoOf();
    await storeTemplateVolume(memento, 'ahead', 5000);
    deepStrictEqual(templateVolumeRecorded(memento, 'ahead', 1000), false);
  });
});
