# Extension Pack release 1 notes: the list the release notes are built from

Each entry is worded for users, then cites where it comes from. A deviation from the spec lives here and nowhere else:
the catalogue allows a reason only on `core` and `deferred` rows (dike on #931).

Ships as 0.1.0 (#3368). The user-facing text is `docs/remote-extensionpack/CHANGELOG.md` (ruling-3366-release-notes),
outside the package, which ships no changelog (F-9002 BR-11, AC-1); it is the GitHub release body of the pack's tag:
each entry's headline, worded as a product fact under "Known limits", with no id, ruling or comparison. The mapping to
the rulings stays here.

## Deviations

- **The pack's name and description are in English in every display language.**
  - F-9001 AC-4 and BR-4 ask for a translated description in each of the 13 other bundles (D-56; spec question on
    remote-oss/remote-extensionpack #5). Rows: `ruling-d56-english`.
  - F-9001 AC-4 and AC-17 ask for translated display names. They come with the translation release (our own reviewed
    machine translation, #2880; D-56 as amended 2026-11-29), and 0.1.0 ships the English name and the pseudo-locale's
    only (`ruling-3399-pack-names`). Both criteria are `todo` until the translation release (#2880); AC-4's unit row
    and AC-17's narrowed acceptance row stay cited for the English half.

- **The readme makes no statement about any other publisher's packs beyond the install advice.** The advice is the
  Installation bullet that says an extension pack or an extension that lists another publisher's Remote Development
  extensions installs those, not this family's.
  - F-9002 AC-7 and BR-3 ask for a statement that the pack and its members are not another publisher's (D-56: no notice
    of affiliation anywhere; D-59; spec question on remote-oss/remote-extensionpack #6). Rows:
    `ruling-d56-affiliation`.

## Post-publish checks

A one-off checklist against the real gallery after the first publish. It is not a release gate: no field of the pack
decides these outcomes (`extension pack: after publication (post-publish check)` in the coverage file).

- **F-9101 AC-7:** install the pack in an empty profile of VSCodium; the members Dev Containers and Remote - SSH are
  active in the same window, with no reload, as soon as the install ends.
- **F-9901 AC-11:** look up each id the release's `extensionPack` lists on Open VSX; each is found with a version whose
  `engines.vscode` accepts the lowest editor version the project supports.
- **F-9901 AC-19:** for the first release, `extensionPack` lists exactly Dev Containers then Remote - SSH (proved by the
  manifest row of F-9101 AC-1). For a later release, compare the list with the family members published on Open VSX
  before it: every one that is published with a compatible version is listed, and none that is not (no WSL before it is
  published, no `remote-oss.remote-server` while Remote - Tunnels is not built or not published).
- **F-9901 AC-20:** once a second release that adds a member exists, update an earlier release of the pack to it in
  VSCodium (the update or Install Specific Version); the new member is installed by the update and the members
  already installed are not reinstalled.
