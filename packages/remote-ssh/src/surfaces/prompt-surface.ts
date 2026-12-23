/**
 * @fileoverview The prompt surface of a connect: it listens to the notices of the connection lease, shows each
 * question `ssh` asks as the classifier chose (a pick for a host key, a masked input for everything else), and
 * answers through the lease. A question that another window answers first is taken down; a question the user
 * dismisses is refused through the lease, which refuses the rest of that ssh run by itself. While another window
 * holds the login it shows that it waits. Each question is logged with its whole text, and then with the answer
 * masked (never the answer), or as dismissed, or as closed without an answer; the questions answered in the login
 * terminal (the terminal mode) do not pass this surface and so have no such lines.
 */

import type {Logger} from 'lib-log';
import {classifyPrompt, type PromptSurface, type PromptText} from 'lib-ssh';
import type {LoginLease} from '../pipeline/connection-step.ts';
import {textOf} from './prompt-strings.ts';
import type {Translate} from './strings.ts';

/** One pick as the editor shows it. */
export interface PickRequest {
  /** The title above the choices, absent for a question with none. */
  title?: string;
  placeholder: string;
  items: ReadonlyArray<{label: string; answer: 'yes' | 'no'}>;
  /** Whether the pick stays open when the focus moves away; it closes when this is absent. */
  staysOpen?: boolean;
}

/** What the surface needs of the editor. */
export interface PromptEditor {
  /**
   * Shows a pick that closes when the user looks away, unless the request says it stays. Gives the answer of the chosen item, or undefined when the
   * user dismissed it or the signal ended it.
   */
  pick(
    request: PickRequest,
    cancellation: AbortSignal,
  ): Promise<'yes' | 'no' | undefined>;
  /**
   * Shows a masked input that stays open when the user looks away. Gives the typed text, or undefined when the user
   * cancelled it or the signal ended it.
   */
  maskedInput(
    request: {placeholder: string; message?: string},
    cancellation: AbortSignal,
  ): Promise<string | undefined>;
  /** The text for the display language of a template. */
  translate: Translate;
}

/** What one connect tells the surface about itself. */
export interface PromptSurfaceOptions {
  /** The host as the user named it, which the fingerprint question names. */
  displayHost: string;
  /** The connect's logger, the one ssh's own lines go to. */
  logger: Pick<Logger, 'info'>;
}

/** The mask logged for an answer: always three asterisks, whatever the answer was. */
const MASKED_ANSWER = '***';

/** The log line of a question shown to the user. */
function promptLine(text: string): string {
  return `prompt: ${text}`;
}

/** The log line of a question the user answered; the answer is never in it. */
export const ANSWERED_LINE = `prompt answered: ${MASKED_ANSWER}`;

/** The log line of a question the user dismissed or the editor could not show. */
export const DISMISSED_LINE = 'prompt dismissed';

/** The log line of a question that closed with no answer from this window, as when ssh dropped it. */
export const CLOSED_LINE = 'prompt closed unanswered';

/** The surface once attached: ending it takes down what it shows and stops listening. */
export interface AttachedPromptSurface {
  dispose(): void;
}

/** The lines of ssh's `-v` output, which are for the log and never a message to the user. */
const DEBUG_LINE = /^debug[123]: /;

/** Whether `code` is a C0 or C1 control character, or DEL. */
function isControl(code: number): boolean {
  return code <= 0x1f || (code >= 0x7f && code <= 0x9f);
}

/**
 * `line` as an input box may show it. The line is text of the host or of a module on it (a PAM or server message can be
 * ssh's last line), and the box draws `$(name)` as an icon and acts on terminal escapes, so the controls are dropped
 * and every `$(` is escaped.
 */
function shownLine(line: string): string {
  let kept = '';
  for (let index = 0; index < line.length; index += 1) {
    if (!isControl(line.charCodeAt(index))) {
      kept += line.charAt(index);
    }
  }
  return kept.replaceAll('$(', '\\$(');
}

/**
 * What ssh said since the last answer to a masked question. A masked question asked again with the placeholder of the
 * one answered last has ssh's last line that is not a debug line as its message, made safe to show by {@link shownLine};
 * every other question has none. ssh writes the line before the connection token exists, so there is nothing in it to
 * mask.
 */
export class RetryMessage {
  private answered: string | undefined;
  private lastLine: string | undefined;

  /** Takes in ssh's error-stream lines, in the order they came; a line with nothing left to show says nothing. */
  hear(lines: readonly string[]): void {
    for (const written of lines) {
      const line = shownLine(written);
      if (line !== '' && !DEBUG_LINE.test(written)) {
        this.lastLine = line;
      }
    }
  }

  /** The message of a masked question with `placeholder`, or undefined when it has none. */
  messageFor(placeholder: string): string | undefined {
    return placeholder === this.answered ? this.lastLine : undefined;
  }

  /** Notes that the masked question with `placeholder` was answered: the lines before the answer say nothing of the next question. */
  answer(placeholder: string): void {
    this.answered = placeholder;
    this.lastLine = undefined;
  }
}

/** The text of a prompt part in the display language. */
function describe(editor: PromptEditor, text: PromptText): string {
  return textOf(text, editor.translate);
}

/**
 * Shows one question as the classifier chooses (a pick for a host key, a masked input otherwise) and gives the user's
 * answer, or nothing when it was dismissed, the signal ended it, or the editor could not show it. A masked input has a
 * message only where `retry` has heard ssh's lines and an answer to the same question; the default has heard
 * nothing, so a caller that keeps the lines of a login hands its own `retry` in.
 */
export async function askQuestion(
  editor: PromptEditor,
  text: string,
  displayHost: string,
  cancellation: AbortSignal,
  retry = new RetryMessage(),
): Promise<string | undefined> {
  try {
    return await askUser(
      editor,
      classifyPrompt(text, displayHost),
      cancellation,
      retry,
    );
  } catch {
    // An editor that cannot show the question is the same as a user who dismissed it.
    return undefined;
  }
}

/** The answer of one shown question, as the classifier chose: a pick or a masked input. */
async function askUser(
  editor: PromptEditor,
  surface: PromptSurface,
  cancellation: AbortSignal,
  retry: RetryMessage,
): Promise<string | undefined> {
  if (surface.surface === 'maskedInput') {
    const placeholder = describe(editor, surface.placeholder);
    const message = retry.messageFor(placeholder);
    const typed = await editor.maskedInput(
      message === undefined ? {placeholder} : {placeholder, message},
      cancellation,
    );
    if (typed !== undefined) {
      retry.answer(placeholder);
    }
    return typed;
  }
  return editor.pick(
    {
      title: describe(editor, surface.title),
      placeholder: describe(editor, surface.placeholder),
      items: surface.items.map(item => ({
        label: describe(editor, item.label),
        answer: item.answer,
      })),
      staysOpen: surface.staysOpen,
    },
    cancellation,
  );
}

/** Starts showing the lease's questions. */
export function attachPromptSurface(
  lease: LoginLease,
  editor: PromptEditor,
  options: PromptSurfaceOptions,
): AttachedPromptSurface {
  const open = new Map<number, AbortController>();
  const retry = new RetryMessage();

  function settle(promptId: number, answer: string | undefined): void {
    options.logger.info(answer === undefined ? DISMISSED_LINE : ANSWERED_LINE);
    // A lease that has gone takes no answer; the connect then ends by itself.
    (answer === undefined
      ? lease.refuse(promptId)
      : lease.answer(promptId, answer)
    ).catch(() => false);
  }

  async function show(promptId: number, text: string): Promise<void> {
    const controller = new AbortController();
    open.set(promptId, controller);
    options.logger.info(promptLine(text));
    const answer = await askQuestion(
      editor,
      text,
      options.displayHost,
      controller.signal,
      retry,
    );
    open.delete(promptId);
    if (!controller.signal.aborted) {
      settle(promptId, answer);
    }
  }

  function takeDownAll(): void {
    for (const controller of open.values()) {
      controller.abort();
    }
    open.clear();
  }

  const stopListening = lease.onNotice(notice => {
    switch (notice.type) {
      case 'prompt':
        void show(notice.promptId, notice.text);
        break;
      case 'promptClosed':
        if (open.has(notice.promptId)) {
          options.logger.info(CLOSED_LINE);
        }
        open.get(notice.promptId)?.abort();
        open.delete(notice.promptId);
        break;
      case 'sshLines':
        retry.hear(notice.lines);
        break;
      case 'waitingForOtherWindow':
      case 'ownerChanged':
      case 'loginOwned':
      case 'loginStarted':
        break;
      default:
        takeDownAll();
    }
  });

  return {
    dispose: () => {
      stopListening();
      takeDownAll();
    },
  };
}
