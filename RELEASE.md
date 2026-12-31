# Releases

A release builds the action bundles of `pr-lifecycle` and `pr-weekly-digest`, and tags a commit that holds only those bundles and their `action.yml` files. That commit has no parent, so `main` never holds the bundles. It is started by hand with the version to release, and the workflow does the rest.

## Start a release

Run the `Release` workflow on `main`. It takes one of two ways to pick the version:

- **Explicit:** set `version` to `X.Y.Z` without the `v`. The first release must be done this way.
- **Bump:** leave `version` empty and set `bump` to `patch` (the default), `minor` or `major`. The workflow raises the latest release by that part.

In the web interface: Actions, then Release, then Run workflow, with branch `main` and the fields filled in.

From the command line:

```bash
# explicit
gh workflow run release.yml --repo jaegertracing/maintainer-tools --ref main -f version=0.1.0

# raise the latest release by one minor version
gh workflow run release.yml --repo jaegertracing/maintainer-tools --ref main -f bump=minor
```

If both are given, `version` wins and `bump` is ignored. The workflow refuses a version that is not `X.Y.Z`, a tag that already exists, and a version lower than the latest release. It also refuses any branch but `main`, and two runs cannot make a release at the same time.

## Check a release

```bash
gh release view v0.1.0 --repo jaegertracing/maintainer-tools
```

## Use a release

Pin an action to its tag, not to a commit:

```yaml
uses: jaegertracing/maintainer-tools/pr-lifecycle@v0.1.0
```
