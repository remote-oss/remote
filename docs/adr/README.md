# Architecture decision records

One file per decision, `NNNN-short-title.md`, copied from [0000-template.md](0000-template.md). Numbers are never
reused. An accepted ADR is changed only by a new ADR that supersedes it. Decisions that belong to the user (scope,
money, licensing, public identity) are recorded in the family register first; the ADR cites the D-xx or R-xx number
and does not re-decide it.

| ADR | Title | Status |
|---|---|---|
| [0002](0002-language-and-toolchain.md) | TypeScript, pnpm workspaces and esbuild for every package | accepted (D-49) |
| [0003](0003-coding-standards.md) | Google TypeScript style, enforced by lint and coverage gates | accepted |
| [0004](0004-ssh-transport-native-openssh.md) | The SSH transport is the native OpenSSH client | accepted (D-51) |
| [0005](0005-reuse-of-open-source-components.md) | Reuse existing open-source components (dev container CLI, the editor CLI) | accepted (R-76) |
| [0006](0006-product-driven-artefact-resolution.md) | The running editor's product.json drives server and CLI resolution | accepted (decisions 3 and 8 revised 2026-11-02, D-105; decision 7 amended 2026-12-02, #3738) |
| [0007](0007-editor-version-floor.md) | The editor version floor is 1.125, the recorded version stays 1.139.1, and proposed API is pinned to the floor | accepted (amended 2026-10-20, D-102; 2026-11-02, D-106) |
| [0008](0008-public-surface-and-voice.md) | The public surface speaks as a product and carries nothing of the process | accepted (D-59, R-85) |
| [0009](0009-dev-container-cli-bridge.md) | Drive the dev container CLI as a pinned, spawned program, and bend it without forking | accepted |
| [0010](0010-output-read-only-through-markers.md) | What we read from a shell or a program is read only through our markers or its documented form | accepted |
| [0011](0011-lifecycle-runs-in-a-terminal.md) | Lifecycle commands run in a real terminal, through the editor's own node-pty | accepted (the user, 2026-10-16); amended 2026-12-10 |
| [0012](0012-lifecycle-pty-on-macos.md) | Lifecycle commands run in a real terminal on macOS too | accepted (the user, 2026-10-16) |
| [0013](0013-platform-split.md) | Platform differences are data behind the existing seams, built and unit-tested on Linux before a host exists | accepted (D-105) |
| [0014](0014-dev-tunnels-protocol-source.md) | The tunnel service and its host speak the dev tunnels protocol, read from its MIT code | accepted (the user, 2026-11-22, D-107) |
| [0015](0015-relay-language.md) | The tunnel relay is written in TypeScript on dev-tunnels-ssh, with Rust as the fallback | accepted (T.6, 2026-11-23) |
| [0016](0016-host-agent-build.md) | The tunnel host agent is our own TypeScript program on the dev tunnels SDK and lib-server | accepted (2026-11-24) |
| [0017](0017-publication-channels-and-versions.md) | Releases take even minors and are the user's to publish; pre-releases take odd minors and publish themselves from a green main | accepted (2026-12-08; the user, on #3368 §1) |
| [0018](0018-windows-programs-by-absolute-path.md) | A Windows-side program starts by an absolute path, never one found in the current folder | accepted on merge (athena and proteus, 2026-12-09, #5275) |

Planned, in this order (titles may change):

1. Monorepo with one package per extension and per shared library (records D-48)
2. Language and toolchain
3. Packaging and bundling of the extensions and their libraries
4. Testing: the conformance runner as acceptance, unit tests, CI profiles
5. Error-reporting style
6. Logging and output channels
7. Identifier tables (D-14) and invented identifiers (R-27)
8. Use of proposed VS Code API
