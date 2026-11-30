import assert from 'node:assert/strict';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const TESTDATA = fileURLToPath(new URL('../testdata/plan-history/', import.meta.url));

function planHistory(...args: string[]): SpawnSyncReturns<string> {
  return spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      fileURLToPath(new URL('./index.ts', import.meta.url)),
      'plan-history',
      ...args,
    ],
    { encoding: 'utf8' },
  );
}

// `runs/` holds the reports of five runs over nine pull requests, with
// only the fields that the command reads, except for the first entry of
// the first run, whose other fields the command ignores. Pull request 1
// never changes its plan. On 2 a label flaps within an hour. On 3 a label
// comes back after four days and a push. On 4 `stale` is dropped after a
// comment and planned again. On 5 `stale` is planned for seven days, on 6
// for less. On 7 the plan changes to a closing. On 8 the plan drops both
// labels in a run with an unknown mergeable state, which gives no finding
// and does not restart the days of `stale`. On 9 the first run has an
// unknown mergeable state, `stale` is dropped after a comment and planned
// again, and a later drop in a run with an unknown mergeable state gives
// no second finding. After an intended change of the output, regenerate it:
//
//   pnpm exec tsx cli/src/index.ts plan-history cli/testdata/plan-history/runs \
//     > cli/testdata/plan-history/history.md
test('plan-history prints the plan changes and the findings of the kept reports', () => {
  const run = planHistory(`${TESTDATA}runs`);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, readFileSync(`${TESTDATA}history.md`, 'utf8'));
});

test('a label that comes back after more than --flap-hours does not flap', () => {
  assert.match(planHistory(`${TESTDATA}runs`).stdout, /`waiting-for-author` flaps/);
  assert.doesNotMatch(planHistory(`${TESTDATA}runs`, '--flap-hours', '0.5').stdout, /flaps/);
});

test('stale planned for less than --idle-close-days closes no pull request', () => {
  const run = planHistory(`${TESTDATA}runs`, '--idle-close-days', '8');
  assert.equal(run.status, 0, run.stderr);
  assert.doesNotMatch(run.stdout, /would have closed/);
});

test('plan-history refuses a JSON file that is not a report with the time of its run', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'plan-history-'));
  t.after(() => rmSync(dir, { recursive: true }));
  writeFileSync(join(dir, 'plan.json'), '[{"repo":"example/repo","number":1}]');

  const run = planHistory(dir);

  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /plan\.json is not a JSON report with `observedAt`/);
});
