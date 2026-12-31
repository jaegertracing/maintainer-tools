# Releases

A release builds the action bundles of `pr-lifecycle` and `pr-weekly-digest`, and tags a commit that holds only those bundles and their `action.yml` files. That commit has no parent, so `main` never holds the bundles. It is started by hand with the version to release, and the workflow does the rest.

## Start a release

Run the `Release` workflow on `main` with the version, as `X.Y.Z` without the `v`.

In the web interface: Actions, then Release, then Run workflow, with branch `main` and the version in the `version` field.

From the command line:

```bash
gh workflow run release.yml --repo jaegertracing/maintainer-tools --ref main -f version=0.1.0
```

The workflow refuses to run unless the version has the form `X.Y.Z`, the tag does not exist yet, and the version is higher than the latest release. It also refuses any branch but `main`, and two runs cannot make a release at the same time.

## Check a release

```bash
gh release view v0.1.0 --repo jaegertracing/maintainer-tools
```

## Use a release

Pin an action to its tag, not to a commit:

```yaml
uses: jaegertracing/maintainer-tools/pr-lifecycle@v0.1.0
```
