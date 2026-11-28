# Remote - SSH: Editing Configuration Files

<img src="../../assets/icons/remote-ssh-edit.png" width="96" align="right" alt="">

Highlighting and completion for SSH config files, with every keyword documented as you type.

It comes with [Remote - SSH](../remote-ssh#readme), and it is just as useful on its own, for anyone who edits
`~/.ssh/config` by hand.

## What you get

- Syntax highlighting for `ssh_config` files.
- Keyword completion, with the OpenSSH manual's wording for each keyword as you type.
- A snippet that sets up a port forward.

## Get started

1. Install the extension.
2. Open `~/.ssh/config`, or a file named `ssh.config`.
3. Start typing a keyword at the beginning of a line.

## Requirements

None beyond the editor.

## Settings and commands

This extension contributes no settings or commands.

## Part of remote-oss

Part of remote-oss, a collection of extensions that bring remote development to Code - OSS and the editors built on
it; install the Remote Development pack to get all of them.

## Support

The keyword help in this extension is the OpenSSH manual's own text, so `man ssh_config` has the full story on any
keyword. The guides for the rest of the family are in the
[project repository](https://github.com/remote-oss/remote#readme).

## License

MIT. The keyword documentation includes text from the OpenSSH manual page ssh_config(5), under the OpenSSH licence
in [NOTICE.md](NOTICE.md).

<details>
<summary>For maintainers</summary>

| | |
|---|---|
| Maintainers | remote-oss |
| Features | the `ssh_config` language and its file associations; activation and extension kind; package identity and localization; syntax highlighting; language configuration; keyword completion with documentation; the tunnel template; completion at other positions |
| Components | `sshedit.package` (manifest, string tables, README, licences), `sshedit.language` (`language-configuration.json`, `syntaxes/`), `sshedit.completion` (`src/`) |
| Allowed imports | `vscode` in `src/extension.ts` only (the adapter takes the API as a parameter); no extension, no library at run time |
| Coverage exclusions | `src/extension.ts`: it loads the `vscode` module, which exists only in the extension host |

</details>
