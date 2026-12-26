// Main entry. Predicates + GraphQL only — cache is a sub-path import
// (`@jaegertracing/maintainer-tools-checks/cache`) so action bundles built
// with @vercel/ncc do not statically pull in the native SQLite module.
export { CHECK_IDS, DEFAULT_POLICY_AGES, headShaOf, parsePolicyAges } from './types.js';
export { countText } from './text.js';
export type {
  CheckId,
  FileChange,
  HeadCheckRun,
  IssueRef,
  LinkedIssue,
  OpenPullRequests,
  RepositoryPermission,
  PullRequest,
  PolicyAges,
  PredicateContext,
} from './types.js';
export { authorLoginsOf } from './collaborators.js';
export { hasLogin, isDependencyBotLogin, sameLogin } from './logins.js';
export { authorQuotas, quotaCandidates } from './quota.js';
export type { QuotaCandidate } from './quota.js';
export {
  classifyPath,
  computeComposition,
  FILE_CLASSES,
  type ClassTotals,
  type Composition,
  type FileClass,
} from './composition.js';
export { hasIssueRef, issueUrl, refKey } from './issue-refs.js';
export { commitsOfAuthor } from './predicates/authors_turn.js';
export { hasUnfinishedCheckRunUnderFailingRollup } from './predicates/ci_failing.js';
export { pullRequestsOfSameIssue } from './predicates/is_duplicate.js';
export {
  authorsTurn,
  CHECK_FACTS,
  dcoMissing,
  labelOnlyFailure,
  mergeConflict,
  needsIssue,
  noTestsForCodeChange,
  resolvedWithoutReply,
  ruleSet,
  unresolvedFromReviewer,
} from './policy.js';
export {
  labelsWithNoticePeriodOf,
  planGivenLabels,
  plannedOutputsOf,
  supportingFacts,
  verdictGivenLabels,
} from './rules/evaluate.js';
export type { BaseFacts, RuleSet, Verdict } from './rules/evaluate.js';
export { daysOfLabelAge, labelsOfLabelAge, OutputName, OWNED_LABELS } from './rules/model.js';
export type { OwnedLabel } from './rules/model.js';
export { policyCommentsOf } from './policy-comments.js';
export { lastActivityByPersonAt } from './predicates/idle.js';
export { reconcile, reconcileBeforeWrite } from './reconciler/reconcile.js';
export type { Reconciliation } from './reconciler/reconcile.js';
export { commentDecision } from './reconciler/difference.js';
export type { Change } from './reconciler/difference.js';
export { commentFactsOf } from './reconciler/plan.js';
export { applyChanges } from './reconciler/apply.js';
export { createChangeWriter } from './reconciler/graphql-writer.js';
export { ACTIONS_BOT_LOGIN } from './policy-comments.js';
export type { AppliedChanges, ChangeWriter, PullRequestRef } from './reconciler/apply.js';
export type { CommentFacts, Plan } from './reconciler/plan.js';
export { createGraphqlClient } from './graphql.js';
export type { GraphqlClient, PrSummary } from './graphql.js';
