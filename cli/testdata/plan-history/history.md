# History of the plans of the reconciler

5 run(s), 8 pull request(s), of which 6 have a plan that changed or a finding.

## example/repo#2

- 2026-06-30T12:00:00.000Z: labels `waiting-for-author`; no comment
- 2026-06-30T13:00:00.000Z: labels none; no comment
- 2026-06-30T14:00:00.000Z: labels `waiting-for-author`; no comment

Findings:

- `waiting-for-author` flaps: it was dropped at 2026-06-30T13:00:00.000Z and planned again at 2026-06-30T14:00:00.000Z.

## example/repo#3

- 2026-06-30T12:00:00.000Z: labels `waiting-for-author`; no comment
- 2026-06-30T13:00:00.000Z: labels none; no comment
- 2026-06-30T18:00:00.000Z: labels `waiting-for-author`; no comment

## example/repo#4

- 2026-06-30T12:00:00.000Z: labels `stale`; a comment
- 2026-07-07T12:00:00.000Z: labels `stale`; a comment; closing

Findings:

- A run in write mode would have closed the pull request at 2026-07-07T12:00:00.000Z, with `stale` planned since 2026-06-30T12:00:00.000Z.

## example/repo#6

- 2026-06-30T12:00:00.000Z: labels none; no comment
- 2026-06-30T13:00:00.000Z: labels `duplicate`, `waiting-for-author`; a comment

Findings:

- The plan changed at 2026-06-30T13:00:00.000Z, and `updatedAt` and the head commit of the pull request did not.

## example/repo#7

- 2026-06-30T12:00:00.000Z: labels `stale`; a comment
- 2026-06-30T14:00:00.000Z: labels none; no comment
- 2026-06-30T18:00:00.000Z: labels `stale`; a comment

Findings:

- The plan changed at 2026-06-30T14:00:00.000Z, and `updatedAt` and the head commit of the pull request did not.
- The plan changed at 2026-06-30T18:00:00.000Z, and `updatedAt` and the head commit of the pull request did not.
- `stale` was dropped at 2026-06-30T14:00:00.000Z and planned again at 2026-06-30T18:00:00.000Z, so its age starts again.

## example/repo#8

- 2026-06-30T12:00:00.000Z: labels `stale`, `waiting-for-author`; a comment
- 2026-06-30T14:00:00.000Z: labels `stale`, `waiting-for-author`; a comment with another text
- 2026-07-07T12:00:00.000Z: labels `stale`, `waiting-for-author`; a comment; closing

Findings:

- The plan changed at 2026-06-30T14:00:00.000Z, and `updatedAt` and the head commit of the pull request did not.
- A run in write mode would have closed the pull request at 2026-07-07T12:00:00.000Z, with `stale` planned since 2026-06-30T12:00:00.000Z.
