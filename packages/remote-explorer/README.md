# Remote Explorer

<img src="../../assets/icons/remote-explorer.png" width="96" align="right" alt="">

Every remote target in one view: SSH hosts, containers and WSL distros, one click away.

Remote Explorer adds a view to the editor's side bar that lists the places you can connect to. Your SSH hosts are there,
each with the folders you opened on it, most recent first, and a click opens one in the current window or in a new one.

This extension is under development; its features arrive in coming releases.

## Get started

Remote Explorer comes with [Remote - SSH](../remote-ssh#readme), so installing that extension from Open VSX brings it
along. Open the **Remote Explorer** view in the side bar, and connect to a host from its row.

## Good to know

- Remote Explorer collects no telemetry.
- Running it beside another Remote Explorer extension isn't supported: when one is installed and enabled, this one
  stands down and shows a warning.
- Extension packs that list another Remote Explorer extension don't install this one. Install it directly.

## License

MIT. See [LICENSE](LICENSE).

<details>
<summary>For maintainers</summary>

| | |
|---|---|
| Maintainers | remote-oss |
| Features | the package manifest: identity, activation event, the view, and the Refresh and connect commands |
| Components | `explorer.package` (manifest, string tables, identifiers) and activation (`src/activation.ts`, `src/window-activation.ts`, `src/extension.ts`, `src/web-extension.ts`); `src/model/` (the SSH group's rows and the connected marker); `explorer.targets-view` (`src/view/`: the companion calls, the targets, the tree adapter) |
| Allowed imports | `lib-authority`, `lib-companion`, `lib-identifiers`, `lib-product`, `lib-standdown`; `vscode` and `node:` modules in `src/extension.ts` only; `src/web-extension.ts` imports `vscode` only (no `node:` module, no `lib-authority`, no `lib-product`) |
| Coverage exclusions | `src/extension.ts` and `src/web-extension.ts`: they load the `vscode` module, which exists only in the extension host |

</details>
