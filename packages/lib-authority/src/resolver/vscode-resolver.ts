/**
 * @fileoverview The editor behind the resolver host: the one module of the host that touches `vscode`. It is only
 * imported for its types, so it loads without the editor, and the editor's classes and enums are taken from the
 * `editor` it is given.
 */

import type * as vscode from 'vscode';
import type {
  EditorResolver,
  ExecServerHandle,
  PhaseName,
  ProgressPort,
  ResolvedConnection,
  ResolverEditor,
} from './host.ts';
import {phaseMessage} from './progress-message.ts';

/** What the extension decides about its editor adapter. */
export interface ResolverEditorOptions {
  /** The command the progress's "(details)" link runs; registered by the extension, never contributed. */
  detailsCommand: string;
  /** The tooltip of the "(details)" link of the stage named `stage` as it is now, read at each report; none keeps the editor's own. */
  detailsTitle?: (stage: PhaseName) => string | undefined;
  /** The source of the window's candidate ports that the resolver declares to the editor; none keeps the editor's default. */
  candidatePortSource?: 'output';
}

/** The editor's result for a resolved connection: its address, with the options and tunnel facts set on it. */
function resultOf(
  editor: typeof vscode,
  connection: ResolvedConnection,
): vscode.ResolverResult {
  const result: vscode.ResolverResult = Object.assign(
    new editor.ResolvedAuthority(
      connection.host,
      connection.port,
      connection.connectionToken,
    ),
    {
      extensionHostEnv: {...connection.extensionHostEnv},
      environmentTunnels: [
        ...connection.environmentTunnels,
      ] as vscode.TunnelDescription[],
    },
  );
  if (connection.isTrusted !== undefined) {
    result.isTrusted = connection.isTrusted;
  }
  return result;
}

/** What the host takes of the editor's context for a resolve: the attempt, and the outer authority's exec server when there is one. */
function hostContextOf(context: vscode.RemoteAuthorityResolverContext): {
  resolveAttempt: number;
  execServer?: ExecServerHandle;
} {
  return {
    resolveAttempt: context.resolveAttempt,
    ...(context.execServer === undefined
      ? {}
      : {execServer: context.execServer}),
  };
}

/**
 * The resolver the editor calls: each resolve through the host. It gives the editor no tunnel factory and no tunnel
 * features: core then builds the window's forwards itself, through the server connection, with its own defaults
 * (the host-side connection of a forwarded port is the server's). When the extension declares one, it also gives the
 * source of the window's candidate ports.
 */
function editorResolverOf(
  editor: typeof vscode,
  resolver: EditorResolver,
  options: ResolverEditorOptions,
): vscode.RemoteAuthorityResolver {
  const editorResolver: vscode.RemoteAuthorityResolver = {
    resolve: async (authority, context) =>
      resultOf(
        editor,
        await resolver.resolve(authority, hostContextOf(context)),
      ),
  };
  const {resolveExecServer} = resolver;
  if (resolveExecServer !== undefined) {
    // The exec server is the extension's, built to the editor's proposed shape, which the host holds as an object.
    editorResolver.resolveExecServer = async (authority, context) =>
      (await resolveExecServer(
        authority,
        hostContextOf(context),
      )) as vscode.ExecServer;
  }
  if (options.candidatePortSource === 'output') {
    editorResolver.candidatePortSource = editor.CandidatePortSource.Output;
  }
  const {canonicalPath} = resolver;
  if (canonicalPath !== undefined) {
    editorResolver.getCanonicalURI = async uri => {
      if (uri.scheme !== 'vscode-remote') {
        return undefined;
      }
      const answer = await canonicalPath(uri.authority, uri.path);
      if (answer === undefined) {
        return undefined;
      }
      return typeof answer === 'string'
        ? editor.Uri.file(answer)
        : editor.Uri.from(answer);
    };
  }
  return editorResolver;
}

/** The progress of a connect as a notification, with the details link in front of each stage that has it. */
function progressOf(
  editor: typeof vscode,
  options: ResolverEditorOptions,
): ProgressPort {
  return {
    withProgress: (request, task) =>
      Promise.resolve(
        editor.window.withProgress(
          {
            location: editor.ProgressLocation.Notification,
            title: request.title,
            cancellable: request.cancellable,
          },
          async (progress, token) => {
            const cancelled = token.onCancellationRequested(() => {
              cancelled.dispose();
              request.onCancel();
            });
            try {
              return await task((text, details, increment, stage) => {
                progress.report({
                  message: phaseMessage(
                    text,
                    details,
                    options.detailsCommand,
                    stage === undefined
                      ? undefined
                      : options.detailsTitle?.(stage),
                  ),
                  ...(increment === undefined ? {} : {increment}),
                });
              });
            } finally {
              cancelled.dispose();
            }
          },
        ),
      ),
  };
}

/** The window's workspace file, else its first folder, as a URI string; nothing for a window without either. */
function workspaceOf(editor: typeof vscode): string | undefined {
  const workspace =
    editor.workspace.workspaceFile ??
    editor.workspace.workspaceFolders?.[0]?.uri;
  return workspace?.toString();
}

/** The resolver host's view of the editor. */
export function resolverEditorOf(
  editor: typeof vscode,
  options: ResolverEditorOptions,
): ResolverEditor {
  return {
    registerRemoteAuthorityResolver: (authorityPrefix, resolver) =>
      editor.workspace.registerRemoteAuthorityResolver(
        authorityPrefix,
        editorResolverOf(editor, resolver, options),
      ),
    progress: progressOf(editor, options),
    startTimer: (milliseconds, callback) => {
      const timer = setTimeout(callback, milliseconds);
      return () => {
        clearTimeout(timer);
      };
    },
    notAvailable: (message, handled) =>
      editor.RemoteAuthorityResolverError.NotAvailable(message, handled),
    temporarilyNotAvailable: message =>
      editor.RemoteAuthorityResolverError.TemporarilyNotAvailable(message),
    windowId: () => editor.env.sessionId,
    windowWorkspace: () => workspaceOf(editor),
    windowAuthority: () => editor.env.remoteAuthority,
    reloadWindow: () =>
      editor.commands.executeCommand('workbench.action.reloadWindow'),
    closeRemote: () =>
      editor.commands.executeCommand('workbench.action.remote.close'),
  };
}
