import {deepStrictEqual} from 'node:assert';
import {
  licenceModalOf,
  openSettingLabel,
  serverSourceText,
  type LicenceDialogPort,
} from '../../src/index.ts';

function KEEP(template: string): string {
  return template;
}

/** A dialog that records what it was shown and answers with `answer`. */
function dialogAnswering(answer: string | undefined): {
  dialog: LicenceDialogPort;
  shown: Array<[string, string, readonly string[]]>;
} {
  const shown: Array<[string, string, readonly string[]]> = [];
  return {
    shown,
    dialog: {
      showModal: (message, detail, buttons) => {
        shown.push([message, detail, buttons]);
        return Promise.resolve(answer);
      },
    },
  };
}

const TERMS_URL = 'https://terms.example/server';

function detailFor(place: string): string {
  return `The server Remote - X installs or starts ${place} is distributed under licence terms of its own, which Remote - X does not accept for you. Read them at ${TERMS_URL} before you continue. "Accept and Continue" accepts them for this profile; the choice is remembered for this profile.`;
}

describe('the licence modal lifted out of Remote - SSH (card #5223, con-3)', () => {
  it('F-6304 BR-15 (con3-licence-place): the detail names the place as the extension says it, `on this host` giving today’s Remote - SSH text and `in this distro` the WSL text of F-7902 rule 9', async () => {
    const texts: string[] = [];
    for (const place of ['on this host', 'in this distro'] as const) {
      const {dialog, shown} = dialogAnswering('Accept and Continue');
      await licenceModalOf(dialog, KEEP, {
        displayName: 'Remote - X',
        hostPlace: place,
      }).askUser(TERMS_URL, new AbortController().signal);
      texts.push(shown[0]?.[1] ?? '');
    }
    deepStrictEqual(texts, [
      detailFor('on this host'),
      detailFor('in this distro'),
    ]);
  });

  it('F-6304 BR-15 (con3-licence-answer): only the one button accepts; another answer, the editor’s Cancel, a refusal to show and an abort before the question all cancel', async () => {
    const names = {
      displayName: 'Remote - X',
      hostPlace: 'on this host',
    } as const;
    async function answerOf(answer: string | undefined): Promise<string> {
      return licenceModalOf(
        dialogAnswering(answer).dialog,
        KEEP,
        names,
      ).askUser(TERMS_URL, new AbortController().signal);
    }
    const refusing = licenceModalOf(
      {showModal: () => Promise.reject(new Error('no window'))},
      KEEP,
      names,
    );
    const aborted = new AbortController();
    aborted.abort();
    deepStrictEqual(
      [
        await answerOf('Accept and Continue'),
        await answerOf('Something else'),
        await answerOf(undefined),
        await refusing.askUser(TERMS_URL, new AbortController().signal),
        await licenceModalOf(
          dialogAnswering('Accept and Continue').dialog,
          KEEP,
          names,
        ).askUser(TERMS_URL, aborted.signal),
      ],
      ['accept', 'cancel', 'cancel', 'cancel', 'cancel'],
    );
  });

  it('F-6304 BR-15 (con3-licence-answer): an abort while the modal is open answers cancel at once', async () => {
    const abort = new AbortController();
    const never: LicenceDialogPort = {
      showModal: () => new Promise<string | undefined>(() => undefined),
    };
    const asked = licenceModalOf(never, KEEP, {
      displayName: 'Remote - X',
      hostPlace: 'on this host',
    }).askUser(TERMS_URL, abort.signal);
    abort.abort();
    deepStrictEqual(await asked, 'cancel');
  });
});

describe('the server source dialogs lifted out of Remote - SSH (card #5223, con-3)', () => {
  function names(settingKey: string): {
    applicationName: string;
    displayName: string;
    settingKey: string;
  } {
    return {applicationName: 'VSCodium', displayName: 'Remote - X', settingKey};
  }

  it('F-7902 rule 7 (con3-source-setting): the missing-location and unusable-template texts name the setting the extension gives, and the button opens it', () => {
    deepStrictEqual(
      [
        serverSourceText(
          'noServerSource',
          KEEP,
          names('remote.SSH.serverDownloadUrlTemplate'),
          '',
        ),
        serverSourceText(
          'invalidServerTemplate',
          KEEP,
          names('remote.WSL.serverDownloadUrlTemplate'),
          'no {commit} place',
        ),
        openSettingLabel(KEEP),
      ],
      [
        "Remote - X knows no download location for the server of VSCodium. Set remote.SSH.serverDownloadUrlTemplate to a URL template for this editor's server builds.",
        'The value of remote.WSL.serverDownloadUrlTemplate is not a usable server download URL template: no {commit} place.',
        'Open Setting',
      ],
    );
  });
});
