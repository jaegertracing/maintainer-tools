# Decision table of `triage_hidden`

Generated from the rules by `pnpm run decision-tables`. Each column but the last three is a base fact. A dash marks a base fact that does not change whether `triage_hidden` holds in the row. The last two columns name the reasons and the vetoes for `triage_hidden` that hold in the row when every base fact with a dash is false. A row without a reason is a combination about which the rules say nothing.

| exempt | blocker_0 | blocker_1 | blocker_2 | blocker_3 | blocker_4 | blocker_5 | blocker_6 | blocker_7 | blocker_8 | blocker_9 | blocker_10 | blocker_11 | blocker_12 | blocker_13 | blocker_14 | blocker_15 | blocker_16 | blocker_17 | blocker_18 | blocker_19 | quiet | old | `triage_hidden` | reasons that held | vetoes that held |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| yes | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | yes | yes | **yes** | quiet ∧ old |  |
| yes | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | yes | no | no |  |  |
| yes | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | no | - | no |  |  |
| no | yes | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | **yes** | blocked |  |
| no | no | yes | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | **yes** | blocked |  |
| no | no | no | yes | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | **yes** | blocked |  |
| no | no | no | no | yes | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | **yes** | blocked |  |
| no | no | no | no | no | yes | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | **yes** | blocked |  |
| no | no | no | no | no | no | yes | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | **yes** | blocked |  |
| no | no | no | no | no | no | no | yes | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | **yes** | blocked |  |
| no | no | no | no | no | no | no | no | yes | - | - | - | - | - | - | - | - | - | - | - | - | - | - | **yes** | blocked |  |
| no | no | no | no | no | no | no | no | no | yes | - | - | - | - | - | - | - | - | - | - | - | - | - | **yes** | blocked |  |
| no | no | no | no | no | no | no | no | no | no | yes | - | - | - | - | - | - | - | - | - | - | - | - | **yes** | blocked |  |
| no | no | no | no | no | no | no | no | no | no | no | yes | - | - | - | - | - | - | - | - | - | - | - | **yes** | blocked |  |
| no | no | no | no | no | no | no | no | no | no | no | no | yes | - | - | - | - | - | - | - | - | - | - | **yes** | blocked |  |
| no | no | no | no | no | no | no | no | no | no | no | no | no | yes | - | - | - | - | - | - | - | - | - | **yes** | blocked |  |
| no | no | no | no | no | no | no | no | no | no | no | no | no | no | yes | - | - | - | - | - | - | - | - | **yes** | blocked |  |
| no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | yes | - | - | - | - | - | - | - | **yes** | blocked |  |
| no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | yes | - | - | - | - | - | - | **yes** | blocked |  |
| no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | yes | - | - | - | - | - | **yes** | blocked |  |
| no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | yes | - | - | - | - | **yes** | blocked |  |
| no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | yes | - | - | - | **yes** | blocked |  |
| no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | yes | - | - | **yes** | blocked |  |
| no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | yes | yes | **yes** | quiet ∧ old |  |
| no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | yes | no | no |  |  |
| no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | no | - | no |  |  |

A derived fact that the last two columns name is decided by the rules below. The fact holds when one of its reasons, written `… ⇒ fact`, holds and none of its vetoes, written `… ⇒ not fact`, does.

- `exempt ⇒ not blocked`
- `blocker_0 ⇒ blocked`
- `blocker_1 ⇒ blocked`
- `blocker_2 ⇒ blocked`
- `blocker_3 ⇒ blocked`
- `blocker_4 ⇒ blocked`
- `blocker_5 ⇒ blocked`
- `blocker_6 ⇒ blocked`
- `blocker_7 ⇒ blocked`
- `blocker_8 ⇒ blocked`
- `blocker_9 ⇒ blocked`
- `blocker_10 ⇒ blocked`
- `blocker_11 ⇒ blocked`
- `blocker_12 ⇒ blocked`
- `blocker_13 ⇒ blocked`
- `blocker_14 ⇒ blocked`
- `blocker_15 ⇒ blocked`
- `blocker_16 ⇒ blocked`
- `blocker_17 ⇒ blocked`
- `blocker_18 ⇒ blocked`
- `blocker_19 ⇒ blocked`
