# The schemas of devcontainer.json, for offline runs

The editor's own JSON support associates `devcontainer.json` with the dev container specification's schema on GitHub,
and that schema refers to three more. The acceptance launches of Dev Containers give each of the four to the editor
inline in the `json.schemas` user setting, under the same URL, so no row downloads them, and a registry's rate limit
can't change what the Problems panel shows.

| File | Source | Licence |
|---|---|---|
| `devContainer.schema.json` | the dev container specification, `devcontainers/spec` at `c95ffeed1d059abfe9ffbe79762dc2fa4e7c2421`, `schemas/devContainer.schema.json` | MIT (`LICENSE-devcontainers-spec`) |
| `devContainer.base.schema.json` | the same, `schemas/devContainer.base.schema.json` | MIT (`LICENSE-devcontainers-spec`) |
| `devContainer.codespaces.schema.json` | VS Code OSS, `microsoft/vscode` at `3fe34d0215830712b9257aa288d3df8a8c245822`, `extensions/configuration-editing/schemas/devContainer.codespaces.schema.json` | MIT (`LICENSE-vscode`) |
| `devContainer.vscode.schema.json` | the same, `extensions/configuration-editing/schemas/devContainer.vscode.schema.json` | MIT (`LICENSE-vscode`) |

The files are unchanged copies. To update them, copy the four files again from those paths and update the commits in
this table.
