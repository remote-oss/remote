# Changelog

## Next release

- **New setting `remote.SSH.serverDownloadRedirectHosts`:** list extra hosts that a VS Code Server download may be redirected to, in your user settings, instead of editing the editor's `product.json`.
- **Fixed on Windows:** a pre-connection script that is not a `.ps1` file asks first, and fails after you allow it with the unsupported-script-type message, where it used to fail before the question; a relative path that does not resolve fails as "script not found" and is never reported as an unsupported type. The script runs in Windows PowerShell 5.1 in the editor's folder, and when PowerShell refuses to run it under your execution policy, the connection error carries PowerShell's own refusal text. The policy is not changed.
- **Fixed on Windows:** the lines a pre-connection script writes no longer reach the Remote - SSH log with a carriage return at their end.
- **Fixed on Windows:** a pre-connection script that is still running when the window reloads is no longer ended with the editor's extension host, as it is not on Linux and macOS.

### Known limits

- **On Windows, the first connection to a host asks for its platform** (Linux, Windows or macOS) instead of
  detecting it, because each window connects through its own `ssh`. Your choice is stored in
  `remote.SSH.remotePlatform`; add an entry for the host there to skip the question.

## 0.1.1

- **Fixed on Windows:** a password, passphrase or host-key question no longer ends the connect at once with "Permission denied". On a Windows client the extension now connects each window through its own `ssh`, whatever `remote.SSH.useLocalServer` says, and asks those questions in the editor, so a window may ask again although another window is already connected to the same host. The setting still applies on Linux and macOS. On Windows, `remote.SSH.externalSSH_ASKPASS` has no effect for now: it needs the shared connection, so the editor asks instead of your own program.

## 0.1.0

### What's in this release

Work on any machine you can reach over SSH as if the code were on your own disk.

Open a folder on a server, a virtual machine or the computer under your desk, and your editor works on it the way it
works on a local folder. The interface stays on your machine; the files, terminals, language servers and extensions that
need to run next to the code run on the host.

- A host list built from your SSH configuration, plus the ability to type any `user@host`.
- One shared connection per host, so a password or a host key is asked once however many windows you open.
- Prompts for host keys, passwords, passphrases and one-time codes, shown in the editor.
- A progress notification while the window connects, and a clear dialog with a reason when it cannot.
- The server that powers the remote window, downloaded and installed on the host for you, from a source you control.

### Known limits

- You need an editor of version 1.125.0 or later.
- Remote - SSH needs the proposed APIs. Until you enable them in `argv.json`, Connect to Host... opens no window, and a
  notification says how to enable them.
- If a startup file on the host reads from the terminal, such as a `read` in `.bash_profile`, the connect fails within a
  few seconds with "Could not establish connection to <host>."
- In a new window, Terminal: Select Default Profile, Debug: Select and Start Debugging and Tasks: Run Task show empty
  lists until you have opened a terminal. Open one first.
- When a reconnection fails, for example after you cancel a passphrase, you may see no "Cannot reconnect" dialog, and
  the status bar reads "Disconnected from SSH: <host>". Reload the window to connect again.
- The interface is in English in every display language.

### Good to know

- You answer a host key that isn't known yet in the editor, from a pick that shows the key's fingerprint. With
  `remote.SSH.showLoginTerminal` on, you answer it in the terminal.
- If the host refuses TCP forwarding, the connect fails at once, with a dialog that says how to allow it.
- If you dismiss the password question in a window that New Window on Active Host opened, that window fails with
  "Permission denied". The window you started from is unchanged.
- A pre-connection script that a signal ends fails the connect. One that is still running after five minutes is left to
  finish, and the connect fails.
- `remote.SSH.serverInstallPath` accepts `~` and paths that start with `~/`, for your home folder on the host.
- With `remote.SSH.localServerDownload`, the server is copied over your connection and installed once the copy is
  complete, and no marker file or download folder of the copy is left on the host.
- In socket mode, one server socket per host is reused across reloads and windows.
- "Open Setting" in the dialog about the server's download source opens your user settings file at the setting.
- The log shows any run of 32 or more letters, digits, `_` or `-` as `[redacted]`, except commit ids, digests and key
  fingerprints, so that no token reaches it.
