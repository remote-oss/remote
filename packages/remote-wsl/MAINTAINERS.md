# For maintainers

| | |
|---|---|
| Maintainers | remote-oss |
| Features | the package manifest: identity, activation events, the commands, settings, menus, the WSL Targets view and the key binding; the activation with the stand-down, the commands' registration and the machine's WSL presence; the browser entry |
| Components | `wsl.package` (manifest, string tables, identifiers) and activation (`src/activation.ts`, `src/defaults.ts`, `src/strings.ts`, `src/commands/`, `src/process/`, `src/text/`, `src/activation/`, `src/extension.ts`); `wsl.proxy` (`src/proxy/`, `src/programs/proxy-helper.ts`: the helper that holds a distro's port and the client that leases it); `wsl.web-entry` (`src/web-activation.ts`, `src/web-extension.ts`) |
| Allowed imports | `lib-helper`, `lib-identifiers`, `lib-log`, `lib-standdown`, `lib-wsl`; `vscode` and `node:` modules in `src/extension.ts` and `node:` modules in `src/process/`, `src/proxy/node-listener.ts` (`node:net`), `src/proxy/node-proxy-ports.ts` (`node:http`, `node:os`, `node:path`) and `src/programs/proxy-helper.ts` (`node:fs`) only; `src/web-extension.ts` imports `vscode` only (no `node:` module, no `lib-wsl`) |
| Coverage exclusions | `src/extension.ts` and `src/web-extension.ts`: they load the `vscode` module, which exists only in the extension host; `src/proxy/node-listener.ts`, `src/proxy/node-proxy-ports.ts` and `src/programs/proxy-helper.ts`: they open a real TCP port, call a real local HTTP port and start the helper process, which the acceptance rows prove |
