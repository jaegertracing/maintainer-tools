# Decision table of `label:waiting-for-author`

Generated from the rules by `pnpm run decision-tables`. Each column but the last three is a base fact. A dash marks a base fact that does not change whether `label:waiting-for-author` holds in the row. The last two columns name the reasons and the vetoes for `label:waiting-for-author` that hold in the row when every base fact with a dash is false. A row without a reason is a combination about which the rules say nothing.

| maintainer_spoke_last | unresolved_from_reviewer | no_approved_issue | no_issue_needed | author_can_write | author_is_dependency_bot | collaborators_not_gathered | is_duplicate | over_quota | merge_conflict | waiting_for_author_label | mergeable_unknown | `label:waiting-for-author` | reasons that held | vetoes that held |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| yes | - | - | - | - | - | - | - | - | - | - | - | **yes** | authors_turn |  |
| no | yes | - | - | - | - | - | - | - | - | - | - | **yes** | authors_turn |  |
| no | no | - | - | - | - | - | yes | - | - | - | - | **yes** | authors_turn |  |
| no | no | - | - | - | - | - | no | yes | - | - | - | **yes** | authors_turn |  |
| no | no | - | - | - | yes | - | no | no | - | yes | yes | **yes** | waiting_for_author_kept_while_unsettled |  |
| no | no | - | - | - | yes | - | no | no | - | yes | no | no |  |  |
| no | no | - | - | - | yes | - | no | no | - | no | - | no |  |  |
| no | no | - | - | - | no | - | no | no | yes | - | - | **yes** | authors_turn |  |
| no | no | - | - | - | no | - | no | no | no | yes | yes | **yes** | waiting_for_author_kept_while_unsettled |  |
| no | no | yes | yes | - | no | - | no | no | no | yes | no | no |  |  |
| no | no | yes | no | yes | no | - | no | no | no | yes | no | no |  |  |
| no | no | yes | no | no | no | yes | no | no | no | yes | no | no |  |  |
| no | no | yes | no | no | no | no | no | no | no | yes | no | **yes** | authors_turn |  |
| no | no | no | - | - | no | - | no | no | no | yes | no | no |  |  |
| no | no | yes | yes | - | no | - | no | no | no | no | - | no |  |  |
| no | no | yes | no | yes | no | - | no | no | no | no | - | no |  |  |
| no | no | yes | no | no | no | yes | no | no | no | no | - | no |  |  |
| no | no | yes | no | no | no | no | no | no | no | no | - | **yes** | authors_turn |  |
| no | no | no | - | - | no | - | no | no | no | no | - | no |  |  |

A derived fact that the last two columns name is decided by the rules below. The fact holds when one of its reasons, written `… ⇒ fact`, holds and none of its vetoes, written `… ⇒ not fact`, does.

- `no_approved_issue ⇒ needs_issue`
- `no_issue_needed ⇒ not needs_issue`
- `author_can_write ⇒ not needs_issue`
- `author_is_dependency_bot ⇒ not needs_issue`
- `collaborators_not_gathered ⇒ not needs_issue`
- `maintainer_spoke_last ⇒ author_owes_reply`
- `unresolved_from_reviewer ⇒ author_owes_reply`
- `merge_conflict ⇒ author_owes_conflict_resolution`
- `author_is_dependency_bot ⇒ not author_owes_conflict_resolution`
- `needs_issue ⇒ blocked`
- `is_duplicate ⇒ blocked`
- `over_quota ⇒ blocked`
- `author_owes_reply ⇒ authors_turn`
- `blocked ⇒ authors_turn`
- `author_owes_conflict_resolution ⇒ authors_turn`
- `waiting_for_author_label ∧ mergeable_unknown ⇒ waiting_for_author_kept_while_unsettled`
