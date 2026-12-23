# Development

How this repository is laid out, and the commands that build it and check it. For what the extensions do and
how to use them, start at the [README](README.md).

## Layout

One repository, one package per extension and per shared library.

| Path | What it holds |
|---|---|
| `AGENTS.md` | The clean-side rules. Read them before anything else. |
| `docs/architecture/` | The design: context, containers, components, traceability, build order. |
| `docs/adr/` | Architecture decision records. |
| `packages/` | One folder per extension and per shared library ([layout](docs/architecture/layout.md)). |
| `tests/conformance/` | The conformance runner and how the suites are run against our builds. |
| `tools/` | Repository tools (`check-layout`, `check-public-surface`). |

## Tooling

Node.js (the version in `.node-version`) and pnpm (the version in `package.json`). From a fresh clone:

```sh
pnpm install --frozen-lockfile
pnpm check-layout && pnpm check-identifiers && pnpm check-public-surface && pnpm check-licences && pnpm lint:shell   # shellcheck
pnpm typecheck && pnpm lint && pnpm format:check
pnpm test:unit && pnpm dupes && pnpm dead && pnpm coverage
pnpm package
```

`pnpm identifiers` writes each extension's git-ignored `src/identifiers.generated.ts`, and its git-ignored locale
tables (`package.nls.<locale>.json` and `l10n/bundle.l10n.<locale>.json`), which `tools/locale-tables.ts` generates from
the default tables and the hand-written `translations/<locale>.json`. The scripts that read them (`typecheck`, `lint`,
`test:unit`, `build`, `dead`, `coverage`) run it first, and `package` runs `build` first, so every script works on a
cold tree. CI runs the same scripts. Run `pnpm identifiers` once before `npx mocha <file>` on a fresh clone.

`pnpm lint` lints as CI's lint job does: each shard that job runs, read from `ci.yml`, one after another, each in a node
process of its own with `lint:shard`'s heap (`tools/lint-shard.ts --every`). One eslint process over the whole
repository no longer fits that heap (#5513).

`tools/known-reds.json` lists the rows that are red on main, each with the open issue that owns it. The pull request
that closes such an issue removes that issue's entries itself, and `pnpm check-known-reds` passes on its tree. The
`closing-known-reds` workflow fails a pull request that closes an issue whose entries are still listed: it reads the
issues the pull request closes from GitHub, its closing keywords and the issues linked to it by hand. An issue with
entries is closed by that pull request only, never by hand (decision 12e6ca7). Every 15 minutes `known-reds-reopen` opens
again each closed issue that main's list still names, with one comment listing its entries (decision 187083b).

Before asking for review, run `pnpm gate:local`: the steps of CI's `checks` job as `ci.yml` lists them, the unit suite,
coverage, and the acceptance launches the change reaches (`--no-acceptance` leaves those out). It runs every step even
after one fails, exits non-zero if any did, and prints a digest to paste into the pull request, ending with the rows the
change adds, each to be given the mutation that turns it red. A local run is not evidence for a merge: the release
train is.

`pnpm check-consumed` fails on a contributed setting, command or view that no production source consumes: it reads
the generated identifier tables, decides a reference with the TypeScript checker, finds the modules only tests
import with a production-mode knip run, and reports them against the one allowlist `tools/unconsumed-allowlist.json`,
whose entries name the key, the issue that wires it, and which release or part of the work it belongs to. On the tag of a release the check runs
`--consumed --release`, where every entry without a recorded decision must be wired already.

The acceptance runs whose launches start the CLI-source editor serve the pinned CLI archives (`CLI_ARCHIVES` in
`tools/acceptance-downloads.ts`), which are fetched with `REMOTE_OSS_CLI_ARCHIVES_TOKEN`. On a machine without that token,
`HARNESS_CLI_ARCHIVES_DIR` names an absolute folder, read-only to the user that runs, holding the pinned files by their
names (`cli-<platform>.tar.gz`): the run copies each into its own download cache, checks the sha256 of the copy against
the pin at every use, and never asks for the token or downloads. It refuses when the folder or a pinned file is writable
by that user, a pinned file is missing or does not match, or `CI` or `GITHUB_ACTIONS` is set. **A run that took its
archives from this folder is for iterating and is not evidence**: only CI's runs, with the archives fetched from their
repository, are.

The design documents are in `docs/architecture` and `docs/adr`. They record how the extensions are built and why, and no
extension package carries them.
