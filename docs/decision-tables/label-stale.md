# Decision table of `label:stale`

Generated from the rules by `pnpm run decision-tables`. Each column but the last three is a base fact. A dash marks a base fact that does not change whether `label:stale` holds in the row. The last two columns name the reasons and the vetoes for `label:stale` that hold in the row when every base fact with a dash is false. A row without a reason is a combination about which the rules say nothing.

| quiet | maintainer_spoke_last | unresolved_from_reviewer | author_is_dependency_bot | waiting_for_author_label_old | no_approved_issue | no_issue_needed | author_can_write | collaborators_not_gathered | maintainer_took_part | has_changelog_label | merge_conflict | dco_missing | rollup_failing | do_not_expire | stale_label | mergeable_unknown | rollup_pending | `label:stale` | reasons that held | vetoes that held |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| yes | - | - | - | - | - | - | - | - | - | - | - | - | - | yes | - | - | - | no |  |  |
| yes | - | - | yes | - | - | - | - | - | - | - | - | - | - | no | yes | yes | - | **yes** | stale_kept_while_unsettled |  |
| yes | - | - | yes | - | - | - | - | - | - | - | - | - | - | no | yes | no | yes | **yes** | stale_kept_while_unsettled |  |
| yes | - | - | yes | - | - | - | - | - | - | - | - | - | - | no | yes | no | no | no |  |  |
| yes | - | - | yes | - | - | - | - | - | - | - | - | - | - | no | no | - | - | no |  |  |
| yes | yes | - | no | yes | - | - | - | - | - | - | - | - | - | no | - | - | - | **yes** | idle |  |
| yes | no | yes | no | yes | - | - | - | - | - | - | - | - | - | no | - | - | - | **yes** | idle |  |
| yes | no | no | no | yes | - | - | - | - | - | - | yes | - | - | no | - | - | - | **yes** | idle |  |
| yes | no | no | no | yes | - | - | - | - | - | - | no | yes | - | no | - | - | - | **yes** | idle |  |
| yes | no | no | no | yes | - | - | - | - | - | - | no | no | - | no | yes | yes | - | **yes** | stale_kept_while_unsettled |  |
| yes | no | no | no | yes | - | - | - | - | - | - | no | no | - | no | yes | no | yes | **yes** | stale_kept_while_unsettled |  |
| yes | no | no | no | yes | - | - | - | - | - | yes | no | no | yes | no | yes | no | no | **yes** | idle |  |
| yes | no | no | no | yes | - | - | - | - | - | yes | no | no | no | no | yes | no | no | no |  |  |
| yes | no | no | no | yes | yes | yes | - | - | - | no | no | no | - | no | yes | no | no | no |  |  |
| yes | no | no | no | yes | yes | no | yes | - | - | no | no | no | - | no | yes | no | no | no |  |  |
| yes | no | no | no | yes | yes | no | no | yes | - | no | no | no | - | no | yes | no | no | no |  |  |
| yes | no | no | no | yes | yes | no | no | no | yes | no | no | no | - | no | yes | no | no | no |  |  |
| yes | no | no | no | yes | yes | no | no | no | no | no | no | no | - | no | yes | no | no | **yes** | idle |  |
| yes | no | no | no | yes | no | - | - | - | - | no | no | no | - | no | yes | no | no | no |  |  |
| yes | no | no | no | yes | - | - | - | - | - | yes | no | no | yes | no | no | - | - | **yes** | idle |  |
| yes | no | no | no | yes | - | - | - | - | - | yes | no | no | no | no | no | - | - | no |  |  |
| yes | no | no | no | yes | yes | yes | - | - | - | no | no | no | - | no | no | - | - | no |  |  |
| yes | no | no | no | yes | yes | no | yes | - | - | no | no | no | - | no | no | - | - | no |  |  |
| yes | no | no | no | yes | yes | no | no | yes | - | no | no | no | - | no | no | - | - | no |  |  |
| yes | no | no | no | yes | yes | no | no | no | yes | no | no | no | - | no | no | - | - | no |  |  |
| yes | no | no | no | yes | yes | no | no | no | no | no | no | no | - | no | no | - | - | **yes** | idle |  |
| yes | no | no | no | yes | no | - | - | - | - | no | no | no | - | no | no | - | - | no |  |  |
| yes | - | - | no | no | - | - | - | - | - | - | - | - | - | no | yes | yes | - | **yes** | stale_kept_while_unsettled |  |
| yes | - | - | no | no | - | - | - | - | - | - | - | - | - | no | yes | no | yes | **yes** | stale_kept_while_unsettled |  |
| yes | - | - | no | no | - | - | - | - | - | yes | - | - | yes | no | yes | no | no | **yes** | idle |  |
| yes | - | - | no | no | - | - | - | - | - | yes | - | - | no | no | yes | no | no | no |  |  |
| yes | - | - | no | no | - | - | - | - | - | no | - | - | - | no | yes | no | no | no |  |  |
| yes | - | - | no | no | - | - | - | - | - | yes | - | - | yes | no | no | - | - | **yes** | idle |  |
| yes | - | - | no | no | - | - | - | - | - | yes | - | - | no | no | no | - | - | no |  |  |
| yes | - | - | no | no | - | - | - | - | - | no | - | - | - | no | no | - | - | no |  |  |
| no | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | no |  |  |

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
- `needs_issue ⇒ author_owes_issue`
- `maintainer_took_part ⇒ not author_owes_issue`
- `has_changelog_label ⇒ not author_owes_issue`
- `quiet ∧ author_owes_reply ∧ waiting_for_author_label_old ⇒ idle`
- `quiet ∧ author_owes_issue ∧ waiting_for_author_label_old ⇒ idle`
- `quiet ∧ author_owes_push_that_passes_turn ∧ waiting_for_author_label_old ⇒ idle`
- `quiet ∧ rollup_failing ∧ has_changelog_label ⇒ idle`
- `do_not_expire ⇒ not idle`
- `author_is_dependency_bot ⇒ not idle`
- `quiet ∧ stale_label ∧ mergeable_unknown ⇒ stale_kept_while_unsettled`
- `quiet ∧ stale_label ∧ rollup_pending ⇒ stale_kept_while_unsettled`
- `do_not_expire ⇒ not stale_kept_while_unsettled`
