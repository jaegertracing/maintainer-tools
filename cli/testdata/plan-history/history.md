# History of the plans of the reconciler

5 run(s), 8 pull request(s), of which 6 would have been changed by a run in write mode after their first run or have a finding.

## Changes of the runs in write mode

The changes that the runs after the first run of each pull request would have made in write mode, without the comments that a run minimizes. A change goes in the "Changed pull request" column when `updatedAt` or the head commit of the pull request differs from the run before.

| Change | Changed pull request | Unchanged pull request |
| --- | --- | --- |
| add label | 2 on 2 pull request(s) | 3 on 2 pull request(s) |
| remove label | 2 on 2 pull request(s) | 1 on 1 pull request(s) |
| create comment | 0 on 0 pull request(s) | 4 on 4 pull request(s) |
| edit comment | 4 on 2 pull request(s) | 2 on 2 pull request(s) |
| close | 0 on 0 pull request(s) | 2 on 2 pull request(s) |
| any | 8 on 2 pull request(s) | 12 on 4 pull request(s) |

In 0 run(s) of 0 pull request(s) an edit of the comment cannot be counted. The report of such a run or of an earlier run plans other labels or another closing than a run in write mode, so the reports do not give the two texts of the comment to compare.

## example/repo#2

- 2026-06-30T12:00:00.000Z: labels `waiting-for-author`; a comment
- 2026-06-30T13:00:00.000Z: labels none; no comment
- 2026-06-30T14:00:00.000Z: labels `waiting-for-author`; a comment

Findings:

- `waiting-for-author` flaps: it was dropped at 2026-06-30T13:00:00.000Z and planned again at 2026-06-30T14:00:00.000Z.

## example/repo#3

- 2026-06-30T12:00:00.000Z: labels `waiting-for-author`; a comment
- 2026-06-30T13:00:00.000Z: labels none; no comment
- 2026-06-30T18:00:00.000Z: labels `waiting-for-author`; a comment

## example/repo#4

- 2026-06-30T12:00:00.000Z: labels `stale`; a comment
- 2026-07-07T12:00:00.000Z: labels `stale`; a new comment; closing

Findings:

- A run in write mode would have closed the pull request at 2026-07-07T12:00:00.000Z, with `stale` planned since 2026-06-30T12:00:00.000Z.

## example/repo#6

- 2026-06-30T12:00:00.000Z: labels none; no comment
- 2026-06-30T13:00:00.000Z: labels `duplicate`, `waiting-for-author`; a new comment

Findings:

- A run in write mode would have changed the labels or the comment at 2026-06-30T13:00:00.000Z, and `updatedAt` and the head commit of the pull request did not change.

## example/repo#7

- 2026-06-30T12:00:00.000Z: labels `stale`; a comment
- 2026-06-30T14:00:00.000Z: labels none; no comment
- 2026-06-30T18:00:00.000Z: labels `stale`; a new comment

Findings:

- A run in write mode would have changed the labels or the comment at 2026-06-30T14:00:00.000Z, and `updatedAt` and the head commit of the pull request did not change.
- A run in write mode would have changed the labels or the comment at 2026-06-30T18:00:00.000Z, and `updatedAt` and the head commit of the pull request did not change.
- `stale` was dropped at 2026-06-30T14:00:00.000Z and planned again at 2026-06-30T18:00:00.000Z, so its age starts again.

## example/repo#8

- 2026-06-30T12:00:00.000Z: labels `stale`, `waiting-for-author`; a comment
- 2026-06-30T14:00:00.000Z: labels `stale`, `waiting-for-author`; a comment with another text
- 2026-07-07T12:00:00.000Z: labels `stale`, `waiting-for-author`; a new comment; closing

Findings:

- A run in write mode would have changed the labels or the comment at 2026-06-30T14:00:00.000Z, and `updatedAt` and the head commit of the pull request did not change.
- A run in write mode would have closed the pull request at 2026-07-07T12:00:00.000Z, with `stale` planned since 2026-06-30T12:00:00.000Z.
