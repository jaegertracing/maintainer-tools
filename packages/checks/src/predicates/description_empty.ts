import type { BaseFactValue } from '../rules/model.js';
import type { PullRequest } from '../types.js';

export const MIN_BODY_LENGTH = 20;

export function descriptionEmptyPredicate(pr: PullRequest): BaseFactValue {
  const meaningful = strippedLength(pr.body ?? '');
  const triggered = meaningful < MIN_BODY_LENGTH;
  return {
    holds: triggered,
    summary: triggered
      ? `PR description is empty or only template stubs (${meaningful} chars of content)`
      : 'PR description present',
    details: triggered
      ? 'Add a short summary of what changed and why. A PR with no description forces every reviewer to reconstruct the intent from the diff.'
      : undefined,
  };
}

function strippedLength(body: string): number {
  return stripHtmlComments(body)
    .replace(/^#+\s.*$/gm, '')
    .replace(/^[-*]\s*$/gm, '')
    .replace(/\s+/g, '').length;
}

// A scan by index avoids the polynomial backtracking that CodeQL flags on
// `/<!--[\s\S]*?-->/g` against an input like `<!--<!--<!--...` with no
// closing `-->`. It also avoids the CodeQL warning "incomplete
// multi-character sanitization", because an index slice consumes each
// `<!-- ... -->` pair, where a regex substitution could leave a partial
// marker behind.
function stripHtmlComments(s: string): string {
  let out = '';
  let i = 0;
  while (i < s.length) {
    const start = s.indexOf('<!--', i);
    if (start === -1) {
      out += s.slice(i);
      break;
    }
    out += s.slice(i, start);
    const end = s.indexOf('-->', start + 4);
    if (end === -1) {
      out += s.slice(start);
      break;
    }
    i = end + 3;
  }
  return out;
}
