import {deepStrictEqual} from 'node:assert';
import type {ConnectionNotice} from 'lib-ssh';
import type {LoginLease} from '../../src/pipeline/connection-step.ts';
import {
  ANSWERED_LINE,
  attachPromptSurface,
  CLOSED_LINE,
  DISMISSED_LINE,
  type PickRequest,
  type PromptEditor,
} from '../../src/surfaces/prompt-surface.ts';

const FINGERPRINT_TEXT = [
  "The authenticity of host 'box (192.0.2.1)' can't be established.",
  'ED25519 key fingerprint is: SHA256:abcdef.',
  'Are you sure you want to continue connecting (yes/no/[fingerprint])?',
].join('\n');

const PASSWORD_TEXT = "user@box's password:";

/** A lease that records the answers and hands the notices the test sends. */
class FakeLease implements LoginLease {
  answers: Array<[number, string]> = [];
  refused: number[] = [];
  listeners = new Set<(notice: ConnectionNotice) => void>();
  refusesAnswers = false;

  onNotice(listener: (notice: ConnectionNotice) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  answer(promptId: number, text: string): Promise<boolean> {
    this.answers.push([promptId, text]);
    return this.refusesAnswers
      ? Promise.reject(new Error('the lease is gone'))
      : Promise.resolve(true);
  }

  refuse(promptId: number): Promise<boolean> {
    this.refused.push(promptId);
    return this.refusesAnswers
      ? Promise.reject(new Error('the lease is gone'))
      : Promise.resolve(true);
  }

  send(notice: ConnectionNotice): void {
    for (const listener of this.listeners) {
      listener(notice);
    }
  }
}

/** What the editor was asked to show, and how to answer it. */
interface Shown {
  kind: 'pick' | 'input';
  request: PickRequest | {placeholder: string; message?: string};
  finish: (value: string | undefined) => void;
  signal: AbortSignal;
}

/** An editor that shows nothing and lets the test answer what it was asked. */
class FakeEditor implements PromptEditor {
  shown: Shown[] = [];
  failsToShow = false;

  translate = (template: string): string => `<${template}>`;

  pick(
    request: PickRequest,
    cancellation: AbortSignal,
  ): Promise<'yes' | 'no' | undefined> {
    return this.open('pick', request, cancellation) as Promise<
      'yes' | 'no' | undefined
    >;
  }

  maskedInput(
    request: {placeholder: string; message?: string},
    cancellation: AbortSignal,
  ): Promise<string | undefined> {
    return this.open('input', request, cancellation);
  }

  last(): Shown {
    const shown = this.shown.at(-1);
    if (shown === undefined) {
      throw new Error('nothing was shown');
    }
    return shown;
  }

  private open(
    kind: Shown['kind'],
    request: Shown['request'],
    signal: AbortSignal,
  ): Promise<string | undefined> {
    if (this.failsToShow) {
      return Promise.reject(new Error('the editor could not show it'));
    }
    return new Promise(resolve => {
      this.shown.push({kind, request, finish: resolve, signal});
      signal.addEventListener('abort', () => {
        resolve(undefined);
      });
    });
  }
}

interface Setup {
  lease: FakeLease;
  editor: FakeEditor;
  surface: ReturnType<typeof attachPromptSurface>;
  /** The lines the surface logged, in order. */
  logged: string[];
}

function setup(): Setup {
  const lease = new FakeLease();
  const editor = new FakeEditor();
  const logged: string[] = [];
  const surface = attachPromptSurface(lease, editor, {
    displayHost: 'box',
    logger: {
      info: line => {
        logged.push(line);
      },
    },
  });
  return {lease, editor, surface, logged};
}

function question(
  context: Setup,
  promptId: number,
  text: string,
): Promise<void> {
  context.lease.send({type: 'prompt', promptId, surface: 'maskedInput', text});
  return settled();
}

function settled(): Promise<void> {
  return new Promise(resolve => {
    setImmediate(resolve);
  });
}

describe('the prompt surface: a host key (F-2305)', () => {
  it('F-2305: a fingerprint question is a pick titled with the host and the fingerprint', async () => {
    const context = setup();
    await question(context, 1, FINGERPRINT_TEXT);
    deepStrictEqual(context.editor.last().request, {
      title: '<"box" has fingerprint "SHA256:abcdef".>',
      placeholder: '<Are you sure you want to continue?>',
      items: [
        {label: '<Continue>', answer: 'yes'},
        {label: '<Cancel>', answer: 'no'},
      ],
      staysOpen: true,
    });
  });

  it('F-2305 Q3: the pick for the classic wording, with no colon, closes when the focus moves away', async () => {
    const context = setup();
    await question(
      context,
      1,
      FINGERPRINT_TEXT.replace('key fingerprint is:', 'key fingerprint is'),
    );
    deepStrictEqual(
      (context.editor.last().request as PickRequest).staysOpen,
      false,
    );
  });

  it('F-2305: choosing Continue answers yes to that question', async () => {
    const context = setup();
    await question(context, 7, FINGERPRINT_TEXT);
    context.editor.last().finish('yes');
    await settled();
    deepStrictEqual(context.lease.answers, [[7, 'yes']]);
  });

  it('F-2305: dismissing the pick refuses the question through the lease', async () => {
    const context = setup();
    await question(context, 7, FINGERPRINT_TEXT);
    context.editor.last().finish(undefined);
    await settled();
    deepStrictEqual([context.lease.refused, context.lease.answers], [[7], []]);
  });
});

const CONTINUATION_TEXT = [
  'Warning: the address key differs.',
  'Offending key for IP in /home/user/.ssh/known_hosts:3',
  'Matching host key in /home/user/.ssh/known_hosts:7',
  'Are you sure you want to continue connecting (yes/no)?',
].join('\n');

describe('the prompt surface: a changed address key (F-2305)', () => {
  it('F-2305: the question is a pick titled with the lines ssh wrote before it', async () => {
    const context = setup();
    await question(context, 1, CONTINUATION_TEXT);
    deepStrictEqual(
      (context.editor.last().request as PickRequest).title,
      [
        'Warning: the address key differs.',
        'Offending key for IP in /home/user/.ssh/known_hosts:3',
        'Matching host key in /home/user/.ssh/known_hosts:7',
      ].join('\n'),
    );
  });
});

describe('the prompt surface: a masked input (F-2306, F-2307)', () => {
  it('F-2306: a verification code question has its English placeholder in every language', async () => {
    const context = setup();
    await question(context, 1, 'Verification code:');
    deepStrictEqual(context.editor.last().request, {
      placeholder: 'Enter verification code',
    });
  });

  it('F-2306 AC-1: a password question is a masked input with its own placeholder', async () => {
    const context = setup();
    await question(context, 1, PASSWORD_TEXT);
    deepStrictEqual(
      [context.editor.last().kind, context.editor.last().request],
      ['input', {placeholder: '<Enter password for user@box>'}],
    );
  });

  it('F-2306: the typed text is the answer, unchanged', async () => {
    const context = setup();
    await question(context, 3, PASSWORD_TEXT);
    context.editor.last().finish('  p@ss ');
    await settled();
    deepStrictEqual(context.lease.answers, [[3, '  p@ss ']]);
  });

  it('F-2306: cancelling the input refuses the question and gives no empty answer', async () => {
    const context = setup();
    await question(context, 3, PASSWORD_TEXT);
    context.editor.last().finish(undefined);
    await settled();
    deepStrictEqual([context.lease.refused, context.lease.answers], [[3], []]);
  });
});

/** What the password question shows when it is asked again after the answer `typed` and the lines `lines` of ssh. */
async function askedAgain(
  lines: readonly string[],
  asked = PASSWORD_TEXT,
): Promise<unknown> {
  const context = setup();
  await question(context, 1, PASSWORD_TEXT);
  context.editor.last().finish('wrong');
  await settled();
  context.lease.send({type: 'sshLines', lines: [...lines]});
  await question(context, 2, asked);
  return context.editor.last().request;
}

describe('the prompt surface: a question asked again (F-2306 6.2 step 2, F-2310 6.2 step 3)', () => {
  it('F-2306 AC-7: a password asked again after ssh said it was refused shows ssh’s line as its message', async () => {
    deepStrictEqual(
      await askedAgain(['Permission denied, please try again.']),
      {
        placeholder: '<Enter password for user@box>',
        message: 'Permission denied, please try again.',
      },
    );
  });

  it('F-2306 AC-7: the message is the last line that is not a debug line, whatever debug lines come after it', async () => {
    deepStrictEqual(
      await askedAgain([
        'Warning: something older',
        'Permission denied, please try again.',
        'debug1: Authentications that can continue: password',
        'debug2: we sent a password packet',
        'debug3: send packet: type 50',
      ]),
      {
        placeholder: '<Enter password for user@box>',
        message: 'Permission denied, please try again.',
      },
    );
  });

  it('F-2306 AC-7: a line that ends in a carriage return is shown without it, and an empty line is no message', async () => {
    deepStrictEqual(
      await askedAgain(['Permission denied, please try again.\r', '', '\r']),
      {
        placeholder: '<Enter password for user@box>',
        message: 'Permission denied, please try again.',
      },
    );
  });

  it('F-2306 AC-7: a $( in the line is escaped, so the input box draws no icon from text of the host', async () => {
    deepStrictEqual(await askedAgain(['Denied $(key) by $(account)']), {
      placeholder: '<Enter password for user@box>',
      message: 'Denied \\$(key) by \\$(account)',
    });
  });

  it('F-2306 AC-7: the control characters of the line are dropped, C0, DEL and C1 alike', async () => {
    deepStrictEqual(
      await askedAgain(['\u001b[31mDenied\u0007 \u009bnow\u007f\tagain\u0000']),
      {
        placeholder: '<Enter password for user@box>',
        message: '[31mDenied nowagain',
      },
    );
  });

  it('F-2306 AC-7: a line of controls alone says nothing, and the line before it stays the message', async () => {
    deepStrictEqual(
      await askedAgain([
        'Permission denied, please try again.',
        '\u001b\u0007',
      ]),
      {
        placeholder: '<Enter password for user@box>',
        message: 'Permission denied, please try again.',
      },
    );
  });

  it('F-2310 AC-35: with only debug lines since the answer the question has no message', async () => {
    deepStrictEqual(
      await askedAgain([
        'debug1: Authentications that can continue: keyboard-interactive',
      ]),
      {placeholder: '<Enter password for user@box>'},
    );
  });

  it('F-2310 AC-35: with no line at all since the answer the question has no message', async () => {
    deepStrictEqual(await askedAgain([]), {
      placeholder: '<Enter password for user@box>',
    });
  });

  it('F-2306 AC-1: a question with another placeholder than the one answered has no message', async () => {
    deepStrictEqual(
      await askedAgain(
        ['Permission denied, please try again.'],
        'Verification code:',
      ),
      {placeholder: 'Enter verification code'},
    );
  });

  it('F-2306 AC-1: the first question has no message, whatever ssh said before it', async () => {
    const context = setup();
    context.lease.send({
      type: 'sshLines',
      lines: ['Permission denied, please try again.'],
    });
    await question(context, 1, PASSWORD_TEXT);
    deepStrictEqual(context.editor.last().request, {
      placeholder: '<Enter password for user@box>',
    });
  });

  it('F-2306 AC-7: a question the user cancelled was not answered, so the next one has no message', async () => {
    const context = setup();
    await question(context, 1, PASSWORD_TEXT);
    context.editor.last().finish(undefined);
    await settled();
    context.lease.send({
      type: 'sshLines',
      lines: ['Permission denied, please try again.'],
    });
    await question(context, 2, PASSWORD_TEXT);
    deepStrictEqual(context.editor.last().request, {
      placeholder: '<Enter password for user@box>',
    });
  });

  it('F-2306 AC-7: lines from before the answer say nothing of the next question', async () => {
    const context = setup();
    context.lease.send({
      type: 'sshLines',
      lines: ['Permission denied, please try again.'],
    });
    await question(context, 1, PASSWORD_TEXT);
    context.editor.last().finish('wrong');
    await settled();
    await question(context, 2, PASSWORD_TEXT);
    deepStrictEqual(context.editor.last().request, {
      placeholder: '<Enter password for user@box>',
    });
  });

  it('F-2306 AC-7: the message of the third ask is the line since the second answer, not the first', async () => {
    const context = setup();
    await question(context, 1, PASSWORD_TEXT);
    context.editor.last().finish('first');
    await settled();
    context.lease.send({
      type: 'sshLines',
      lines: ['Permission denied, please try again.'],
    });
    await question(context, 2, PASSWORD_TEXT);
    context.editor.last().finish('second');
    await settled();
    context.lease.send({
      type: 'sshLines',
      lines: ['Too many authentication failures'],
    });
    await question(context, 3, PASSWORD_TEXT);
    deepStrictEqual(context.editor.last().request, {
      placeholder: '<Enter password for user@box>',
      message: 'Too many authentication failures',
    });
  });
});

describe('the prompt surface: a question that goes away', () => {
  it('F-2305: a question another window answered is taken down', async () => {
    const context = setup();
    await question(context, 1, PASSWORD_TEXT);
    context.lease.send({type: 'promptClosed', promptId: 1});
    deepStrictEqual(context.editor.last().signal.aborted, true);
  });

  it('F-2305: a question taken down gives no answer', async () => {
    const context = setup();
    await question(context, 1, PASSWORD_TEXT);
    context.lease.send({type: 'promptClosed', promptId: 1});
    await settled();
    deepStrictEqual(context.lease.answers, []);
  });

  it('F-2305: closing a question that is not shown changes nothing', async () => {
    const context = setup();
    await question(context, 1, PASSWORD_TEXT);
    context.lease.send({type: 'promptClosed', promptId: 9});
    deepStrictEqual(context.editor.last().signal.aborted, false);
  });

  it('F-2305: a lost transport takes the question down', async () => {
    const context = setup();
    await question(context, 1, PASSWORD_TEXT);
    context.lease.send({type: 'transportLost'});
    deepStrictEqual(context.editor.last().signal.aborted, true);
  });

  it('F-2305: a helper that is gone takes the question down', async () => {
    const context = setup();
    await question(context, 1, PASSWORD_TEXT);
    context.lease.send({type: 'helperGone'});
    deepStrictEqual(context.editor.last().signal.aborted, true);
  });

  it('F-2305: a lease that cannot take the answer ends the question quietly', async () => {
    const context = setup();
    context.lease.refusesAnswers = true;
    await question(context, 1, PASSWORD_TEXT);
    context.editor.last().finish('secret');
    await settled();
    deepStrictEqual(context.lease.answers, [[1, 'secret']]);
  });
});

describe('the prompt surface: an editor that cannot show a question', () => {
  it('F-2305: a pick that fails is a dismissed question', async () => {
    const context = setup();
    context.editor.failsToShow = true;
    await question(context, 4, FINGERPRINT_TEXT);
    deepStrictEqual([context.lease.refused, context.lease.answers], [[4], []]);
  });

  it('F-2306: a masked input that fails is a dismissed question', async () => {
    const context = setup();
    context.editor.failsToShow = true;
    await question(context, 5, PASSWORD_TEXT);
    deepStrictEqual([context.lease.refused, context.lease.answers], [[5], []]);
  });
});

describe('the prompt surface: waiting for another window (#253 Q12)', () => {
  it('#253 Q12: hearing that another window holds the login shows nothing, the progress shows it now', () => {
    const context = setup();
    context.lease.send({type: 'waitingForOtherWindow'});
    deepStrictEqual(context.editor.shown, []);
  });

  it('#253 Q12: a question that arrives after the wait is still shown', async () => {
    const context = setup();
    context.lease.send({type: 'waitingForOtherWindow'});
    await question(context, 1, PASSWORD_TEXT);
    deepStrictEqual(context.editor.shown.length, 1);
  });

  it('#253 Q12: the login falling to this window takes down no question', async () => {
    const context = setup();
    await question(context, 1, PASSWORD_TEXT);
    context.lease.send({type: 'loginOwned'});
    deepStrictEqual(context.editor.last().signal.aborted, false);
  });
});

describe('the prompt surface: the login started (card connect-78)', () => {
  it('contracts: the login-started notice leaves the prompts open', async () => {
    const context = setup();
    await question(context, 1, PASSWORD_TEXT);
    context.lease.send({type: 'loginStarted'});
    deepStrictEqual(context.editor.last().signal.aborted, false);
  });
});

describe('the prompt surface: ssh’s lines (card connect-66)', () => {
  it('F-2003 BR-6 item 6: the lines of ssh leave a question that is open, as they arrive every 100 ms while it waits', async () => {
    const context = setup();
    await question(context, 1, PASSWORD_TEXT);
    context.lease.send({type: 'sshLines', lines: ['debug1: waiting']});
    deepStrictEqual(context.editor.last().signal.aborted, false);
  });
});

describe('the prompt surface: its end', () => {
  it('F-2305: ending it stops listening to the lease', () => {
    const context = setup();
    context.surface.dispose();
    deepStrictEqual(context.lease.listeners.size, 0);
  });

  it('F-2305: ending it takes down the question', async () => {
    const context = setup();
    await question(context, 1, PASSWORD_TEXT);
    context.surface.dispose();
    deepStrictEqual(context.editor.last().signal.aborted, true);
  });
});

describe('the prompt surface: its log lines (card connect-144, F-2003 BR-6 item 7)', () => {
  it('F-2003 BR-6 item 7: a password question is logged with its whole text, then its answer masked', async () => {
    const context = setup();
    await question(context, 1, PASSWORD_TEXT);
    const before = [...context.logged];
    context.editor.last().finish('s3cret!');
    await settled();
    deepStrictEqual(
      [before, context.logged],
      [
        [`prompt: ${PASSWORD_TEXT}`],
        [`prompt: ${PASSWORD_TEXT}`, 'prompt answered: ***'],
      ],
    );
  });

  it('F-2003 BR-6 item 7, R-26: whatever the answer is, the line is the same and the answer is in no line', async () => {
    const answers = ['s3cret!', 'x'.repeat(60), '***', '', 'line\nbreak'];
    const lines: string[][] = [];
    for (const answer of answers) {
      const context = setup();
      await question(context, 1, PASSWORD_TEXT);
      context.editor.last().finish(answer);
      await settled();
      lines.push(context.logged.slice(1));
    }
    deepStrictEqual(
      lines,
      answers.map(() => [ANSWERED_LINE]),
    );
  });

  it('F-2003 BR-6 item 7, R-26: the answer is in no logged line unless the answer is the mask itself', async () => {
    const context = setup();
    await question(context, 1, PASSWORD_TEXT);
    context.editor.last().finish('s3cret!');
    await settled();
    deepStrictEqual(
      context.logged.filter(line => line.includes('s3cret!')),
      [],
    );
  });

  it('F-2003 BR-6 item 7: a dismissed question is logged as dismissed', async () => {
    const context = setup();
    await question(context, 1, PASSWORD_TEXT);
    context.editor.last().finish(undefined);
    await settled();
    deepStrictEqual(context.logged.slice(1), [DISMISSED_LINE]);
  });

  it('F-2003 BR-6 item 7: a question the editor could not show is logged as dismissed', async () => {
    const context = setup();
    context.editor.failsToShow = true;
    await question(context, 1, PASSWORD_TEXT);
    deepStrictEqual(context.logged.slice(1), [DISMISSED_LINE]);
  });

  it('F-2003 BR-6 item 7: a question ssh drops is logged as closed unanswered, and one that is not open adds nothing', async () => {
    const context = setup();
    await question(context, 1, PASSWORD_TEXT);
    context.lease.send({type: 'promptClosed', promptId: 9});
    const before = context.logged.length;
    context.lease.send({type: 'promptClosed', promptId: 1});
    await settled();
    deepStrictEqual([before, context.logged.slice(1)], [1, [CLOSED_LINE]]);
  });

  it('F-2003 BR-6 item 7: a host-key question is logged with its whole text', async () => {
    const context = setup();
    await question(context, 1, FINGERPRINT_TEXT);
    deepStrictEqual(context.logged, [`prompt: ${FINGERPRINT_TEXT}`]);
  });
});
