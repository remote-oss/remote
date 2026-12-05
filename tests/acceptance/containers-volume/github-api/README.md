The harness's stand-in for GitHub's REST API (`api.github.com`), which the download host serves under `/github/`:
`repos/<owner>/<repo>/pulls/<number>.json` is that pull request, `repos/<owner>/<repo>/repository.json` that repository.
A pull request is looked up by the leading digits of the segment, as GitHub's public lookup does, and anything else is
404. The rows clone the real public repositories from github.com; only the lookup is local.

The pull requests of the head-branch rows:

- `octocat/Hello-World` 2: its own branch `test` is the head, in a repository with no dev container configuration.
- `octocat/Hello-World` 3: a fork head, `microsoft/vscode-remote-try-node`'s `main`, whose tree carries a configuration.
- `microsoft/vscode-remote-try-node` 4: the repository's own `main`; 5: no head repository; 6: a fork head
  (`octocat/Hello-World`) whose branch does not exist; 7: a head in the repository itself whose branch does not exist.
