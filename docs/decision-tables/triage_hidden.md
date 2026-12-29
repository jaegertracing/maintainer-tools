# Decision table of `triage_hidden`

Generated from the rules by `pnpm run decision-tables`. Each column but the last three is a base fact. A dash marks a base fact that does not change whether `triage_hidden` holds in the row. The last two columns name the reasons and the vetoes for `triage_hidden` that hold in the row when every base fact with a dash is false. A row without a reason is a combination about which the rules say nothing.

| dco_missing | ci_failing | label_only_failure | merge_conflict | over_quota | description_empty | no_approved_issue | no_issue_needed | author_can_write | author_is_dependency_bot | collaborators_not_gathered | maintainer_took_part | has_changelog_label | is_duplicate | maintainer_spoke_last | unresolved_from_reviewer | closes_issue_allowing_multiple_prs | `triage_hidden` | reasons that held | vetoes that held |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| yes | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | **yes** | dco_missing<br>authors_turn |  |
| no | - | - | yes | - | - | - | - | - | - | - | - | - | - | - | - | - | **yes** | merge_conflict<br>authors_turn |  |
| no | - | - | no | yes | - | - | - | - | - | - | - | - | - | - | - | - | **yes** | over_quota<br>authors_turn |  |
| no | - | - | no | no | yes | - | - | - | - | - | - | - | - | - | - | - | **yes** | description_empty |  |
| no | - | - | no | no | no | - | - | - | - | - | - | - | yes | - | - | - | **yes** | is_duplicate<br>authors_turn |  |
| no | - | - | no | no | no | - | - | - | - | - | - | - | no | - | yes | - | **yes** | authors_turn<br>unresolved_from_reviewer |  |
| no | yes | yes | no | no | no | - | - | - | yes | - | - | - | no | - | no | - | no |  |  |
| no | yes | no | no | no | no | - | - | - | yes | - | - | - | no | - | no | - | **yes** | ci_failing_without_label_only_failure |  |
| no | no | - | no | no | no | - | - | - | yes | - | - | - | no | - | no | - | no |  |  |
| no | - | - | no | no | no | - | - | - | no | - | - | - | no | yes | no | - | **yes** | authors_turn |  |
| no | - | - | no | no | no | - | - | - | no | - | - | - | no | no | no | yes | **yes** | authors_turn |  |
| no | yes | yes | no | no | no | yes | yes | - | no | - | - | - | no | no | no | no | no |  |  |
| no | yes | yes | no | no | no | yes | no | yes | no | - | - | - | no | no | no | no | no |  |  |
| no | yes | yes | no | no | no | yes | no | no | no | yes | - | - | no | no | no | no | no |  |  |
| no | yes | yes | no | no | no | yes | no | no | no | no | yes | - | no | no | no | no | no |  |  |
| no | yes | yes | no | no | no | yes | no | no | no | no | no | yes | no | no | no | no | no |  |  |
| no | yes | yes | no | no | no | yes | no | no | no | no | no | no | no | no | no | no | **yes** | author_owes_issue<br>authors_turn |  |
| no | yes | yes | no | no | no | no | - | - | no | - | - | - | no | no | no | no | no |  |  |
| no | yes | no | no | no | no | - | - | - | no | - | - | - | no | no | no | no | **yes** | ci_failing_without_label_only_failure |  |
| no | no | - | no | no | no | yes | yes | - | no | - | - | - | no | no | no | no | no |  |  |
| no | no | - | no | no | no | yes | no | yes | no | - | - | - | no | no | no | no | no |  |  |
| no | no | - | no | no | no | yes | no | no | no | yes | - | - | no | no | no | no | no |  |  |
| no | no | - | no | no | no | yes | no | no | no | no | yes | - | no | no | no | no | no |  |  |
| no | no | - | no | no | no | yes | no | no | no | no | no | yes | no | no | no | no | no |  |  |
| no | no | - | no | no | no | yes | no | no | no | no | no | no | no | no | no | no | **yes** | author_owes_issue<br>authors_turn |  |
| no | no | - | no | no | no | no | - | - | no | - | - | - | no | no | no | no | no |  |  |

A derived fact that the last two columns name is decided by the rules below. The fact holds when one of its reasons, written `… ⇒ fact`, holds and none of its vetoes, written `… ⇒ not fact`, does.

- `ci_failing ⇒ ci_failing_without_label_only_failure`
- `label_only_failure ⇒ not ci_failing_without_label_only_failure`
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
