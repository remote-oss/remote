# Contributing

Every pull request answers these six questions in its description:

1. Comments: only where the code cannot say it itself, never a conversation.
2. Names: four characters or more, saying what they hold.
3. Duplication: none; shared code is shared.
4. Dead code: none; everything is reached.
5. Tests: every branch, error path and boundary has one.
6. Coverage: the gate never falls.

CI enforces each of these; a request that fails a gate is not reviewed.

## Draft pull requests

A draft pull request runs no CI, and its `ci-gate` check fails by design, saying so: a green gate on a draft would claim a proof that never ran. A draft keeps the `needs-verification` label until its real run, the one that marking it ready for review starts (`ready_for_review`) at its head. That run's `ci-gate` replaces the draft's, and the pull request is merged on it, by its run id.

## Icons

Each extension's icon is the 256 × 256 PNG at `packages/<folder>/icon.png`, shipped in its VSIX, beside its vector source `packages/<folder>/icon.svg`, which the VSIX leaves out. Regenerate a PNG from its source:

```sh
rsvg-convert -w 256 -h 256 packages/remote-ssh/icon.svg -o packages/remote-ssh/icon.png
```
