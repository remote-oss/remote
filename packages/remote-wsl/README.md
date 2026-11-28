# WSL

<img src="../../assets/icons/remote-wsl.png" width="96" align="right" alt="">

Open your Linux projects in WSL and use Linux tools from a Windows editor, without leaving it.

With WSL, the Windows Subsystem for Linux, a Linux distribution runs beside Windows on the same machine. This extension
lets a Windows editor open the folders that live in a distribution, so that the terminals, the tools and the extensions
that work on your code run on Linux, next to it.

This extension is under development; its features arrive in coming releases. It is not part of the family's first
release.

## Part of remote-oss

WSL is one of the [remote-oss](../../README.md) extensions, which bring remote development to Code - OSS and the
editors built on it. [Remote - SSH](../remote-ssh#readme) and [Dev Containers](../remote-containers#readme) are the
ones to start with today.

## License

MIT. See [LICENSE](LICENSE).

<details>
<summary>For maintainers</summary>

| | |
|---|---|
| Maintainers | remote-oss |
| Features | the package manifest: identity, activation events, the commands, settings, menus, the WSL Targets view and the key binding; the activation with the stand-down, the commands' registration and the machine's WSL presence; the browser entry |
| Components | `wsl.package` (manifest, string tables, identifiers) and activation (`src/activation.ts`, `src/defaults.ts`, `src/strings.ts`, `src/commands/`, `src/process/`, `src/text/`, `src/activation/`, `src/extension.ts`); `wsl.web-entry` (`src/web-activation.ts`, `src/web-extension.ts`) |
| Allowed imports | `lib-identifiers`, `lib-log`, `lib-standdown`, `lib-wsl`; `vscode` and `node:` modules in `src/extension.ts` and `node:` modules in `src/process/` only; `src/web-extension.ts` imports `vscode` only (no `node:` module, no `lib-wsl`) |
| Coverage exclusions | `src/extension.ts` and `src/web-extension.ts`: they load the `vscode` module, which exists only in the extension host |

</details>
