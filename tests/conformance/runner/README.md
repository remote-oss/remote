# Conformance runner

Replays the conformance suite (`../suite/`) against a build of the extension and compares every observation with the
`expect` block recorded against the reference. The runner contains:
- the lab driver (`lab/lab.mjs`, the only code that talks to the VS Code window);
- the provisioner and fixture plugins (`encode/provision.py`, `encode/fixture.py`, `dind.py`);
- the recorder in replay mode (`encode/record.py --replay`, `encode/suite.py`);
- the case schema (`encode/schema.py`).

## What a run does

For each case, once:
- start a private Docker daemon on a copy of the engine fixture's data root;
- restore the editor fixture into a fresh VS Code profile and install the build under test;
- write the case folder, apply the profile's state scripts, start VS Code;
- drive the steps through the lab driver;
- normalize the observations and compare them with `expect`;
- tear everything down.

Results: `$CONFORMANCE_WORK/results/<suite-run>/<case>.json` (`pass`, `fail` with the differences, `not-applicable`, `not-comparable`)
and `summary.json`.

## Requirements (one Linux machine or CI runner)

| Requirement | Detail |
|---|---|
| Docker Engine | privileged containers allowed (the private daemons are `docker:dind`); the docker bridge at 172.17.0.1, where the fixture mirror listens on port 5055 |
| tools | bubblewrap (`bwrap`; shows each run's private daemon to VS Code as `/run/docker.sock`), `socat`, `python3` with PyYAML, Node.js 20+, `zsh` (the states that set the user's shell profile check it through a `zsh` login shell) |
| VS Code | the version the suite was recorded on (`recorded.vscode_version` in the cases; 1.139.1); `ENCODE_VSCODE` (the executable) and `ENCODE_CODE_CLI` (`bin/code`) if not under `/usr/share/code`. `bin/lab-code` starts it with `--enable-proposed-api=<reimplementation.extension_id>` from the package's identity file, so the build under test keeps its proposed API as the reference keeps its own through the editor's product.json (athena, 0.2 gate, remote#737) |
| display | an X display (for example Xvfb with `DISPLAY` set) |
| Git fixtures | `git` on the machine; port 9418 on 172.17.0.1 free: cases clone from `git://172.17.0.1/<repo>.git`, served there by the fixture Git server (container `encode-git`); the image the Git fixture definitions pin (`image:`), pulled by digest |
| architecture | linux/arm64 or linux/x86_64. `bin/conformance build mirror` builds the mirror definition of your machine's image platform (`../fixtures/mirror/*.yaml`: one per platform, each source pinned by its single-platform manifest digest; the x86_64 one also names the multi-platform index it comes from and checks it); engine fixtures are then built from the same definitions for your platform. A case runs only where it is valid: its `recorded.platform` or a platform `recorded.confirmed` lists; elsewhere it is `not-applicable` (see `../suite/README.md`, "Platforms") |

## Set up once

```sh
cd tests/conformance/runner/lab && npm install          # the lab driver's one dependency (playwright-core)
export CONFORMANCE_WORK=$HOME/conformance-work          # scratch space (default); NOT under /tmp (see below)
export LAB_SLOT=31 DISPLAY=:99                           # the editor fixture is captured in this slot
```

Fixtures are never shipped as tarballs: you build them from their definitions (`../fixtures/`), with pinned inputs.

### Environment

| Variable | What |
|---|---|
| `DISPLAY`, `XAUTHORITY` | the X display; under Xwayland also its authority file (GNOME: `/run/user/<uid>/.mutter-Xwaylandauth.*`) |
| `ENCODE_SLOTS` | the runner slots, for example `31-32`; each slot's window listens on port 9222 + slot |
| `CONFORMANCE_SUITE` | a suite's `tests/conformance` folder, when this runner is not the suite's own copy (the monorepo's shared runner) |
| `ENCODE_IDENTITY`, `ENCODE_RULES` | the package's identity file and encode rules; default: `identity.yaml` and `rules.json` beside the suite, else this runner's own (the monorepo keeps them in `tests/conformance/packages/<package>/`) |
| `ENCODE_WAIT_SCALE` | every case wait times this factor; default: `runner.wait_scale` in the identity file, else 1 |
| `ENCODE_WINDOW_SIZE` | the size every case's editor windows open at, `<width>x<height>` in pixels (a replay sets the recordings' `1440x900`): provisioning writes it over the profile snapshot's stored window state. Unset: the snapshot's own, or the editor's default |
| `ENCODE_VSIX_DIR` | fixture extensions a case adds by package name (default `$CONFORMANCE_WORK/vsix`); `memfs-sample.vsix` is VS Code's MIT file system provider sample (`fsprovider-sample` in microsoft/vscode-extension-samples), packaged with `vsce` |
| `ENCODE_LANGPACK_DIR` | where a case's display-language pack is downloaded once and checked (default `~/.cache/encode-langpacks`): `locale: de` is the German pack `ms-ceintl.vscode-language-pack-de` 1.131.0 from Open VSX, pinned by sha256 (MIT, the vscode-loc repository). No German pack exists for 1.132 to 1.139, so core strings newer than 1.131 stay English. The CLI that installs it is `ENCODE_CODE_CLI` |

Each window gets a private, empty `<slot>/tmp` as `TMPDIR` and its own `XDG_CONFIG_HOME` under the slot, so pickers
over the home and temp folders list what the recordings list. Provisioning never keeps the editor's
`state.vscdb.backup` files.

1. Pull every source image of your platform's mirror definition (`../fixtures/mirror/*.yaml`, the one whose `platform`
   is your machine's) at its pinned digest, and tag it with the name the file gives. For example, pull
   `mcr.microsoft.com/devcontainers/base@<digest>` and tag it `mcr.microsoft.com/devcontainers/base:alpine`
   (`bin/conformance build mirror --pull` does this for you).
2. Build in this order:
   ```sh
   bin/conformance build mirror               # a local registry (container encode-registry, 172.17.0.1:5055), your platform's
   bin/conformance build engine/base
   bin/conformance build engine/pilot-states
   bin/conformance build editor/fresh-public  # captured with no extension installed
   bin/conformance build git/<name>           # each fixtures/git/<name>/: repositories from their fast-export streams
   ```
   Git fixtures are served per run: before a case that clones over `git://`, the provisioner starts (or refreshes) the
   `encode-git` container from the pinned image and checks that it serves exactly the fixture's commits. A case whose
   repository no Git fixture lists is refused.

Case folders live under `$CONFORMANCE_WORK/workspaces`. The private daemons mount that folder at the same path,
because the extension bind-mounts a case folder from the editor's path. It must therefore not be under `/tmp`: the
`docker:dind` image mounts its own tmpfs over `/tmp` and would hide it. The runner refuses a work folder there.

Your tarballs have other hashes than the published catalogue's (`../fixtures/CATALOG.json`). A case's pin
(`engine: base@<sha12>`) resolves to your build of the same definition (same name and definition hash): see
`ENCODE_REFERENCE_CATALOG`.

## Run

```sh
ENCODE_EXTENSION=/path/to/your-extension.vsix bin/conformance run --feature F-0201 --slots 31-32
```

- `--slots`: free slot numbers (1-127; default `$ENCODE_SLOTS`, else 31-32). Slot `s` uses the window debugging port
  9222+s, the private daemon port 23750+s and the address space of `dind.address_pool(s)`. That space is in
  10.128.0.0-10.255.255.255 and overlaps no route of the machine; the daemon refuses to start otherwise.
- Cases run in parallel, one per slot. `--profile <name>` limits the run to one profile, `--case <id>` to one case.
- Profiles list `hosts: [local]`: this machine.

### The extension under test

- **Which build.** `ENCODE_EXTENSION` names it: a package file (`/path/to/your-extension.vsix`) or a
  `publisher.name@version` the editor can install by id. A profile's editor environment says
  `extensions: [under-test]`; provisioning installs `ENCODE_EXTENSION` there, by id, into a fresh profile for every
  case. Fixture extensions a case adds by package name are looked up in `ENCODE_VSIX_DIR` (default
  `$CONFORMANCE_WORK/vsix`).
- **Its companions.** `ENCODE_COMPANIONS` lists what an SSH window needs besides your build (ids or packages), and
  `ENCODE_COMPANION_IDS` their ids, space-separated, in the suite's companion order: the n-th is `${COMPANION_<n>_ID}`
  in the `extension` steps and the normalized observations. A profile with `extensions: [under-test-alone]` installs
  your build by itself and uninstalls whatever its install brought along.
- **Extension steps install from the editor's gallery.** `extension: {install: ...}` installs the way a user does in
  the Extensions view, so the editor's gallery has to serve that id; no version is pinned here.
- **Its identity.** Set `reimplementation.extension_id` in `encode/identity.yaml` to your build's id, and
  `reimplementation.display_name` to its display name. Observations are normalized before the comparison: the id
  becomes `${EXT_ID}`, the display name in notification sources `${EXT_NAME}`, and the editor's product name in window
  titles (`app_names`) `${APP_NAME}`. The status bar observation keeps the items whose id contains your extension id.
  No case asserts an identity, so another id or name never fails a case once the file names it.
- **Settings your build needs on this editor.** `reimplementation.settings` in the identity file, a mapping of setting
  keys to values (such as `remote.serverDownloadBaseUrl`), goes into each slot's user settings before the window
  starts. Each key goes in only where the editor fixture, the profile and the case set no value of their own, so theirs
  win. A result names the keys it added (`identity_settings`). They are never compared: a `user_settings` observation
  leaves them out on both sides, and a case whose expect reads one is flagged (`reads_identity_settings`) in the
  result, `summary.json` and the table.
- **Texts your build shows by a standing rule.** `reimplementation.equivalents` in the identity file lists
  `{ours, reference, why}`: where your build shows `ours` (such as its own help link) and the reference shows
  `reference`, an observed `ours` is read as `reference` before any other normalization. `why` names the rule.
- **State your build needs before the editor starts.** `reimplementation.global_state` in the identity file names an
  environment variable. Before any case runs, the runner reads the file that variable names:
  `{"entries": {...}, "dialog": "..."}`. Each slot's profile gets `entries` in your extension's own global state (the
  record the editor keeps for `reimplementation.extension_id`) before the editor starts, and a result names their keys
  (`global_state`). A `wait` that sees a dialog holding the `dialog` text fails the case at once, as a setup error: the
  entries did not take. A missing or malformed file stops the run before any case, with exit status 2.
- **A decision on one case.** `CASE_RULES` in the package's `rules.json` lists rules, each for one case and with a
  `why` that points to something a reader can open: an acceptance criterion (`F-nnnn AC-n`), a ruling id (`R-n`), a
  comment id (`issuecomment-n`, or `comment n`) or a decisions commit (`decisions <hex>`); a date alone names none. An
  entry without one stops the run before any case, with exit status 2. An `equivalent` rule
  (`{case, rule, path, reference, ours, why}`) applies before the comparison: where the case's expect holds exactly
  `reference` at `path` (written as a difference line writes it, `/<observe id>/<key>...`) and your build showed
  exactly `ours` there, the value is read as the reference's. An `alternative` rule
  (`{case, rule, step, dialog, verdict, why}`) applies to a failure at `step` whose observation holds exactly one
  dialog containing `dialog`, with the run's `${NAME}` values filled in. The case then passes with `alternative` set to
  the verdict, and its later steps are not compared. A result names each rule applied to it (`case_rules`).
  `summary.json` lists the equivalences and the alternatives apart from the plain passes, and lists the rules no case
  applied (`unused_rules`). A rule whose `why` names nothing, or any other shape, stops the run before any case, with
  exit status 2. The values are English texts, so a case with a `locale` other than `en` gets no rule.
- **Links your build opens.** A window's links never reach a browser. `bin/lab-code` makes `shims/xdg-open` the
  window's URL handler: first on its PATH, its BROWSER, and its default handler for http, https and html, set in the
  slot's own XDG config folder (an `XDG_CONFIG_HOME` passed to the window that names any other folder stops the start).
  It records each URL in the slot's `opened-urls.log`, which an `opened_urls` observation reads. Before it opens a link
  that isn't on its trusted list, the editor asks first. `LINK_PROMPT` in the package's `rules.json`
  (`{message, answer, urls, why}`) answers that prompt for your build's own links. Each of `urls` must be an `ours` of
  identity.yaml's `reimplementation.equivalents`, or the run stops before any case. It applies only in the wait right
  after a `button` step, and only to a state whose only dialog has exactly `message`, one of `urls` as its detail, and
  an `answer` button. The runner presses that button, and the result names each answer (`link_prompts`). A window
  whose URL handler isn't the recording shim gets no answer: the case stops as a setup error.
- **Command lines are not compared.** Any command line shown on screen is replaced by `<docker command>`
  (`redact.py`). A case asserts the message around it and that a command is named, never the command's construction.

## In CI

One job per profile:
1. set up as above (cache the fixture builds by definition hash);
2. run `bin/conformance run --feature <F> --profile <P>` for the features of the suite;
3. publish `summary.json`.

The job fails on any `fail`. `not-applicable` (a profile the machine cannot provide) is reported, not failed.
`not-comparable` (a case recorded under a newer normalization than this runner's) also fails the job: the runner is
out of date, and no verdict may be taken from it until it is synced.

## Not here

- The recordings, transcripts and raw observations stay where the suite is recorded and kept green against the
  reference.
- So do cases that depend on the reference's own artefacts (reference-only cases) and cases whose fixtures hold state
  the reference wrote.
- So does the recording side's own machinery: scheduling, accounts and orchestration.
