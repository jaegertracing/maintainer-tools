.PHONY: install build fmt lint tsc-lint test triage reconcile download-plans

# The directory that `download-plans` writes, with one directory for each run.
PLANS_DIR ?= plans
# The workflow file whose runs `download-plans` lists.
PLANS_WORKFLOW ?= lifecycle-reconciler.yml
# The branch whose runs `download-plans` downloads, `main` by default. A
# manual run of another branch uploads a plan too, and the target leaves it
# out, because that run used the workflow file of its branch, which can set
# other ages or pin another version of the action.
PLANS_BRANCH ?= main

build:
	pnpm run build

install:
	pnpm install --frozen-lockfile

fmt:
	pnpm run fmt

lint:
	pnpm run lint

tsc-lint:
	pnpm run tsc-lint

test:
	pnpm run test

triage:
	pnpm run triage $(ARGS)

reconcile:
	pnpm run reconcile $(ARGS)

# A run that was cancelled has no plan, so a download that fails does not
# stop the loop (`|| true`). A run counts as having a plan when its directory
# holds a regular file, because the loop skips a run that an earlier call
# downloaded, and a failed download can leave an empty directory.
download-plans:
	@test -n "$(REPO)" || { echo 'usage: make download-plans REPO=<owner>/<repo>' >&2; exit 2; }
	set -e; artifact=lifecycle-reconciler-plan; listed_runs=0; runs_with_plan=0; \
	has_plan() { [ -n "$$(find "$(PLANS_DIR)/$$1" -type f 2>/dev/null | head -n 1)" ]; }; \
	for event in workflow_dispatch schedule; do \
	  runs=$$(gh run list --repo "$(REPO)" --workflow "$(PLANS_WORKFLOW)" \
	    --branch "$(PLANS_BRANCH)" --event "$$event" --limit 1000 \
	    --json databaseId --jq '.[].databaseId'); \
	  for run in $$runs; do \
	    listed_runs=$$((listed_runs + 1)); \
	    if ! has_plan "$$run"; then \
	      gh run download "$$run" --repo "$(REPO)" --name "$$artifact" \
	        --dir "$(PLANS_DIR)/$$run" || true; \
	    fi; \
	    if has_plan "$$run"; then runs_with_plan=$$((runs_with_plan + 1)); fi; \
	  done; \
	done; \
	test "$$listed_runs" -gt 0 || { echo 'download-plans: no dispatch and no schedule started a run of $(PLANS_WORKFLOW) on the branch $(PLANS_BRANCH) of $(REPO). Either the workflow has not run yet, or it runs on another branch: in that case set PLANS_BRANCH to the default branch of the repository.' >&2; exit 1; }; \
	test "$$runs_with_plan" -gt 0 || { echo "download-plans: $$listed_runs run(s) of $(PLANS_WORKFLOW) on the branch $(PLANS_BRANCH) of $(REPO) were listed, and none of them has the artifact $$artifact. A run has none when it was cancelled, when GitHub no longer keeps its artifacts, or when its version of the action uploads no plan." >&2; exit 1; }
