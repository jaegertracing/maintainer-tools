# History of the plans of the reconciler

5 run(s), 9 pull request(s), of which 8 have a plan that changed or a finding.

## example/repo#2

- 2026-06-01T06:00:00Z: `waiting-for-author`; no comment
- 2026-06-01T08:00:00Z: no labels; no comment
- 2026-06-01T09:00:00Z: `waiting-for-author`; no comment

Findings:

- The plan changed at 2026-06-01T08:00:00Z, and `updatedAt` and the head commit of the pull request did not.
- The plan changed at 2026-06-01T09:00:00Z, and `updatedAt` and the head commit of the pull request did not.
- `waiting-for-author` flaps: it was dropped at 2026-06-01T08:00:00Z and planned again at 2026-06-01T09:00:00Z.

## example/repo#3

- 2026-06-01T06:00:00Z: `duplicate`; comment
- 2026-06-01T09:00:00Z: no labels; no comment
- 2026-06-05T09:00:00Z: `duplicate`; comment

## example/repo#4

- 2026-06-01T06:00:00Z: `stale`, `waiting-for-author`; comment
- 2026-06-01T08:00:00Z: `waiting-for-author`; no comment
- 2026-06-08T06:00:00Z: `waiting-for-author`, `stale`; comment

Findings:

- The plan changed at 2026-06-08T06:00:00Z, and `updatedAt` and the head commit of the pull request did not.
- `stale` was dropped at 2026-06-01T08:00:00Z and planned again at 2026-06-08T06:00:00Z, so the days before the closing start again.

## example/repo#5

- 2026-06-01T06:00:00Z: `stale`; comment

Findings:

- `stale` was planned from 2026-06-01T06:00:00Z to 2026-06-08T06:00:00Z in every run in which GitHub had settled the mergeable state and the checks, so a run in write mode would have closed the pull request.

## example/repo#6

- 2026-06-01T06:00:00Z: no labels; no comment
- 2026-06-01T08:00:00Z: `stale`; comment

Findings:

- The plan changed at 2026-06-01T08:00:00Z, and `updatedAt` and the head commit of the pull request did not.

## example/repo#7

- 2026-06-01T06:00:00Z: `missing-issue`, `stale`; comment
- 2026-06-08T06:00:00Z: `missing-issue`, `stale`; comment; closing

Findings:

- The plan changed at 2026-06-08T06:00:00Z, and `updatedAt` and the head commit of the pull request did not.
- `stale` was planned from 2026-06-01T06:00:00Z to 2026-06-08T06:00:00Z in every run in which GitHub had settled the mergeable state and the checks, so a run in write mode would have closed the pull request.

## example/repo#8

- 2026-06-01T06:00:00Z: `waiting-for-author`, `stale`; comment
- 2026-06-01T08:00:00Z: no labels; no comment (GitHub had not settled the mergeable state or the checks)
- 2026-06-01T09:00:00Z: `waiting-for-author`, `stale`; comment

Findings:

- `stale` was planned from 2026-06-01T06:00:00Z to 2026-06-08T06:00:00Z in every run in which GitHub had settled the mergeable state and the checks, so a run in write mode would have closed the pull request.

## example/repo#9

- 2026-06-01T06:00:00Z: `stale`; comment (GitHub had not settled the mergeable state or the checks)
- 2026-06-01T08:00:00Z: no labels; no comment
- 2026-06-01T09:00:00Z: `stale`; comment
- 2026-06-05T09:00:00Z: no labels; no comment (GitHub had not settled the mergeable state or the checks)
- 2026-06-08T06:00:00Z: `stale`; comment

Findings:

- The plan changed at 2026-06-01T09:00:00Z, and `updatedAt` and the head commit of the pull request did not.
- `stale` was dropped at 2026-06-01T08:00:00Z and planned again at 2026-06-01T09:00:00Z, so the days before the closing start again.
