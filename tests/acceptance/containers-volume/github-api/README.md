The harness's stand-in for GitHub's REST API (`api.github.com`), which the download host serves under `/github/`:
`repos/<owner>/<repo>/pulls/<number>.json` is that pull request, `repos/<owner>/<repo>/repository.json` that repository.
A pull request is looked up by the leading digits of the segment, as GitHub's public lookup does, and anything else is
404. The head-branch rows clone from the download host's git stand-in (`/git/<owner>/<repo>.git`), whose bare repositories
the test builds in the run's folder; only the lookup and the clone are local, and the rows type github.com addresses.

The pull requests of the head-branch rows:

- `acme/base` 1: a fork head, `forker/base`'s branch `topic`; 2: no head repository; 3: a fork head whose branch does
  not exist; 4: a head in the repository itself whose branch does not exist. `acme/base` carries a dev container configuration.
- `acme/bare` 1: its own branch `feature` is the head, in a repository with no dev container configuration.
