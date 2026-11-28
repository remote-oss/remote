# ADR-0008: The public surface speaks as a product and carries nothing of the process

- Status: accepted (the user, 2026-10-06, D-59; the repository rule R-85 by `remote-development`). Decision 4
  amended by the user on 2026-11-28 ("B", on #3368, relayed by hermes).
- Date: 2026-10-06
- Deciders: the user (D-59); `remote-development` (R-85); enforcement designed by `remote-architect`
- Scope: every package and every shipped surface (decision 4)
- Requirements: D-41 (display names verbatim; description, icon, README and listing ours), D-59, R-85, R-29 (UI
  strings reused verbatim), ADR-0003 (comments only where the guide requires them)

## Context

The family is designed from published specifications and built in sessions whose records, ids and vocabulary
(decision numbers, feature ids, rooms, workers, the reference) are useful inside the project and meaningless or
harmful outside it. The user decided that everything reaching the public presents the family as its own product:
"extensions that give Code - OSS and its derivatives remote development", never as a clean-room reimplementation of
another vendor's extensions, and that nothing of the process, the methodology, the sessions or the conversations
leaks. The repository was to stay private until the first release. It became public during development, and the
user amended decision 4 to match (2026-11-28).

## Decision

1. **Shipped prose is product prose.** READMEs, package descriptions, `package.nls*` and `l10n` strings,
   CHANGELOGs, documentation, code comments and JSDoc describe what the software does and how to use it. They never
   mention the reference extensions, Microsoft's extensions, a reimplementation, a clean room, a specification
   issue, a room, a session, a worker, a lab, or an internal id (`D-xx`, `R-xx`, `F-xxxx`). Test names may keep
   `F-` ids, because tests do not ship; shipped data files (`identifiers.json` is not shipped; anything that is
   carries no spec pointer).
2. **The identity card is the only source of public identity text**: display names verbatim (D-41), descriptions
   in our own words of the quality of good marketing copy, keywords, links, and one family icon designed from the
   `>_` / `$_` prompt marks. Interim values stand until the user approves the card; a verbatim-overlap check against
   the reference's listing copy runs below the wall before any copy ships.
3. **Code names what things are, not where they came from.** A field that names the extension a package stands
   down for is `standsDownFor`, never `reference`; a comment explains an invariant, never a provenance.
4. **The shipped surfaces carry the product voice; the design documents don't** (amended by the user, 2026-11-28).
   The repository is public.
   - **The shipped surfaces,** which decision 1 and the lint bind:
     - the root `README.md`, `DEVELOPMENT.md` and `CONTRIBUTING.md`;
     - `assets/`;
     - `.github/`'s templates;
     - every package's manifest, `README.md`, `CHANGELOG.md`, `package.nls*` and `l10n` tables;
     - everything a VSIX contains;
     - the user guides under `docs/<extension>/`;
     - non-test code comments, by decision 1.
   - **The design documents:** `docs/architecture/` and `docs/adr/`. They stay in the public repository, outside the
     product voice and the lint, and keep their vocabulary.
   - **Superseded:** the earlier text, under which the repository stayed private through development, and the design
     documents moved to `remote-oss/remote-architecture` (or were stripped) before publication with a clean history.
     Nothing moves, and no history is rewritten.
5. **A public-surface lint** runs in CI over every shipped prose surface and over code comments: it fails on the
   forbidden framing words and on internal ids in prose, with one allow-list for code and data that must name
   products (`lib-product`'s table, licence hosts) and for third-party licence texts (`ThirdPartyNotices`). The
   grep of the first review (reference, Microsoft, ms-vscode, clean-room, reimplement, spec, F-/R-/D- ids,
   session, worker, lab, dirty, orchestrat) is its starting list; "session" does not apply to UI string values (`package.nls*.json`, `l10n`), where the reused strings say "previous session" (ruled 2026-10-09), and "conformance" is not on the list.
6. **Trademark and third-party notices** live in `NOTICE` or `ThirdPartyNotices.txt`, never in a README; whether a
   trademark notice is wanted at all is the user's (open, 2026-10-06).

## Options considered

| Option | For | Against |
|---|---|---|
| Product voice everywhere, lint-enforced, private until release (chosen) | One rule, checkable; nothing to clean up at release except the move of the design documents | The lint needs an allow-list; some precision in comments is lost (no issue pointers) |
| Disclose the method in the README | Transparency | The user decided against; it frames the product by another vendor's |
| Public repository from the start | Early visibility | Every design document and ruling would be public; the move would be a rewrite instead of a split |

## Consequences

- The remote-ssh-edit package (PR #21) is the model: its README, strings, grammar comments and JSDoc were rewritten
  to this rule before merge.
- Every coding brief states the voice rule; every review greps the shipped surfaces; the lint replaces the manual
  grep as soon as a coding worker builds it (next tooling PR).
- `identifiers.json` keeps its `source` field (a spec pointer) because `.vscodeignore` excludes it; the lint checks
  that it never reaches a VSIX.
- A manifest's fidelity test compares the manifest with the identifier inventory, which lives in the spec repository.
  The copy under `packages/<x>/test/fixtures/identity-inventory.json` is GENERATED and STRIPPED (ruled 2026-10-09):
  it holds only the fields the test compares (ids, schemas, strings, forms, menus, activation events, remoteHelp,
  context keys, internal ids with role and kind, counts) and none of `spec`, `note`, `basis`, `standsDownFor` or any
  provenance field; the generator under `tools/` takes the source path as an argument and writes no path into the
  file; `check-public-surface` scans the fixture's values like any shipped string table.
- The design documents keep their vocabulary and stay in the public repository, outside the product voice (decision 4,
  as amended).

## Check

CI: the public-surface lint over the shipped surfaces of decision 4. Decision 4's list is the binding one, and the
lint's file set follows it. On 2026-11-28 the lint doesn't yet read the root `README.md`, `DEVELOPMENT.md`,
`assets/**/*.svg` or `packages/*/icon.svg`: #3371 adds `packages/*/icon.svg`, and #3375 adds the other three before
v0.1.0's tags. With those, it covers:
- the root `README.md`, `DEVELOPMENT.md` and `CONTRIBUTING.md`;
- `assets/**/*.svg` and `packages/*/icon.svg`;
- `packages/*/README.md` and `CHANGELOG*`;
- `package.json` descriptions and keywords, `package.nls*.json` and `l10n/*.json`;
- `syntaxes/*` and `language-configuration.json`;
- all non-test source comments;
- `docs/<extension>/`;
- `.github/` (the pull request template).

`CONTRIBUTING.md` holds the six review questions in plain words (ruled 2026-10-09, #194). A VSIX content check makes
sure no `identifiers.json`, test, fixture or coverage file ships. There's no release step that moves documents.
