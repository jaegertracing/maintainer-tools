// The deciding half of a run of the reconciler: the plan of every open pull
// request and the changes that bring each one to its plan. It makes no
// GitHub call and reads no clock, so its result depends only on its
// arguments.

import { ruleSet } from '../policy.js';
import type { BaseFacts } from '../rules/evaluate.js';
import type { OpenPullRequests, PolicyAges, PullRequest } from '../types.js';
import { changesOf } from './difference.js';
import type { Change } from './difference.js';
import { planOf } from './plan.js';
import type { Plan } from './plan.js';

export interface Reconciliation {
  pr: PullRequest;
  plan: Plan;
  // The value of every base fact of the rule set, from which the plan was
  // decided. `planGivenLabels()` takes them to say what the rules plan once
  // other labels are on the pull request, which the plan of a run in shadow
  // mode cannot show, because such a run applies no label.
  baseFacts: BaseFacts;
  changes: Change[];
}

export function reconcile(
  openPullRequests: OpenPullRequests,
  now: Date,
  ages: PolicyAges,
): Reconciliation[] {
  return openPullRequests.pullRequests.map((pr) => {
    const verdict = ruleSet.evaluate(pr, { now, openPullRequests, ages });
    const plan = planOf(pr, verdict, ages);
    return {
      pr,
      plan,
      baseFacts: Object.fromEntries(
        ruleSet.baseFacts.map((baseFact) => [baseFact.name, verdict.holds(baseFact)]),
      ),
      changes: changesOf(pr, plan),
    };
  });
}

// The reconciliations of a run in write mode. A closing cannot be taken
// back, and the facts of a pull request can come from the cache, so each
// pull request that the plan closes is fetched again with
// `fetchPullRequest` and the plans are derived again. `fetchPullRequest` can
// change what the pull requests share, such as the permission of an account,
// so the function fetches and derives again until every pull request that
// the plans close has been fetched again.
export async function reconcileBeforeWrite(
  openPullRequests: OpenPullRequests,
  now: Date,
  ages: PolicyAges,
  fetchPullRequest: (pr: PullRequest) => Promise<PullRequest>,
): Promise<Reconciliation[]> {
  const refetchedByUrl = new Map<string, PullRequest>();
  for (;;) {
    const reconciliations = reconcile(
      {
        ...openPullRequests,
        pullRequests: openPullRequests.pullRequests.map((pr) => refetchedByUrl.get(pr.url) ?? pr),
      },
      now,
      ages,
    );
    const closingsToFetchAgain = reconciliations.filter(
      ({ pr, plan }) => plan.shouldClose && !refetchedByUrl.has(pr.url),
    );
    if (closingsToFetchAgain.length === 0) return reconciliations;
    for (const { pr } of closingsToFetchAgain) {
      refetchedByUrl.set(pr.url, await fetchPullRequest(pr));
    }
  }
}
