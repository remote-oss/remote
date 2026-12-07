The harness's stand-in for GitHub's REST API (`api.github.com`), which the download host serves under `/github/`:
`repos/<owner>/<repo>/pulls/<number>.json` is that pull request, `repos/<owner>/<repo>/repository.json` that repository.
A pull request is looked up by the leading digits of the segment, as GitHub's public lookup does, and anything else is
404. The rows clone the real public repositories from github.com; only the lookup is local.
