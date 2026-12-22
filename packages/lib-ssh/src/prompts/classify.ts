/**
 * @fileoverview Recognises the questions `ssh` asks through its askpass channel and chooses how each is shown:
 * a pick for the host-key questions it knows, a masked input for everything else. The first rule that matches wins.
 */

/** The string ids a prompt surface uses. */
export type PromptStringId =
  'S001' | 'S012' | 'S013' | 'S015' | 'S028' | 'S064' | 'S065' | 'S066';

/** Text on a surface: a string of the table with its placeholder values, or text shown as it is. */
export type PromptText =
  {id: PromptStringId; values: string[]} | {text: string};

/** One item of a pick and what choosing it answers. */
export interface PickItem {
  label: PromptText;
  answer: 'yes' | 'no';
}

/**
 * How a question is shown. A pick answers with its item's answer; a masked input answers with the typed text
 * unchanged. Cancelling either refuses the question.
 */
export type PromptSurface =
  | {
      surface: 'fingerprintPick' | 'continuationPick';
      title: PromptText;
      placeholder: PromptText;
      items: PickItem[];
      /**
       * Whether the pick stays open when the focus moves away, as the masked box it stands in for does: the pick for the
       * wording of OpenSSH 10, which has a colon after "is". The classic wording's pick closes then, as a cancel.
       */
      staysOpen: boolean;
    }
  | {surface: 'maskedInput'; placeholder: PromptText};

/** The placeholder for one-time codes, kept in English in every display language. */
const VERIFICATION_CODE_PLACEHOLDER = 'Enter verification code';

/** The question line that closes a host-key question, with any choice list in parentheses. */
export const CONTINUE_QUESTION =
  /^Are you sure you want to continue connecting( \(.*\))?\?$/;

/**
 * The fingerprint line of a host-key question: the key type, the words, an optional colon, one space and the
 * fingerprint with an optional final full stop. OpenSSH before 10 writes no colon and ends the line with a full stop;
 * OpenSSH 10.3 writes `ED25519 key fingerprint is: SHA256:...` with no full stop. Either form makes a pick when the
 * continue-connecting question follows it.
 */
const FINGERPRINT_LINE = /^\S+ key fingerprint is(:)? (\S+?)\.?$/;

/** The two lines of an address key that differs from the host key. */
const OFFENDING_LINE = /^Offending key for IP in .+:\d+$/;
const MATCHING_LINE = /^Matching host key in .+:\d+$/;

/** The passphrase question for a private key. */
export const PASSPHRASE_QUESTION = /Enter passphrase for key '(.*)':/;

/** The password-method question, with the word before it. */
const PASSWORD_FOR = "'s password:";

/** The fixed items of both picks. */
const PICK_ITEMS: readonly PickItem[] = [
  {label: {id: 'S028', values: []}, answer: 'yes'},
  {label: {id: 'S015', values: []}, answer: 'no'},
];

/** Chooses the surface for a question `ssh` asks; the display host is the host as the user named it. */
export function classifyPrompt(
  text: string,
  displayHost: string,
): PromptSurface {
  const lines = text.split('\n').map(line => line.trimEnd());
  const questionLine = lines.findIndex(line => CONTINUE_QUESTION.test(line));
  if (questionLine >= 0) {
    const before = lines.slice(0, questionLine);
    const fingerprint = fingerprintOf(before);
    if (fingerprint !== undefined) {
      return {
        surface: 'fingerprintPick',
        title: {id: 'S001', values: [displayHost, fingerprint.value]},
        placeholder: {id: 'S013', values: []},
        items: [...PICK_ITEMS],
        staysOpen: fingerprint.colon,
      };
    }
    if (
      before.some(line => OFFENDING_LINE.test(line)) &&
      before.some(line => MATCHING_LINE.test(line))
    ) {
      return {
        surface: 'continuationPick',
        title: {text: before.join('\n').trim()},
        placeholder: {id: 'S012', values: []},
        items: [...PICK_ITEMS],
        staysOpen: false,
      };
    }
  }
  return {
    surface: 'maskedInput',
    placeholder: maskedPlaceholder(text),
  };
}

/** The fingerprint of the host-key line before the question, and whether the line has the colon of OpenSSH 10. */
function fingerprintOf(
  linesBeforeQuestion: string[],
): {value: string; colon: boolean} | undefined {
  for (const line of linesBeforeQuestion) {
    const found = FINGERPRINT_LINE.exec(line);
    if (found?.[2] !== undefined) {
      return {value: found[2], colon: found[1] !== undefined};
    }
  }
  return undefined;
}

/** The placeholder of a masked input: passphrase, password, code, or the question itself. */
function maskedPlaceholder(text: string): PromptText {
  if (PASSPHRASE_QUESTION.test(text)) {
    return {id: 'S064', values: ['']};
  }
  const passwordAt = text.indexOf(PASSWORD_FOR);
  if (passwordAt >= 0) {
    const lastWord = text.slice(0, passwordAt).replace(/^.*\s/su, '');
    return {id: 'S066', values: [lastWord]};
  }
  if (text.includes('Password:')) {
    return {id: 'S065', values: []};
  }
  if (text.includes('Verification code:')) {
    return {text: VERIFICATION_CODE_PLACEHOLDER};
  }
  return {text: text.startsWith(' ') ? text : ` ${text}`};
}
