/**
 * @fileoverview The four help commands: Help, Get Started, Provide Feedback and Report Issue. The first three hand
 * their own address to the system's opener and keep no state; Report Issue opens the editor's issue reporter for
 * this extension with the issue body it names, and logs the rejection once when the editor cannot take it.
 */

import type {CommandHandler} from 'lib-identifiers';
import type {Logger} from 'lib-log';

/** The help addresses the package's help commands open, the package's own; the panel's "Review Issues" row takes the manifest's. */
export const HELP_ADDRESSES = {
  /** The address "Help" and the panel's "Read Documentation" row open. */
  documentation:
    'https://github.com/remote-oss/remote/tree/main/docs/remote-containers',
  /** The address "Get Started with Dev Containers" and the panel's "Get Started" row open. */
  getStarted:
    'https://github.com/remote-oss/remote/blob/main/docs/remote-containers/README.md',
  /** The address "Provide Feedback" opens. */
  feedback: 'https://github.com/remote-oss/remote/issues/new/choose',
} as const;

/** The English template of the text the issue reporter is prefilled with, by its string id. */
export const HELP_TEMPLATES = {
  S188: 'For bug reports please include the complete log output. (In the VS Code window: `F1` > `Dev Containers: Show Container Log`.)',
} as const;

/** What the help commands need of the editor, the log and the language. */
export interface HelpPorts {
  openExternal(address: string): PromiseLike<unknown>;
  executeCommand(
    command: string,
    ...commandArguments: unknown[]
  ): PromiseLike<unknown>;
  /** The running extension's id, which the issue reporter's Extension field takes. */
  readonly extensionId: string;
  /** The log the reporter's rejection goes to, once. */
  readonly logger: Pick<Logger, 'error'>;
  readonly translate: (template: string) => string;
}

/** The handlers of the help commands, as the identifier table names them. */
export interface HelpHandlers {
  getHelp: CommandHandler;
  getStarted: CommandHandler;
  reportIssue: CommandHandler;
  provideFeedback: CommandHandler;
}

/** The handlers of the help commands over `ports`; nothing they run keeps state. */
export function helpHandlersOf(ports: HelpPorts): HelpHandlers {
  return {
    getHelp: {
      execute: () => ports.openExternal(HELP_ADDRESSES.documentation),
    },
    getStarted: {
      execute: () => ports.openExternal(HELP_ADDRESSES.getStarted),
    },
    provideFeedback: {
      execute: () => ports.openExternal(HELP_ADDRESSES.feedback),
    },
    reportIssue: {
      execute: () =>
        Promise.resolve(
          ports.executeCommand('workbench.action.openIssueReporter', {
            extensionId: ports.extensionId,
            issueBody: ports.translate(HELP_TEMPLATES.S188),
          }),
        ).catch(() => {
          ports.logger.error(
            'the editor cannot open the issue reporter, so the issue body went nowhere',
          );
        }),
    },
  };
}
