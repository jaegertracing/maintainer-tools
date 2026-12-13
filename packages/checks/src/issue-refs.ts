// What the description of a PR says about the issue that it is for: whether
// it claims an issue at all, which the `no_linked_issue` check asks, and
// which issues it names in a part-of reference.
//
// Only a keyword makes a claim. A bare `#N` mention is not a claim to
// fix anything, and measuring the Jaeger queue bears that out: of 59 distinct
// bare-mention targets across the visible PRs, 33 were other pull requests
// ("follow-up to #123"), so treating bare mentions as issue links would
// manufacture collisions that don't exist.

import type { IssueRef } from './types.js';

const CLOSING_KEYWORDS = 'fix|fixes|fixed|close|closes|closed|resolve|resolves|resolved';

// A part-of reference names an issue that the PR works on and does not
// close, such as one step of an issue with several. GitHub has no keyword
// for it, and a closing keyword or a link in the sidebar would close the
// issue on merge.
const PART_OF_KEYWORDS = String.raw`part\s+of|towards|updates`;

// Issue numbers must fit the signed 32-bit `Int` of GraphQL, which
// `fetchIssues()` declares for them; a larger number would make GitHub
// reject the whole batch.
const MAX_ISSUE_NUMBER = 2 ** 31 - 1;

// Two accepted forms after the keyword:
//   [owner/repo]#123
//   https://github.com/owner/repo/issues/123
//
// GitHub itself does not honour `Fixes: #123` for auto-closing, but the
// colon form is common in Jaeger PR bodies and clearly states intent, so it
// is accepted here. That makes this a record of what the author claims, not a
// prediction of what GitHub will close on merge.
function refRegExp(keywords: string, flags: 'i' | 'gi'): RegExp {
  return new RegExp(
    String.raw`\b(?:${keywords})\b[:\s]+(?:(?<slugOwner>[\w.-]+)\/(?<slugRepo>[\w.-]+))?#(?<num>\d+)` +
      String.raw`|\b(?:${keywords})\b[:\s]+https?:\/\/github\.com\/(?<urlOwner>[\w.-]+)\/(?<urlRepo>[\w.-]+)\/issues\/(?<urlNum>\d+)`,
    flags,
  );
}

const REF_RE = refRegExp(`${CLOSING_KEYWORDS}|${PART_OF_KEYWORDS}`, 'i');
const PART_OF_REF_RE = refRegExp(PART_OF_KEYWORDS, 'gi');

// Jaeger's PR template ships the line `<!-- Example: Resolves #123 -->`, and
// contributors routinely leave it in place. Matching inside HTML comments
// therefore credits those PRs with an issue they never linked, and makes #123
// look like the most contested issue in the repo — it collected four PRs on
// the 2026-08-14 scan. Commented-out text is not a claim, so drop it first.
// Scanned with indexOf rather than a `<!--[\s\S]*?-->` regex: the lazy
// quantifier restarts at every `<!--`, so a body with many unclosed ones costs
// O(n^2) and PR bodies are attacker-controlled input (CodeQL
// js/polynomial-redos). This pass is linear.
function stripComments(body: string): string {
  let out = '';
  let i = 0;
  for (;;) {
    const start = body.indexOf('<!--', i);
    if (start === -1) return out + body.slice(i);
    out += body.slice(i, start) + ' ';
    const end = body.indexOf('-->', start + 4);
    // GitHub hides everything after an unterminated `<!--` when it renders the
    // body, so a reference below one is not a claim a reader would ever see.
    if (end === -1) return out;
    i = end + 3;
  }
}

export function hasIssueRef(body: string): boolean {
  return REF_RE.test(stripComments(body));
}

// The issues that the description names in a part-of reference, each once
// and in the order of the description. A reference without a repository is
// to the repository of the PR.
export function partOfIssueRefs(
  body: string,
  repository: { owner: string; name: string },
): IssueRef[] {
  const refs = new Map<string, IssueRef>();
  for (const { groups } of stripComments(body).matchAll(PART_OF_REF_RE)) {
    const ref = {
      owner: groups?.slugOwner ?? groups?.urlOwner ?? repository.owner,
      repo: groups?.slugRepo ?? groups?.urlRepo ?? repository.name,
      number: Number(groups?.num ?? groups?.urlNum),
    };
    if (ref.number > MAX_ISSUE_NUMBER) continue;
    const key = refKey(ref).toLowerCase();
    if (!refs.has(key)) refs.set(key, ref);
  }
  return [...refs.values()];
}

export function refKey(ref: IssueRef): string {
  return `${ref.owner}/${ref.repo}#${ref.number}`;
}

export function issueUrl(ref: IssueRef): string {
  return `https://github.com/${ref.owner}/${ref.repo}/issues/${ref.number}`;
}
