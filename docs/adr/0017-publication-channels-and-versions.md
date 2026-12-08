# ADR-0017: Releases take even minors and are the user's to publish; pre-releases take odd minors and publish themselves from a green main

- Status: accepted (the user, 2026-12-08, on #3368 §1, comment 7352009554: athena's defaults below, as proposed
  with proteus on 2026-12-02). Pre-releases have no reviewer beyond the workflow's guards (point 6), a stable release
  is a tag run plus `publish.yml`'s approval (point 7), and the version numbers are point 1's.
- Date: 2026-12-02
- Deciders: the user (approval, the one-time settings, the stable gate); athena as release owner (version numbers)
- Scope: every published package (`tools/release-packages.json`): remote-containers, remote-ssh, remote-explorer,
  remote-ssh-edit and remote-extensionpack
- Requirements: ADR-0002 decisions 5 and 8; F-3904 rules C-1 to C-6 (remote-oss/remote-ssh#81, Remote - SSH's
  channel decision, which this ADR extends to every package); constraints.md A9 and item 71; ruling-3368-release-reds;
  the user's 2026-12-02 requirement that pre-releases need no input from the user

## Context

ADR-0002 decision 5 left "where and how the VSIX files are published" to a later ADR. Open VSX and the stable gate in
`publish.yml` are in place. Every release so far was published by the user, either through `publish.yml`'s `publish`
environment or by hand (Dev Containers 0.1.0). The user now wants pre-releases that reach users with no input from them,
behind the editor's "Switch to Pre-Release Version".

These facts bind the design:
- **The galleries accept only plain `major.minor.patch`.** A pre-release and a release can't share a version, and core
  moves every user to the highest compatible version. A pre-release must therefore be numbered above every release,
  or pre-release users fall back to the release line (F-3904 §3, from VS Code's publishing docs).
- **The pre-release flag lives in the VSIX.** It's the manifest property `Microsoft.VisualStudio.Code.PreRelease`,
  written by `vsce package --pre-release`: `@vscode/vsce` 2.26.0 writes it in `out/package.js`, checked in the
  installed package. **ovsx 1.4.0 ignores `--pre-release` for a prebuilt VSIX.** It lists the flag among its packaging
  options and warns "Ignoring option" for a prepackaged extension (`lib/publish.js`, read in the 1.4.0 tarball). So
  the flag must be set at packing, not at upload.
- **Inferred, not yet measured:** that Open VSX reads the property from an uploaded VSIX. F-3904's research found its
  gallery reports pre-releases with the same property core reads. The first pre-release measures it.
- **Pack members follow the pack's channel.** On a gallery install, core gives the members their pre-releases only
  when the pack itself is installed as a pre-release (F-3904 §3, rule 2).
- **Open VSX credentials can't be limited to a channel,** so every guard has to live in the workflow, and the
  workflow has to be protected.

## Decision

1. **Version numbers.**
   - **Releases use even minors.** The 0.1 line is the only odd-minor release line. It's already published: Dev
     Containers 0.1.0, 0.1.1, 0.1.2 and 0.1.4 (no 0.1.3 was published), Remote Explorer, Remote - SSH and Remote - SSH:
     Editing Configuration Files 0.1.1, and the extension pack 0.1.0. So each package's next minor release is 0.2.0.
   - **The 0.1 patch line.** Until a package's 0.2.0 ships, a fix to its published release is its next 0.1 patch
     (0.1.5 for Dev Containers), through the stable gate of point 7. `publish.yml`'s mirror check (point 4) allows
     minor 1 for that reason. Once 0.2.0 ships, a package's patches are 0.2.x, and no further 0.1 release follows.
   - **Pre-releases use odd minors,** with the UTC date and hour as the patch (`0.3.2026120306`).
   - **A pre-release's minor** is the smallest odd number above both the newest release tag's minor
     (`remote-<pkg>-v<x.y.z>`) and the minor of `package.json` on main.
   - **The number is stamped at build time** into the build's own copy of `package.json`. Nothing is committed for a
     pre-release.
2. **Pre-releases are built by `.github/workflows/prerelease.yml`,** on a daily schedule and on `workflow_dispatch`:
   - **What it builds:** the commit of the newest finished nightly, the full scheduled run of `ci.yml` on main, keyed
     on that run's `head_sha` (the schedules drift, so never "main's head"). The SHA is pinned for the rest of the
     job. Since #4706, a push run on main is only the small set, so its `ci-gate` doesn't say what a full run would.
   - **The nightly's condition:** every job finished, and every red row is one that `tools/known-reds.json` lists at
     that commit, with its card and owner. A red the nightly judge (#4747) has to file on a new issue, a hook failure,
     or a cancelled or missing job means no pre-release from that commit.
   - **How often:** at most one version per package per UTC day. It skips a package whose newest pre-release came from
     the same commit.
   - **No tags.** Release tags stay the user's.
3. **Packing.** `tools/package-extensions.ts` gains a pre-release mode that stamps the version and runs
   `vsce package --pre-release`. A check then opens each VSIX's `extension.vsixmanifest` and requires both the property
   and the computed version before anything uploads.
4. **The guards** (in the workflow and in `tools/prerelease.ts`).
   - **It refuses:**
     - an even minor;
     - a patch that isn't a date-hour;
     - a version at or below the newest published one;
     - a commit that isn't the newest finished nightly's `head_sha`, or whose nightly fails point 2's condition;
     - a VSIX without the property.
   - **The mirror check:** `publish.yml` refuses a VSIX that carries the property, or an odd minor above 0.1.
   - **The off switch:** the workflow runs only when the repository variable `PRERELEASE_ENABLED` is `true`, and stops
     at its first step otherwise. It's off by default.
5. **All five packages publish pre-releases,** the pack included.
6. **Credentials and approval.** Open VSX takes one trusted-publisher entry per extension (the user, at its form,
   2026-12-02).
   - **The entry names `prerelease.yml` and the environment `publish-prerelease`.** That environment's only deployment
     branch is main, so a run of a branch's own copy of the workflow can't get a token Open VSX accepts. Only the
     publishing job holds `id-token: write`.
   - **`publish-prerelease` holds no secret.** With no PAT given, ovsx 1.4.0 exchanges the job's GitHub OIDC token
     for a short-lived Open VSX token through the trusted-publisher entry (`lib/publish.js` and
     `lib/trusted-publishing.js`, read in the 1.4.0 tarball on 2026-12-08). The first pre-release measures it.
   - **Releases keep the `OVSX_PAT` secret of the `publish` environment, behind the user's approval.** `publish.yml`
     gets no `id-token: write`, and that environment's deployment branches are limited to the release tags. The
     channels are separated by credential as well as by workflow: neither workflow can publish with the other's.
   - **An entry with no environment is never used.** It would let any job of the named workflow publish, including one
     run from a branch with an edited copy, protected only by the workflow's own text. (Whether Open VSX also checks
     the run's ref isn't known, so this ADR doesn't rely on it.)
   - **Approval, by default: none beyond the guards.** Every commit on main already has a design check, a peer review
     and a green small gate, and the commit a pre-release is built from has a full nightly with no red outside the
     known-reds register (point 2). The alternative the user may choose is bot-athena as the environment's required
     reviewer.
7. **Stable releases** go through the tag run, then `publish.yml`'s approval by the user:
   - Linux green on the first attempt (ruling-3368-release-reds);
   - the Windows and macOS groups that cover the release's own fixes green at the tag commit;
   - other platform reds named by class in the notes.
8. **CHANGELOG.**
   - Main's CHANGELOG keeps a top section `## Next release` that PRs fill.
   - A pre-release build renames it, in its own copy only, to `## <version> (pre-release, from <sha7>)`.
   - The release PR renames it to the version, and `tools/release-tag.ts` refuses a release tag whose CHANGELOG still
     says `Next release`.
   - `release-tag.ts`'s semver-suffix support (`TAG_SHAPE` and its test) goes, since no gallery takes suffixes.
9. **Protection** (the user, 2026-12-02: "Option A", then "Go with A").
   - `.github/CODEOWNERS` names @bot-athena and @bot-proteus, and only them, as owners of the paths that publish or
     decide a publish:
     - the publishing paths: `.github/workflows/**`, `tools/publish/**`, `.github/CODEOWNERS`, `tools/prerelease*.ts`,
       `tools/package-extensions.ts`, `tools/check-workflow-tokens.ts`, `tools/repository.ts` and, since #3971,
       `tools/sample-forks/**`;
     - since #4891, what the pre-release plan decides with: the modules it loads (`tools/night-outcomes.ts`,
       `tools/known-reds.ts`, `tools/check-known-reds.ts`, `tools/github-read.ts` and `tools/nightly-jobs.ts`) and the
       data it reads (`tools/known-reds.json` and `tools/release-packages.json`).
   - **The closure rule:** every file a publishing job runs, and every file `prerelease.yml`'s `plan` job loads, must be
     code-owned. `codeOwnerProblems` in `tools/check-workflow-tokens.ts` follows those jobs' scripts and their imports,
     and fails CI on any file that no owner line covers, so the list can't go stale. The two data files aren't imports,
     so the closure check doesn't find them: their owner lines are kept by hand, and changing `.github/CODEOWNERS` is
     itself code-owned.
   - **Known limits of the closure check:**
     - It doesn't follow a `require()`, a `bash` script, `pnpm run` or a `git clone` inside a publishing job.
     - What such a job can reach on disk is bounded by its sparse checkout, and a credentialed job that checks out the
       whole repository fails the check.
     - A new command form in a publishing job is a reason to extend the check, and that job's change is itself a
       code-owned path.
   - The user's ruleset on main requires a code owner's review for those paths. Each architect covers the other's PRs.
   - The same tool enforces the token rules: `publish.yml` never requests `id-token`, and every publishing job names
     its environment. `secrets.OVSX_PAT` appears only in `publish`. In `prerelease.yml`, only the publishing jobs hold
     `id-token`. Composite actions and called workflows count as the job's own steps.
10. **Behaviour never depends on the channel** (F-3904 C-4): the extension never reads which channel it came from.
11. **What users see:**
    - Release users get only releases, because a plain Install and the updates of a stable-quality editor such as
      VSCodium stay on releases.
    - "Switch to Pre-Release Version" appears on the extension's page, and "Switch to Release Version" goes back.
12. **Stopping and recovering.**
    - `gh workflow disable prerelease.yml` (any lab account with write access, or the user) or `PRERELEASE_ENABLED`
      stops new pre-releases.
    - A bad pre-release is replaced by a fixed, higher one through a dispatch.
    - Deleting a version on Open VSX is the user's, as the namespace owner.

**The user's one-time settings** (nothing publishes before them). Their state on 2026-12-08, read by ansible-owner
(#3368, comment 7520767499) and from the records:
1. the environment `publish-prerelease`, with main as its only deployment branch, and no secret: **in place**;
2. Open VSX's one trusted-publisher entry per extension changed to `prerelease.yml` with the environment
   `publish-prerelease` (**in place**, the user, 2026-12-02); the `publish` environment keeps `OVSX_PAT`, with its
   deployment branches limited to release tags (**in place**: `remote-*-v[0-9]*.[0-9]*.[0-9]*`, the user's review
   required);
3. the variable `PRERELEASE_ENABLED=true`: **not yet**, and only after `prerelease.yml` checks point 2's nightly
   condition;
4. the code-owner ruleset of point 9 (the paths `.github/CODEOWNERS` gives the two architects): **in place**, live
   since 2026-12-03.

## Options considered

| Option | For | Against |
|---|---|---|
| A (chosen): odd-minor pre-releases with a date-hour patch, published by a guarded workflow from a green main | Matches the publishing docs and F-3904 C-2; the number alone says which channel it is, which the guards use; needs no input from the user; every commit it ships has already been reviewed and gated | One more workflow to protect; the minor goes up by two per release cycle |
| B: drop even/odd; pre-releases take the next minor with a date-hour patch, releases stay `x.y.small` | Keeps 0.1.1 possible | The channel is told apart only by the patch's size; when a release outranks the pre-releases, users switch lines in ways that are harder to reason about |
| C: a second extension id for pre-releases | No version rules | Two resolvers for one authority (F-3901 §5 calls that unsupported); users would have to install a different extension |
| D: the user approves every pre-release | Most control | The user asked to be removed from pre-releases |

## Consequences

- **Fixes can reach opted-in users the day after they merge,** while releases keep their full gate.
- **The next release of every package is 0.2.0,** and the milestones follow ("<package> 0.2.0 (next stable)").
- **The publishing tools become protected paths:** a change to them needs an architect's review, enforced by GitHub.
- **A red main publishes nothing that day,** so main's health now matters directly to users on the pre-release
  channel.
- **The first pre-release is also the measurement** that Open VSX honours the property.

## Check

- **Unit rows in `tools/prerelease.test.ts`:**
  - the version computation, including after a release;
  - each refusal of point 4;
  - the one-per-day rule;
  - the manifest check.
- **The mirror check's rows in `publish.yml`'s tooling.**
- **A dry run against a stand-in registry** (as `tools/publish-proof.ts` does): the upload is the pre-release VSIX,
  with the property.
- **After the first real pre-release,** proteus's gallery check reads `preRelease: true` from Open VSX's API, and the
  VSIX's sha256 matches the run's.
- **Card #3733 (proteus-b)** builds it, with the workflow off until the user's settings are in place.
