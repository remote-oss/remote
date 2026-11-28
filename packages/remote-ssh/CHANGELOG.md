# Changelog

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

- **Remote - SSH installs in editors from version 1.125.0 on.**
- **When the editor hasn't enabled the proposed APIs that Remote - SSH needs, Connect to Host... opens no window.** The
  window you ran it from shows the notification that says how to enable them. A window opened directly on an SSH host
  shows the same notification in its notification centre, and the editor's own offer to install an extension appears
  beside it.
- **"Open Setting" in the dialog that says the editor names no server source opens your user settings file at the
  setting.** Nothing is written to the file.
- **A host key that isn't known yet is asked in the editor, in every connection mode.** The progress notification shows
  first where there is one, then a pick with the key's fingerprint in its title, the placeholder "Are you sure you want
  to continue?", and Continue and Cancel. With `remote.SSH.showLoginTerminal` on, the question stays in the terminal.
- **Dismissing the password question in the window that New Window on Active Host opens fails that window** with
  "Permission denied (password,keyboard-interactive)". The window you ran the command from is unchanged.
- **A host that refuses TCP forwarding fails the connection at once, with a dialog.** Its reason is "TCP port forwarding
  appears to be disabled on the remote host…", with the mitigations for it. When the refusal comes from the local `ssh`
  after a changed host key was accepted, the reason is "Port forwarding is disabled", in every mode.
- **A startup file on the host that reads a line from the terminal fails the connect within a few seconds** with "Could
  not establish connection to <host>.", and the log says the SSH session ended before the host reported its platform. A
  startup file that sleeps past the connect timeout gets the timeout dialog.
- **A pre-connection script that a signal ends fails the connect with "ended by a signal"**, in the dialog and the log.
- **A pre-connection script that is still running when the connect stops waiting for it is left to finish.** After five
  minutes the connect fails; the script isn't stopped, and an "Allow" given after that runs nothing.
- **`remote.SSH.serverInstallPath` accepts `~` and a path that starts with `~/`**, meaning the remote user's home. Any
  other value that doesn't start with `/` is refused.
- **With `remote.SSH.localServerDownload`, the server archive is copied over the connection the window holds, and the
  install starts once the copy has finished.** No marker file is written beside the archive, and no download folder is
  left on the host.
- **In socket mode (`remote.SSH.remoteServerListenOnSocket`), Remote - SSH keeps one server socket per host** and reuses
  it across reloads and windows.
- **A window that joins a connection another window started logs no line saying that TCP port forwarding appears to be
  disabled.** It logs the refused-channel lines the connection relays, and the window that started the connection logs
  that line. A reload of the window joins in the same way.
- **In local-server mode, on a host set as Windows** (by `remote.SSH.remotePlatform` or `remote.SSH.windowsRemotes`),
  with `remote.SSH.permitPtyAllocation` on and no `RequestTTY` in the host's entry, `ssh` writes no pseudo-terminal
  warning to the log.
- **In terminal mode, with `remote.SSH.permitPtyAllocation` on and `RequestTTY yes`, the session gets a
  pseudo-terminal**, and `ssh` writes no warning. Your `RequestTTY` is used as you wrote it.
- **The Remote - SSH log shows any run of 32 or more letters, digits, underscores or hyphens as `[redacted]`**, except
  commit and digest ids and key fingerprints, so that no token reaches the log. A path or value the log quotes can show
  such a part redacted.
- **The Extensions view's "Install Local Extensions in …" action names the host by its label, "SSH: <host>".**
- **In a new Remote - SSH window, Terminal: Select Default Profile, Debug: Select and Start Debugging and Tasks: Run Task
  show empty lists, or nothing, until a terminal has been opened in the window.** Open a terminal first.
- **When a reconnection fails, for example after a cancelled passphrase, the editor may show no "Cannot reconnect"
  dialog.** The indicator reads "Disconnected from SSH: <host>". Reload the window to connect again.
