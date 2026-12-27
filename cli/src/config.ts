// Configuration loader for the triage CLI.
//
// Lookup order: `--config <path>` > ./.maintainer-tools.json >
// ~/.config/maintainer-tools/config.json.
// All fields are optional; missing fields fall back to sensible defaults.

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import { parsePolicyAges, type PolicyAges } from '@jaegertracing/maintainer-tools-checks';

export interface TriageConfig {
  // Login of the maintainer running the report ("you"). If omitted, the CLI
  // calls the GraphQL `viewer` query.
  viewer?: string;
  // Repos to scan, formatted `owner/name`.
  repos: string[];
  // Logins whose activity counts as maintainer-side activity for the
  // first-response heuristic. Their PRs also receive priority-author treatment.
  maintainers: string[];
  // Intern PRs receive priority-author treatment, but intern activity does not
  // count as a maintainer response on other PRs.
  interns: string[];
  // Additional logins whose actionable PRs surface in the highest-priority
  // bucket and remain exempt from contributor quotas.
  priorityAuthors: string[];
  // Logins that the plan of the reconciler exempts from the quota for new
  // contributors.
  quotaExemptLogins: string[];
  // Per-repo path globs the viewer is a CODEOWNER for. Glob syntax is
  // minimal: `*` (within a path segment), `**` (across segments), and
  // literal characters. Matched against PR file paths.
  codeowners: Record<string, string[]>;
  // Filesystem path for the SQLite cache (see packages/checks/src/cache.ts).
  cachePath: string;
  // Ordered priority labels, highest to lowest (e.g. ["priority:high",
  // "priority:medium", "priority:low"]). When non-empty, the report adds a
  // priority grouping level between repo and bucket: PRs are matched to the
  // first label in the list they carry; unmatched PRs fall into an explicit
  // "(no priority)" group rendered last. When empty, the report renders the
  // flat bucket view used before priority labels were introduced.
  priorityLabels: string[];
  // When true, an outstanding GitHub review request on the viewer no longer
  // fast-tracks a PR into "review-requested-on-you" (which otherwise
  // overrides every hide rule). Anyone who can open a PR can request review
  // from you, so the bucket carries no trust signal on its own; PRs fall
  // through to normal classification instead. Default false.
  ignoreReviewRequestedOnYou: boolean;
  // The ages, in days, at which the policies act. An age that the file
  // leaves out has its value of `DEFAULT_POLICY_AGES`.
  ages: PolicyAges;
}

interface RawConfig {
  ages?: unknown;
  viewer?: string;
  repos?: string[];
  maintainers?: string[];
  interns?: string[];
  priorityAuthors?: string[];
  quotaExemptLogins?: string[];
  codeowners?: Record<string, string[]>;
  cachePath?: string;
  priorityLabels?: string[];
  ignoreReviewRequestedOnYou?: boolean;
}

const DEFAULT_CACHE_PATH = join(
  process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'),
  'maintainer-tools',
  'pr-cache.sqlite',
);

// The home-directory path is also where `config-setup.ts` writes a sample
// config, so it's exported rather than folded anonymously into the list.
export const HOME_CONFIG_PATH = join(
  process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'),
  'maintainer-tools',
  'config.json',
);

export const DEFAULT_CONFIG_PATHS = [
  join(process.cwd(), '.maintainer-tools.json'),
  HOME_CONFIG_PATH,
];

export function loadConfig(explicitPath?: string): TriageConfig {
  const path = explicitPath ?? findExistingConfigPath();
  if (!path) {
    throw new Error(
      `No config found. Looked at: ${DEFAULT_CONFIG_PATHS.join(', ')}. ` +
        `Pass --config <path> or create one of the default paths. ` +
        `Sample configs: cli/config.example.json (generic) and cli/config.example.jaeger.json (Jaeger org).`,
    );
  }

  const raw = JSON.parse(readFileSync(resolve(path), 'utf8')) as RawConfig;
  if (!raw.repos || raw.repos.length === 0) {
    throw new Error(`Config at ${path} must include a non-empty "repos" array.`);
  }
  for (const r of raw.repos) {
    if (!r.includes('/')) {
      throw new Error(`Repo "${r}" must be in "owner/name" form.`);
    }
  }

  return {
    viewer: raw.viewer,
    repos: raw.repos,
    maintainers: validateStringArray(raw.maintainers, 'maintainers', path),
    interns: validateStringArray(raw.interns, 'interns', path),
    priorityAuthors: validateStringArray(raw.priorityAuthors, 'priorityAuthors', path),
    quotaExemptLogins: validateStringArray(raw.quotaExemptLogins, 'quotaExemptLogins', path),
    codeowners: raw.codeowners ?? {},
    cachePath: raw.cachePath ?? DEFAULT_CACHE_PATH,
    priorityLabels: validateStringArray(raw.priorityLabels, 'priorityLabels', path),
    ignoreReviewRequestedOnYou: validateBoolean(
      raw.ignoreReviewRequestedOnYou,
      'ignoreReviewRequestedOnYou',
      path,
    ),
    ages: validateAges(raw.ages, path),
  };
}

function validateAges(value: unknown, configPath: string): PolicyAges {
  try {
    return parsePolicyAges(value);
  } catch (err: unknown) {
    throw new Error(`Config at ${configPath}: ${(err as Error).message}`, { cause: err });
  }
}

function validateStringArray(value: unknown, field: string, configPath: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
    throw new Error(`Config at ${configPath}: "${field}" must be an array of strings.`);
  }
  return value as string[];
}

function validateBoolean(value: unknown, field: string, configPath: string): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value !== 'boolean') {
    throw new Error(`Config at ${configPath}: "${field}" must be a boolean.`);
  }
  return value;
}

export function findExistingConfigPath(): string | undefined {
  for (const p of DEFAULT_CONFIG_PATHS) {
    try {
      readFileSync(p, 'utf8');
      return p;
    } catch {
      // not found, keep looking
    }
  }
  return undefined;
}
