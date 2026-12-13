import { sameLogin } from './logins.js';
import type { PredicateContext, PullRequest, RepositoryPermission } from './types.js';

const WRITE_PERMISSIONS: ReadonlySet<RepositoryPermission> = new Set([
  'ADMIN',
  'MAINTAIN',
  'WRITE',
]);

// Returns undefined when the run did not gather the collaborators of the
// repository of the pull request.
export function collaboratorsOfRepository(
  pr: PullRequest,
  { openPullRequests }: PredicateContext,
): Record<string, RepositoryPermission> | undefined {
  return openPullRequests?.collaborators?.[`${pr.repo.owner}/${pr.repo.name}`];
}

export function canWriteToRepositoryOf(
  pr: PullRequest,
  login: string,
  context: PredicateContext,
): boolean {
  return Object.entries(collaboratorsOfRepository(pr, context) ?? {}).some(
    ([collaborator, permission]) =>
      sameLogin(collaborator, login) && WRITE_PERMISSIONS.has(permission),
  );
}

// A login outside this list counts as unable to write, so the list covers
// every login that a predicate passes to canWriteToRepositoryOf().
export function authorLoginsOf(pr: PullRequest): string[] {
  return [
    pr.author?.login,
    ...pr.comments.map((comment) => comment.author),
    ...pr.reviews.map((review) => review.author),
  ].filter((login) => login != null);
}
