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

A draft pull request runs the same short CI as one ready for review, and its `ci-gate` is judged the same way (#4706): the pull request is merged on the `ci-gate` of its head's run, by its run id. The VSCodium launches a pull request's short run leaves out run every night on main.

## Icons

Each extension's icon is the 256 × 256 PNG at `packages/<folder>/icon.png`, shipped in its VSIX, beside its vector source `packages/<folder>/icon.svg`, which the VSIX leaves out. Regenerate a PNG from its source:

```sh
rsvg-convert -w 256 -h 256 packages/remote-ssh/icon.svg -o packages/remote-ssh/icon.png
```
