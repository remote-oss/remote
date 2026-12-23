import {deepStrictEqual} from 'node:assert';
import {
  OFFER_RANCHER_FLAG,
  RANCHER_CONTAINERD_FLAG,
  RANCHER_ENGINE_DOCUMENTATION,
  rancherOffer,
} from '../../src/engine/offer-rancher.ts';
import type {RancherMode} from '../../src/engine/rancher.ts';

/** The offer for `mode` with the user's `answer`, the flags it starts with, and a record of what it showed, stored and opened. */
async function offeredWith(
  mode: RancherMode,
  answer: string | undefined,
  flagSet?: string,
) {
  const shown: Array<[string, readonly string[]]> = [];
  const flags = new Map<string, unknown>(
    flagSet === undefined ? [] : [[flagSet, true]],
  );
  const opened: string[] = [];
  const outcome = await rancherOffer(
    {
      global: {
        get: key => flags.get(key),
        update: (key, value) => {
          flags.set(key, value);
          return Promise.resolve();
        },
      },
      show: (message, buttons) => {
        shown.push([message, buttons]);
        return Promise.resolve(answer);
      },
      openDocumentation: () => {
        opened.push(RANCHER_ENGINE_DOCUMENTATION);
        return Promise.resolve(true);
      },
      translate: template => template,
    },
    mode,
  );
  return {outcome, shown, flags: [...flags], opened};
}

const OFFER =
  "Docker isn't running, and Docker Desktop isn't installed. Rancher Desktop is installed. Start it for dev containers?";
const CONTAINERD =
  "Rancher Desktop is set to use containerd. Dev Containers needs its dockerd (moby) engine; you can switch it in Rancher Desktop's preferences.";

describe('the offers of Rancher Desktop (card #5624, F-0202 6.4 step 4)', () => {
  it('F-0202 AC-66: in its dockerd mode the message offers to start it, with its three buttons, and "Start Rancher Desktop" accepts and stores nothing', async () => {
    deepStrictEqual(await offeredWith('moby', 'Start Rancher Desktop'), {
      outcome: 'startRancher',
      shown: [[OFFER, ['Start Rancher Desktop', 'Not Now', "Don't Ask Again"]]],
      flags: [],
      opened: [],
    });
  });

  it('F-0202 AC-66: "Not Now" and a dismissal decline and store nothing, so the next failed check asks again', async () => {
    deepStrictEqual(
      [
        await offeredWith('moby', 'Not Now'),
        await offeredWith('moby', undefined),
      ].map(({outcome, flags}) => [outcome, flags]),
      [
        ['declined', []],
        ['declined', []],
      ],
    );
  });

  it('F-0202 AC-66: "Don’t Ask Again" declines and sets the flag of this message, and with the flag set the message is not shown', async () => {
    const asked = await offeredWith('moby', "Don't Ask Again");
    const kept = await offeredWith(
      'moby',
      'Start Rancher Desktop',
      OFFER_RANCHER_FLAG,
    );
    deepStrictEqual(
      [asked.outcome, asked.flags, kept.outcome, kept.shown],
      ['declined', [[OFFER_RANCHER_FLAG, true]], 'declined', []],
    );
  });

  it('F-0202 AC-67: in its containerd mode the message names the mode with "Learn More", which opens the documentation of its engine setting and starts nothing', async () => {
    deepStrictEqual(await offeredWith('containerd', 'Learn More'), {
      outcome: 'declined',
      shown: [[CONTAINERD, ['Learn More', 'Not Now', "Don't Ask Again"]]],
      flags: [],
      opened: [
        'https://docs.rancherdesktop.io/ui/preferences/container-engine/general',
      ],
    });
  });

  it('F-0202 AC-67: "Not Now" opens nothing and stores nothing, "Don’t Ask Again" sets the flag of the containerd message only, and with it set the message is not shown', async () => {
    const notNow = await offeredWith('containerd', 'Not Now');
    const asked = await offeredWith('containerd', "Don't Ask Again");
    const kept = await offeredWith(
      'containerd',
      'Learn More',
      RANCHER_CONTAINERD_FLAG,
    );
    deepStrictEqual(
      [[notNow.opened, notNow.flags], asked.flags, [kept.shown, kept.opened]],
      [[[], []], [[RANCHER_CONTAINERD_FLAG, true]], [[], []]],
    );
  });
});
