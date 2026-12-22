# For maintainers

| | |
|---|---|
| Maintainers | remote-oss |
| Features | the `ssh_config` language and its file associations; activation and extension kind; package identity and localization; syntax highlighting; language configuration; keyword completion with documentation; the tunnel template; completion at other positions |
| Components | `sshedit.package` (manifest, string tables, README, licences), `sshedit.language` (`language-configuration.json`, `syntaxes/`), `sshedit.completion` (`src/`) |
| Allowed imports | `vscode` in `src/extension.ts` only (the adapter takes the API as a parameter); no extension, no library at run time |
| Coverage exclusions | `src/extension.ts`: it loads the `vscode` module, which exists only in the extension host |
