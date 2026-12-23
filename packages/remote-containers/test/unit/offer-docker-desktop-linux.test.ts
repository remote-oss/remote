import {deepStrictEqual} from 'node:assert';
import {mementoOf} from './offer-memento.ts';
import {
  desktopLinuxOffered,
  OFFER_DESKTOP_LINUX_FLAG,
} from '../../src/engine/offer-docker-desktop-linux.ts';

/** The offer over a memento and an answer for the message; what it did is in the returned record. */
async function offeredWith(options: {
  answer?: string;
  flag?: boolean;
  installed?: boolean;
}) {
  const flags = new Map<string, unknown>(
    options.flag === true ? [[OFFER_DESKTOP_LINUX_FLAG, true]] : [],
  );
  const asked: string[] = [];
  const accepted = await desktopLinuxOffered(
    {
      global: mementoOf(flags),
      show: () => {
        asked.push('message');
        return Promise.resolve(options.answer);
      },
      translate: template => template,
    },
    () => {
      asked.push('probe');
      return Promise.resolve(options.installed ?? true);
    },
  );
  return {accepted, asked, flags: [...flags]};
}

describe('the offer of Docker Desktop for Linux (card #5623, F-0202 6.4 step 4)', () => {
  it('F-0202 AC-71 (c5623-offer-linux): a flag that is set asks nothing, not even whether Docker Desktop is installed', async () => {
    deepStrictEqual(await offeredWith({flag: true}), {
      accepted: false,
      asked: [],
      flags: [[OFFER_DESKTOP_LINUX_FLAG, true]],
    });
  });

  it('F-0202 AC-71 (c5623-offer-linux): a Docker Desktop that is not installed is offered nowhere', async () => {
    deepStrictEqual(
      await offeredWith({installed: false, answer: 'Start Docker Desktop'}),
      {accepted: false, asked: ['probe'], flags: []},
    );
  });

  it('F-0202 AC-71 (c5623-offer-linux): "Start Docker Desktop" accepts and stores nothing, "Not Now" and a dismissal decline and store nothing, "Don’t Ask Again" declines and sets the flag', async () => {
    const answers = [
      'Start Docker Desktop',
      'Not Now',
      undefined,
      "Don't Ask Again",
    ];
    const seen = [];
    for (const answer of answers) {
      seen.push(await offeredWith(answer === undefined ? {} : {answer}));
    }
    deepStrictEqual(
      seen.map(each => [each.accepted, each.flags]),
      [
        [true, []],
        [false, []],
        [false, []],
        [false, [[OFFER_DESKTOP_LINUX_FLAG, true]]],
      ],
    );
  });
});
