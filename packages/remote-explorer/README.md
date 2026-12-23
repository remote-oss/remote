# Remote Explorer

<img src="../../assets/icons/remote-explorer.png" width="96" align="right" alt="">

Every remote target in one view: SSH hosts and containers, one click away.

Remote Explorer adds a view to the editor's side bar that lists the places you can connect to. Your SSH hosts are there,
each with the folders you opened on it, most recent first, and a click opens one in the current window or in a new one.

This extension is under development; its features arrive in coming releases.

## Get started

Remote Explorer comes with [Remote - SSH](../remote-ssh#readme), so installing that extension from Open VSX brings it
along. Open the **Remote Explorer** view in the side bar, and connect to a host from its row.

## The proposed API

Remote Explorer uses editor APIs that the editor enables only for the extensions you name. Add its id to
`enable-proposed-api` in the editor's `argv.json`, keeping any entries that are already in the list, then quit the editor
completely and start it again. When the APIs are missing, Remote Explorer shows a notice of its own, with a
**Configure Runtime Arguments** button that opens the right file. Only one extension of this family shows that notice in
a window, and it names every extension of the family that still needs the entry, so you may see
[Remote - SSH](../remote-ssh#readme)'s or Dev Containers' notice instead.

```json
{
  "enable-proposed-api": [
    "remote-oss.remote-explorer"
  ]
}
```

If you use Remote - SSH too, its id goes in the same list: its page has an example with both.

Each editor keeps its own `argv.json`, in its data folder under your home folder (`%USERPROFILE%` on Windows):

| Editor | The file |
|---|---|
| VS Code | `~/.vscode/argv.json` |
| VS Code Insiders | `~/.vscode-insiders/argv.json` |
| VSCodium | `~/.vscode-oss/argv.json` |
| VSCodium Insiders | `~/.vscodium-insiders/argv.json` |

## Good to know

- Remote Explorer collects no telemetry.
- Running it next to another Remote Explorer extension with the same identifiers isn't supported: this one stays
  inactive and shows one warning.
- An extension pack or an extension that lists another publisher's Remote Explorer installs that one, not this one.
  Install this extension directly.

## License

MIT. See [LICENSE](LICENSE).
