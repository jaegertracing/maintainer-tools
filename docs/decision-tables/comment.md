# Decision table of `comment`

Generated from the rules by `pnpm run decision-tables`. Each column but the last three is a base fact. A dash marks a base fact that does not change whether `comment` holds in the row. The last two columns name the reasons and the vetoes for `comment` that hold in the row when every base fact with a dash is false. A row without a reason is a combination about which the rules say nothing.

| no_approved_issue | no_issue_needed | author_can_write | author_is_dependency_bot | collaborators_not_gathered | is_duplicate | over_quota | quiet | maintainer_spoke_last | unresolved_from_reviewer | waiting_for_author_label_old | maintainer_took_part | has_changelog_label | merge_conflict | dco_missing | rollup_failing | do_not_expire | closes_issue_allowing_multiple_prs | `comment` | reasons that held | vetoes that held |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| - | - | - | yes | - | - | - | - | - | - | - | - | - | - | - | - | - | - | no |  | author_is_dependency_bot |
| - | - | - | no | - | yes | - | - | - | - | - | - | - | - | - | - | - | - | **yes** | blocked<br>authors_turn |  |
| - | - | - | no | - | no | yes | - | - | - | - | - | - | - | - | - | - | - | **yes** | blocked<br>authors_turn |  |
| - | - | - | no | - | no | no | - | yes | - | - | - | - | - | - | - | - | - | **yes** | authors_turn |  |
| - | - | - | no | - | no | no | - | no | yes | - | - | - | - | - | - | - | - | **yes** | authors_turn |  |
| - | - | - | no | - | no | no | - | no | no | - | - | - | yes | - | - | - | - | **yes** | authors_turn<br>author_owes_push |  |
| - | - | - | no | - | no | no | - | no | no | - | - | - | no | yes | - | - | - | **yes** | authors_turn<br>author_owes_push |  |
| - | - | - | no | - | no | no | - | no | no | - | - | - | no | no | - | - | yes | **yes** | authors_turn |  |
| - | - | - | no | - | no | no | - | no | no | - | - | yes | no | no | yes | - | no | **yes** | author_owes_push |  |
| yes | yes | - | no | - | no | no | - | no | no | - | - | yes | no | no | no | - | no | no |  |  |
| yes | no | yes | no | - | no | no | - | no | no | - | - | yes | no | no | no | - | no | no |  |  |
| yes | no | no | no | yes | no | no | - | no | no | - | - | yes | no | no | no | - | no | no |  |  |
| yes | no | no | no | no | no | no | - | no | no | - | - | yes | no | no | no | - | no | **yes** | blocked |  |
| no | - | - | no | - | no | no | - | no | no | - | - | yes | no | no | no | - | no | no |  |  |
| yes | yes | - | no | - | no | no | - | no | no | - | - | no | no | no | - | - | no | no |  |  |
| yes | no | yes | no | - | no | no | - | no | no | - | - | no | no | no | - | - | no | no |  |  |
| yes | no | no | no | yes | no | no | - | no | no | - | - | no | no | no | - | - | no | no |  |  |
| yes | no | no | no | no | no | no | - | no | no | - | - | no | no | no | - | - | no | **yes** | blocked<br>authors_turn |  |
| no | - | - | no | - | no | no | - | no | no | - | - | no | no | no | - | - | no | no |  |  |

A derived fact that the last two columns name is decided by the rules below. The fact holds when one of its reasons, written `… ⇒ fact`, holds and none of its vetoes, written `… ⇒ not fact`, does.

- `no_approved_issue ⇒ needs_issue`
- `no_issue_needed ⇒ not needs_issue`
- `author_can_write ⇒ not needs_issue`
- `author_is_dependency_bot ⇒ not needs_issue`
- `collaborators_not_gathered ⇒ not needs_issue`
- `maintainer_spoke_last ⇒ author_owes_reply`
- `unresolved_from_reviewer ⇒ author_owes_reply`
- `author_is_dependency_bot ⇒ not author_owes_reply`
- `merge_conflict ⇒ author_owes_push_that_passes_turn`
- `dco_missing ⇒ author_owes_push_that_passes_turn`
- `author_is_dependency_bot ⇒ not author_owes_push_that_passes_turn`
- `rollup_failing ∧ has_changelog_label ⇒ author_owes_push`
- `author_owes_push_that_passes_turn ⇒ author_owes_push`
- `author_is_dependency_bot ⇒ not author_owes_push`
- `needs_issue ⇒ author_owes_issue`
- `maintainer_took_part ⇒ not author_owes_issue`
- `has_changelog_label ⇒ not author_owes_issue`
- `author_owes_reply ⇒ authors_turn`
- `author_owes_issue ⇒ authors_turn`
- `closes_issue_allowing_multiple_prs ⇒ authors_turn`
- `is_duplicate ⇒ authors_turn`
- `over_quota ⇒ authors_turn`
- `author_owes_push_that_passes_turn ⇒ authors_turn`
- `author_is_dependency_bot ⇒ not authors_turn`
- `needs_issue ⇒ blocked`
- `is_duplicate ⇒ blocked`
- `over_quota ⇒ blocked`
