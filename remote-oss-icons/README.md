# remote-oss extension icons

Eight icons, one per extension, with the organization mark and a README hero. Each icon is a round badge with a ring edge and a two-tone pictogram on a colour of its own.

## What is here

- `packages/<folder>/icon.png`: the icon at 256 × 256, laid out like the repository so the tree can be copied over `packages/`.
- `source/<folder>.svg`: the vector sources.
- `large/<folder>-512.png`: 512 × 512 copies for READMEs and listings.

| Folder | Extension | Pictogram | Badge colour |
|---|---|---|---|
| `remote-extensionpack` | Remote Development | Satellite dish | `#0E9F77` |
| `remote-containers` | Dev Containers | Shipping container | `#E2552B` |
| `remote-ssh` | Remote - SSH | Key | `#CF8A00` |
| `remote-ssh-edit` | Remote - SSH: Editing Configuration Files | Gear with a keyhole | `#6B4FD8` |
| `remote-explorer` | Remote Explorer | Compass | `#C9357F` |
| `remote-wsl` | WSL | Penguin in a window | `#1C7FD6` |
| `remote-server` | Remote - Tunnels | Road into a hillside tunnel | `#4A5868` |
| `remote-repositories` | Remote Repositories | Git branch in a cloud | `#5E9C1E` |

## Wiring an icon into a package

1. Copy `packages/<folder>/icon.png` to the package root.
2. Add `"icon": "icon.png"` to the package's `package.json`.
3. Add `!icon.png` to the package's `.vscodeignore`, which leaves everything out unless it is listed.

`tools/vsix-rules.ts` already checks that a declared icon is a PNG and is in the VSIX.
`remote-wsl` has no `.vscodeignore` yet and `remote-server` is still a placeholder manifest, so those two icons wait for their packaging.
`remote-repositories` is not a folder in the repository yet; the name follows the layout rule that a folder is named after its extension id.

The badge colours also work as `galleryBanner.color` (with `"theme": "dark"`) if the listing header should match the icon.

## Organization mark

A satellite inside a ring made of the eight badge colours.

- `org/avatar-transparent-500.png`: the round mark at 500 × 500 on a transparent background. This is the one to upload as the GitHub organization picture, since it works on light and dark pages.
- `org/avatar-square-500.png`: the mark on a full-bleed dark square, for places that need an opaque picture.
- `org/mark-round-512.png`: the round mark at 512 × 512, sized like the large extension icons.
- `org/avatar-square.svg` and `org/mark-round.svg`: the vector sources.

## README hero

- `hero/hero.png`: 2000 × 700, with rounded transparent corners so it sits on light and dark pages.
- `hero/hero.svg`: the vector source. Its text is converted to outlines, so it needs no font.

```html
<p align="center">
  <img src="hero.png" width="100%" alt="remote-oss: remote development for Code - OSS and the editors built on it">
</p>
```

The wordmark and the line under it are part of the image. The line is trimmed from the first sentence of the repository README.

## Regenerating a PNG

```sh
rsvg-convert -w 256 -h 256 source/remote-ssh.svg -o packages/remote-ssh/icon.png
```
