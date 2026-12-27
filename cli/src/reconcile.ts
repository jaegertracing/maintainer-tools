// `maintainer-tools reconcile` subcommand: a run of the reconciler of RFC
// 0003. It derives the plan of every open pull request and
// reports the changes that bring each one to its plan. It makes them only
// with `--write`; without it the run is in shadow mode.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { parseArgs } from 'node:util';

import {
  ACTIONS_BOT_LOGIN,
  applyChanges,
  createChangeWriter,
  type GraphqlClient,
  reconcileBeforeWrite,
  reconcile,
} from '@jaegertracing/maintainer-tools-checks';
import type { PrCache } from '@jaegertracing/maintainer-tools-checks/cache';
import { loadConfigInteractive } from './config-setup.js';
import { log } from './log.js';
import { openCacheIfEnabled } from './open-cache.js';
import { renderReconcileHtml } from './render/reconcile-html.js';
import { renderReconcileJson, renderReconcileMarkdown } from './render/reconcile.js';
import { makeClient } from './scan.js';
import {
  fetchPullRequestAndPermissionsAgain,
  gatherSnapshot,
  readSnapshot,
  type TriageSnapshot,
  writeSnapshot,
} from './snapshot.js';
import { resolveToken } from './token.js';

// `ysh-bot` opens pull requests on behalf of a maintainer. This list copies
// `EXEMPT_AUTHORS` in `pr-quota-manager.js` of `jaegertracing/jaeger`.
const QUOTA_EXEMPT_LOGINS = ['ysh-bot'];

const RECONCILE_HELP = `Usage: maintainer-tools reconcile [options]

Run the lifecycle reconciler: derive the labels, the comment
and the closing of every open pull request, and report what differs from
its state on GitHub. Without --write nothing is changed on GitHub.

Options:
  --config <path>     Path to JSON config (overrides discovery).
  --repo <slug>       Run against one repo (owner/repo) instead of all
                      configured repos.
  --format <fmt>      Output format: \`html\` (default), \`md\` or \`json\`. The
                      HTML report links each pull request and shows the
                      comment as the author would see it.
  --output <path>     Where to write the report. Pass \`-\` for stdout.
                      Default: ./reconcile.{html,md,json} (based on --format).
  --json-output <path>
                      Write the JSON report to this file as well, whatever
                      --format is, so that one run gives both a report to
                      read and the plan of every pull request. It takes the
                      path of a file, and \`-\` is refused.
  --no-cache          Bypass the SQLite cache for this run.
  --save-snapshot <path>
                      Save the snapshot of this run to a file: everything
                      that was gathered from GitHub, and the clock.
  --snapshot <path>   Reconcile a snapshot written by --save-snapshot
                      instead of gathering one from GitHub. Needs no token
                      and no cache.
  --write             Make the reported changes on GitHub: labels, the
                      comment, and the closing. Needs the token of a
                      GitHub Actions workflow.
  --help              Show this help.

Token lookup order: $GH_TOKEN, $GITHUB_TOKEN, \`gh auth token\`.
`;

// GitHub asks for at least a second between two requests that change
// something.
const MILLISECONDS_BETWEEN_CHANGES = 1000;

type ReconcileFormat = 'html' | 'md' | 'json';

function parseReconcileFormat(raw: string | undefined): ReconcileFormat {
  if (raw === undefined || raw === 'html') return 'html';
  if (raw === 'md') return 'md';
  if (raw === 'json') return 'json';
  throw new Error(`--format must be \`html\`, \`md\` or \`json\` (got "${raw}")`);
}

function writeReport(path: string, payload: string): void {
  const absPath = resolve(path);
  mkdirSync(dirname(absPath), { recursive: true });
  writeFileSync(absPath, payload);
  log(`wrote ${absPath} (${payload.length} bytes)`);
}

export async function runReconcile(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      config: { type: 'string' },
      repo: { type: 'string' },
      format: { type: 'string' },
      output: { type: 'string' },
      'json-output': { type: 'string' },
      'no-cache': { type: 'boolean', default: false },
      'save-snapshot': { type: 'string' },
      snapshot: { type: 'string' },
      write: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h' },
    },
    allowPositionals: false,
  });
  if (values.help) {
    process.stdout.write(RECONCILE_HELP);
    return;
  }
  if (values.snapshot && (values['save-snapshot'] || values['no-cache'])) {
    throw new Error('--snapshot excludes --save-snapshot and --no-cache.');
  }
  if (values.snapshot && values.write) {
    throw new Error('--snapshot excludes --write: a saved snapshot is not the state of GitHub.');
  }
  if (values['json-output'] === '-') {
    throw new Error('--json-output takes the path of a file; only --output writes to stdout.');
  }
  const format = parseReconcileFormat(values.format);
  const output = values.output ?? `reconcile.${format}`;
  const snapshotPath = values.snapshot ?? values['save-snapshot'];
  const reportPaths = [output === '-' ? [] : output, values['json-output'] ?? []]
    .flat()
    .map((path) => resolve(path));
  if (snapshotPath && reportPaths.includes(resolve(snapshotPath))) {
    throw new Error(
      `The snapshot and the report cannot be the same file: ${resolve(snapshotPath)}.`,
    );
  }
  if (new Set(reportPaths).size < reportPaths.length) {
    throw new Error(`--output and --json-output cannot be the same file: ${reportPaths[0]}.`);
  }

  const cfg = await loadConfigInteractive(values.config);
  if (values.repo && !cfg.repos.includes(values.repo)) {
    throw new Error(`--repo ${values.repo} is not one of the configured repos.`);
  }
  const repos = values.repo ? [values.repo] : cfg.repos;

  let snapshot: TriageSnapshot;
  // The client and the token of a run that gathers from GitHub, which a
  // run in write mode uses again.
  let gitHub:
    | {
        client: GraphqlClient;
        token: string;
        cache: PrCache | null;
        collaborators: NonNullable<TriageSnapshot['collaborators']>;
      }
    | undefined;
  if (values.snapshot) {
    log(`snapshot: ${values.snapshot}`);
    const saved = readSnapshot(values.snapshot, cfg.repos);
    // Without the merged counts every author is within the quota, and the
    // plan would remove `pr-quota-reached` from each pull request.
    if (!saved.mergedCounts) {
      throw new Error(
        `The snapshot ${values.snapshot} was gathered with --no-quota, and the quota cannot be decided from it.`,
      );
    }
    // The quota and the duplicates of a pull request are decided from the
    // other open pull requests, and the plan would remove both labels where
    // those are missing.
    if (saved.isPartial) {
      throw new Error(
        `The snapshot ${values.snapshot} was gathered with --pr or --limit, and it does not hold every open pull request.`,
      );
    }
    snapshot = {
      ...saved,
      pullRequests: saved.pullRequests.filter((pr) =>
        repos.includes(`${pr.repo.owner}/${pr.repo.name}`),
      ),
    };
  } else {
    const { token, source } = resolveToken();
    log(`token: ${source}`);
    const cache = await openCacheIfEnabled(cfg.cachePath, values['no-cache']);
    log(cache ? `cache: ${cfg.cachePath}` : 'cache: disabled');
    const client = makeClient(token);
    if (values.write) {
      // The reconciler takes a comment for its own only when the bot of
      // GitHub Actions posted it. Comments under another login would be
      // posted again by every run.
      const login = await client.fetchViewerLogin();
      if (login !== `${ACTIONS_BOT_LOGIN}[bot]`) {
        throw new Error(
          `--write needs the token of a GitHub Actions workflow, and this token is of ${login}.`,
        );
      }
    }
    const gathered = await gatherSnapshot(client, cache, {
      repos,
      viewer: cfg.viewer,
      // The snapshot holds the merged count of every author, so that `triage`
      // can read it. The exemption applies when the plan is decided.
      quotaExemptLogins: new Set<string>(),
      skipQuota: false,
      // A run on every event cannot afford to fetch again each pull request
      // whose rollup is not green.
      needsCurrentChecks: false,
    });
    snapshot = gathered;
    gitHub = { client, token, cache, collaborators: gathered.collaborators };
  }
  // The gathering goes on without the collaborators of a repository in
  // which a permission lookup failed. The plan of each pull request there
  // would then be decided from a fact that is missing, so the run ends.
  const reposWithoutCollaborators = [
    ...new Set(snapshot.pullRequests.map((pr) => `${pr.repo.owner}/${pr.repo.name}`)),
  ].filter((repo) => !snapshot.collaborators?.[repo]);
  if (reposWithoutCollaborators.length > 0) {
    throw new Error(
      `The collaborators of ${reposWithoutCollaborators.join(', ')} were not gathered, and no plan can be derived without them.`,
    );
  }
  if (values['save-snapshot']) {
    writeSnapshot(values['save-snapshot'], snapshot);
    log(`wrote snapshot ${resolve(values['save-snapshot'])}`);
  }

  const openPullRequests = {
    pullRequests: snapshot.pullRequests,
    mergedCounts: snapshot.mergedCounts,
    quotaExemptLogins: new Set(QUOTA_EXEMPT_LOGINS),
    collaborators: snapshot.collaborators,
  };
  const now = new Date(snapshot.now);
  const gathering = gitHub;
  const reconciliations =
    values.write && gathering
      ? await reconcileBeforeWrite(openPullRequests, now, cfg.ages, (pr) => {
          log(
            `write: fetching ${pr.repo.owner}/${pr.repo.name}#${pr.number} again before it is closed`,
          );
          return fetchPullRequestAndPermissionsAgain(
            pr,
            gathering.collaborators,
            gathering.client,
            gathering.cache,
          );
        })
      : reconcile(openPullRequests, now, cfg.ages);
  gathering?.cache?.close();
  const changed = reconciliations.filter(({ changes }) => changes.length > 0);
  log(`reconcile: ${reconciliations.length} open PR(s), ${changed.length} differ from the plan`);

  const jsonReport = renderReconcileJson(reconciliations, snapshot.now, cfg.ages);
  const payload =
    format === 'json'
      ? jsonReport
      : format === 'md'
        ? renderReconcileMarkdown(reconciliations, snapshot.now, values.write === true)
        : renderReconcileHtml(reconciliations, snapshot.now, values.write === true);
  if (output === '-') {
    process.stdout.write(payload);
  } else {
    writeReport(output, payload);
  }
  if (values['json-output']) writeReport(values['json-output'], jsonReport);

  if (values.write && gitHub) {
    const applied = await applyChanges(reconciliations, createChangeWriter(gitHub.token), () =>
      setTimeout(MILLISECONDS_BETWEEN_CHANGES),
    );
    log(
      `write: made ${applied.changesMade} change(s), left ${applied.postponed.length} PR(s) to the next run, and changed none of ${applied.noLongerOpen.length} PR(s) that are no longer open`,
    );
  }
}
