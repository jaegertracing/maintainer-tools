// Cross-repo PR scanner.
//
// For each configured repo:
//   1. listOpenPRs() — cheap pagination; returns each PR's updatedAt, head
//      SHA, head-commit status check rollup, and linked issues.
//   2. For each PR, check the cache against all four fields; on miss,
//      fetch the full PR and overwrite.
//
// All four fields matter because GitHub does not advance `updatedAt`
// when CI completes (rollup state changes on the commit, not the PR),
// or when a linked issue is closed or relabelled. Comparing the head SHA
// also catches force-pushes that somehow didn't bump updatedAt.
//
// GitHub does not advance `updatedAt` either when the base branch advances
// under the PR, so the mergeable state of a cached PR comes from the list
// query (see `lastSettledMergeable`).
//
// Logs each phase so the user can see what's happening — long fetch loops
// against large repos would otherwise look hung.

import { isDeepStrictEqual } from 'node:util';

import {
  createGraphqlClient,
  type GraphqlClient,
  type PrSummary,
  type PullRequest,
} from '@jaegertracing/maintainer-tools-checks';
import { type CachedPullRequest, type PrCache } from '@jaegertracing/maintainer-tools-checks/cache';

import { log } from './log.js';

// A cached pull request is reused when the list query shows no change, and
// the only thing the list query says about CI is the rollup of all checks.
// While the rollup is failing or pending, one check can pass or fail
// without changing it: a required check is rerun and passes while an
// optional job still fails. The cache would then report the old checks
// forever, so a scan with the `needsCurrentChecks` option reuses such an
// entry for 30 minutes only.
const NOT_GREEN_CI_CACHE_TTL_MS = 30 * 60 * 1000;

export interface ScanResult {
  prs: PullRequest[];
  cacheMisses: number;
  cacheHits: number;
}

export interface ScanOptions {
  // Cap per-repo PR count. Caller-supplied for testing; production runs leave
  // this undefined to scan everything. The list query returns PRs
  // updated-desc, so this samples the most recently active.
  limit?: number;
  // The single checks (`headCheckRuns`) of a returned pull request whose
  // rollup is neither SUCCESS nor absent are at most 30 minutes old. A
  // rollup that is SUCCESS or absent changes when a check fails or starts,
  // so such a pull request is served at any age. Only `ci_failing` and
  // `label_only_failure` read the single checks, so a consumer that reads
  // neither sets the option to false and saves one request for each pull
  // request whose rollup is not green.
  needsCurrentChecks: boolean;
}

export async function scanRepos(
  repos: string[],
  client: GraphqlClient,
  cache: PrCache | null,
  opts: ScanOptions,
): Promise<ScanResult> {
  const all: PullRequest[] = [];
  let misses = 0;
  let hits = 0;

  for (const slug of repos) {
    const [owner, name] = slug.split('/', 2) as [string, string];
    log(`  ${slug}: listing open PRs...`);
    const fullList = await client.listOpenPRs(owner, name);
    const summaries =
      opts.limit !== undefined && fullList.length > opts.limit
        ? fullList.slice(0, opts.limit)
        : fullList;
    log(
      `  ${slug}: ${summaries.length} open PR(s)` +
        (summaries.length < fullList.length ? ` (truncated from ${fullList.length})` : ''),
    );

    // Split into cache-check + fetch passes so the fetch counter reads
    // 1/N out of the number that actually need fetching, not 1/total.
    const toFetch: { summary: PrSummary; cachedPr: PullRequest | undefined }[] = [];
    for (const s of summaries) {
      const cached = cache?.get(owner, name, s.number);
      if (cached && isFresh(cached, s, opts.needsCurrentChecks)) {
        const mergeable = lastSettledMergeable(s.headSha, [s, mergeableAnswerOf(cached.pr)]);
        const pr = mergeable === cached.pr.mergeable ? cached.pr : { ...cached.pr, mergeable };
        // The entry keeps the time of its fetch, which bounds the age of
        // its checks.
        if (pr !== cached.pr) cache?.put(pr, cached.fetchedAt);
        all.push(pr);
        hits++;
        continue;
      }
      toFetch.push({ summary: s, cachedPr: cached?.pr });
    }
    const repoHits = summaries.length - toFetch.length;
    log(`  ${slug}: ${repoHits} cached, ${toFetch.length} to fetch`);

    for (let i = 0; i < toFetch.length; i++) {
      const { summary, cachedPr } = toFetch[i]!;
      log(`  ${slug}#${summary.number}: fetching (${i + 1}/${toFetch.length})`);
      const fetchedPr = await client.fetchPullRequest(owner, name, summary.number);
      const fresh = withSettledAnswers(fetchedPr, cachedPr, summary);
      cache?.put(fresh);
      all.push(fresh);
      misses++;
    }
    log(`  ${slug}: done`);
  }

  return { prs: all, cacheMisses: misses, cacheHits: hits };
}

function headShaOf(pr: PullRequest): string | null {
  return pr.commits[pr.commits.length - 1]?.sha ?? null;
}

// The mergeable state that one source holds for a head commit. The sources
// are the list query, the full query and the cached pull request.
interface MergeableAnswer {
  headSha: string | null;
  mergeable?: PullRequest['mergeable'];
}

function mergeableAnswerOf(pr: PullRequest): MergeableAnswer {
  return { headSha: headShaOf(pr), mergeable: pr.mergeable };
}

// GitHub reports the mergeable state as UNKNOWN while it computes it, which
// after a push to the base branch is its answer for many pull requests at
// once. `merge_conflict` reads UNKNOWN as no conflict, so a pull request
// with a conflict would look free of one until the next scan. The scan
// therefore takes the first of `answers`, ordered newest first, that is
// about `headSha` and is not UNKNOWN.
function lastSettledMergeable(
  headSha: string | null,
  answers: readonly MergeableAnswer[],
): PullRequest['mergeable'] {
  const settledAnswer = answers.find(
    (answer) =>
      answer.headSha === headSha &&
      answer.mergeable !== undefined &&
      answer.mergeable !== 'UNKNOWN',
  );
  return settledAnswer?.mergeable ?? 'UNKNOWN';
}

function isRollupOfUnfinishedChecks(
  rollup: PullRequest['statusCheckRollup'],
): rollup is 'PENDING' | 'EXPECTED' {
  return rollup === 'PENDING' || rollup === 'EXPECTED';
}

// The rollup that one source holds for a head commit. The sources are the
// list query and the pull request of an earlier fetch.
interface RollupAnswer {
  headSha: string | null;
  rollup: PullRequest['statusCheckRollup'] | undefined;
}

function rollupAnswerOf(pr: PullRequest): RollupAnswer {
  return {
    headSha: headShaOf(pr),
    rollup: isRollupOfUnfinishedChecks(pr.statusCheckRollup)
      ? pr.lastSettledRollup
      : pr.statusCheckRollup,
  };
}

// The rollup of a head commit is PENDING or EXPECTED while its checks run
// again, which says nothing about their result. The scan then takes the
// first of `earlierAnswers`, ordered newest first, that is about the same
// head commit and is the rollup of finished checks.
function lastSettledRollup(
  fetchedPr: PullRequest,
  earlierAnswers: readonly RollupAnswer[],
): PullRequest['lastSettledRollup'] {
  if (!isRollupOfUnfinishedChecks(fetchedPr.statusCheckRollup)) return undefined;
  const headSha = headShaOf(fetchedPr);
  for (const { headSha: answeredHeadSha, rollup } of earlierAnswers) {
    if (answeredHeadSha === headSha && rollup && !isRollupOfUnfinishedChecks(rollup)) return rollup;
  }
  return undefined;
}

// A pull request as the full query returned it, with the answers that
// GitHub has not settled taken from earlier answers about the same head
// commit. Those are the list query of the scan, when the fetch is part of
// one, and the pull request of an earlier fetch.
export function withSettledAnswers(
  fetchedPr: PullRequest,
  earlierPr: PullRequest | undefined,
  summary?: PrSummary,
): PullRequest {
  const settledRollup = lastSettledRollup(fetchedPr, [
    ...(summary ? [{ headSha: summary.headSha, rollup: summary.headRollup }] : []),
    ...(earlierPr ? [rollupAnswerOf(earlierPr)] : []),
  ]);
  return {
    ...fetchedPr,
    mergeable: lastSettledMergeable(headShaOf(fetchedPr), [
      mergeableAnswerOf(fetchedPr),
      ...(summary ? [summary] : []),
      ...(earlierPr ? [mergeableAnswerOf(earlierPr)] : []),
    ]),
    ...(settledRollup ? { lastSettledRollup: settledRollup } : {}),
  };
}

// Four-part freshness check. If updatedAt drifted, the PR moved (push,
// comment, review, label). If headSha drifted, the branch was force-pushed
// without bumping updatedAt — rare but possible. If headRollup drifted, CI
// completed and the cached `statusCheckRollup` is stale. If linkedIssues
// drifted, a linked issue was closed, reopened or relabelled.
//
// The comparison of the rollup state covers the checks of a pull request
// whose rollup is SUCCESS or absent, because a check that fails or starts
// then changes the state. Under any other state a check can conclude, fail
// or run again while the state stays the same, so for a scan with the
// `needsCurrentChecks` option such a pull request is fresh for a bounded
// time only.
function isFresh(
  { pr, fetchedAt }: CachedPullRequest,
  s: PrSummary,
  needsCurrentChecks: boolean,
): boolean {
  return (
    pr.updatedAt === s.updatedAt &&
    headShaOf(pr) === s.headSha &&
    pr.statusCheckRollup === s.headRollup &&
    isDeepStrictEqual(pr.linkedIssues, s.linkedIssues) &&
    (!needsCurrentChecks ||
      pr.statusCheckRollup === 'SUCCESS' ||
      pr.statusCheckRollup === null ||
      Date.now() - fetchedAt.getTime() <= NOT_GREEN_CI_CACHE_TTL_MS)
  );
}

export function makeClient(token: string): GraphqlClient {
  return createGraphqlClient(token);
}
