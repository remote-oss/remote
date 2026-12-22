# For maintainers

| | |
|---|---|
| Maintainers | remote-oss |
| Features | the package manifest: identity, activation events, the seven commands, the four menu entries and the three settings; the activation with the stand-down beside the extension it stands down for; the command table the later cards fill; the output channel |
| Components | `tunnels.package` (manifest, string tables, identifiers) and activation (`src/activation.ts`, `src/commands.ts`, `src/output.ts`, `src/extension.ts`); `tunnels.proxy` (`src/proxy/`) |
| Allowed imports | `lib-standdown` in `src/activation.ts`; `vscode`, `lib-standdown` and `src/identifiers.generated.ts` in `src/extension.ts`; `lib-helper` and `lib-tunnels` in `src/proxy/` only |
| Coverage exclusions | `src/extension.ts`: it loads the `vscode` module, which exists only in the extension host |
