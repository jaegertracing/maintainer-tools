## The comment of a pull request whose only problem is a conflict

<!-- jaeger-pr-lifecycle -->
@contributor, this pull request needs attention.

- This pull request has a conflict with the base branch. Rebase the branch or merge the base branch into it.

This comment is from the automated PR lifecycle check of this repository, which applies the [contributing guidelines](https://github.com/jaegertracing/jaeger/blob/main/CONTRIBUTING_GUIDELINES.md). If you think it is wrong, reply here or ask in the `#jaeger` channel on [Slack](https://www.jaegertracing.io/get-in-touch/).
<!-- jaeger-pr-lifecycle-announces: merge_conflict -->

## The comment of a pull request whose only problem is a red rollup

<!-- jaeger-pr-lifecycle -->
@contributor, this pull request needs attention.

- The checks of the latest commit failed.

This comment is from the automated PR lifecycle check of this repository, which applies the [contributing guidelines](https://github.com/jaegertracing/jaeger/blob/main/CONTRIBUTING_GUIDELINES.md). If you think it is wrong, reply here or ask in the `#jaeger` channel on [Slack](https://www.jaegertracing.io/get-in-touch/).

## The comment of a pull request without an issue that has a conflict and a commit without a sign-off

<!-- jaeger-pr-lifecycle -->
@contributor, this pull request needs attention.

- This pull request must link an open issue that is labelled `help wanted`: no issue is linked. Write `Fixes #123` in the description if this pull request completes the issue, or `Part of #123` if it delivers one part of it. See the [linked issue policy](https://github.com/jaegertracing/jaeger/blob/main/CONTRIBUTING_GUIDELINES.md#link-each-pull-request-to-an-issue).
- This pull request has a conflict with the base branch. Rebase the branch or merge the base branch into it.
- Each non-merge commit must include a `Signed-off-by: Name <email>` trailer. Run `git commit --amend -s` or `git rebase --signoff` and force-push.

If nobody comments, reviews or pushes for 14 days after this pull request got `waiting-for-author`, it is labelled `stale`, and it is closed 7 days after that. A maintainer can waive the issue requirement with the `no-issue-needed` label.

This comment is from the automated PR lifecycle check of this repository, which applies the [contributing guidelines](https://github.com/jaegertracing/jaeger/blob/main/CONTRIBUTING_GUIDELINES.md). If you think it is wrong, reply here or ask in the `#jaeger` channel on [Slack](https://www.jaegertracing.io/get-in-touch/).
<!-- jaeger-pr-lifecycle-announces: author_owes_issue -->
<!-- jaeger-pr-lifecycle-announces: merge_conflict -->

## The comment of a pull request with a conflict and a red rollup on which a maintainer spoke last

<!-- jaeger-pr-lifecycle -->
@contributor, this pull request needs attention.

- A maintainer commented on this pull request or reviewed it, and its author has not answered since.
- This pull request has a conflict with the base branch. Rebase the branch or merge the base branch into it.
- The checks of the latest commit failed.

This comment is from the automated PR lifecycle check of this repository, which applies the [contributing guidelines](https://github.com/jaegertracing/jaeger/blob/main/CONTRIBUTING_GUIDELINES.md). If you think it is wrong, reply here or ask in the `#jaeger` channel on [Slack](https://www.jaegertracing.io/get-in-touch/).
<!-- jaeger-pr-lifecycle-announces: merge_conflict -->
