import { refKey } from '../issue-refs.js';
import { ALLOW_MULTIPLE_PRS_LABEL, closingIssuesOf } from '../linked-issues.js';
import type { BaseFactValue } from '../rules/model.js';
import type { PullRequest } from '../types.js';

export function closesIssueAllowingMultiplePrsPredicate(pr: PullRequest): BaseFactValue {
  const issues = closingIssuesOf(pr).filter(
    (issue) => issue.state === 'OPEN' && issue.labels.includes(ALLOW_MULTIPLE_PRS_LABEL),
  );
  const holds = issues.length > 0;
  const hasSeveralIssues = issues.length > 1;
  const names = issues.map(refKey);
  const partOfReferences = names.map((name) => `\`Part of ${name}\``).join(', ');
  return {
    holds,
    summary: holds
      ? `PR closes the open ${hasSeveralIssues ? 'issues' : 'issue'} ${names.join(', ')}, which allow${hasSeveralIssues ? '' : 's'} several PRs`
      : 'PR closes no open issue that allows several PRs',
    details: holds
      ? `Merging this pull request closes ${names.join(', ')}, which other pull requests can also work on. In the description, write ${partOfReferences} in place of the closing keyword of each issue. If ${hasSeveralIssues ? 'issues are linked in the sidebar, also remove those links, or ask a maintainer to remove them' : 'an issue is linked in the sidebar, also remove that link, or ask a maintainer to remove it'}.`
      : undefined,
  };
}
