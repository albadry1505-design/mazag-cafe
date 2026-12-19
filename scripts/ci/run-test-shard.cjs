#!/usr/bin/env node
/*
 * CI test sharding for the FloCafe "Core test suite" (`npm test`).
 *
 * The canonical, ordered suite list lives in package.json's "test" script as a
 * chain of `node scripts/run-test.cjs npm run test:<name>` invocations. This helper
 * reads that script at run time (so there is no second list to drift), assigns
 * suites to shards round-robin by position, and runs this shard's subset with
 * the same `run-test.cjs` wrapper that `npm test` uses.
 *
 * Usage:
 *   SHARD_TOTAL=4 SHARD_INDEX=0 node scripts/ci/run-test-shard.cjs
 *
 * The `pretest` hook (test:payment-methods-split) is intentionally NOT run here;
 * CI runs it as its own step before the shards, mirroring `npm test`'s pretest.
 */

'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

function parseIntEnv(name, value, fallback, min) {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min) {
    console.error(`Invalid ${name}=${value}: expected an integer >= ${min}.`);
    process.exit(2);
  }
  return n;
}

const SUITE_PATTERN = /(?:node\s+scripts\/run-test\.cjs\s+)?npm\s+run\s+(test:[\w-]+)/g;

function isBatchAggregateScript(scriptName, command) {
  return (
    scriptName.startsWith('test:batch-') &&
    typeof command === 'string' &&
    command.trim().length > 0 &&
    command
      .split('&&')
      .every((part) =>
        /^(?:node\s+scripts\/run-test\.cjs\s+)?npm\s+run\s+test:[\w-]+$/.test(part.trim()),
      )
  );
}

/**
 * Extracts ordered leaf suites from `pkg.scripts.test`, expanding `test:batch-*`
 * aggregate scripts so Windows cmd length stays under 8,191 chars while CI sharding
 * keeps one flat round-robin queue of every leaf suite.
 */
function extractOrderedSuites(scripts, entryScript = 'test', visited = new Set()) {
  const rawCommand = scripts && scripts[entryScript];
  if (typeof rawCommand !== 'string' || rawCommand.length === 0 || visited.has(entryScript)) {
    return [];
  }
  visited.add(entryScript);
  const suites = [];
  const pattern = new RegExp(SUITE_PATTERN.source, 'g');
  let match;
  while ((match = pattern.exec(rawCommand)) !== null) {
    const suiteName = match[1];
    if (isBatchAggregateScript(suiteName, scripts[suiteName])) {
      for (const nested of extractOrderedSuites(scripts, suiteName, visited)) {
        if (!suites.includes(nested)) suites.push(nested);
      }
    } else if (!suites.includes(suiteName)) {
      suites.push(suiteName);
    }
  }
  return suites;
}

function main() {
  const total = parseIntEnv('SHARD_TOTAL', process.env.SHARD_TOTAL, 2, 1);
  const index = parseIntEnv('SHARD_INDEX', process.env.SHARD_INDEX, 0, 0);
  if (index >= total) {
    console.error(`Invalid SHARD_INDEX=${index}: must be < SHARD_TOTAL=${total}.`);
    process.exit(2);
  }

  const packageJsonPath = path.join(__dirname, '..', '..', 'package.json');
  const pkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
  const scripts = pkg.scripts || {};
  const testScript = scripts.test;
  if (typeof testScript !== 'string' || testScript.length === 0) {
    console.error('package.json has no "test" script to shard.');
    process.exit(2);
  }

  const suites = extractOrderedSuites(scripts, 'test');

  if (suites.length === 0) {
    console.error('Could not extract any test suites from package.json "test" script.');
    process.exit(2);
  }

  const mine = suites.filter((_, i) => i % total === index);
  console.log(
    `[test-shard] shard ${index}/${total}: ${mine.length}/${suites.length} suites (total across shards).`,
  );

  let failed = false;
  for (const suite of mine) {
    console.log(`\n=== [shard ${index}] ${suite} ===`);
    const result = spawnSync('node', ['scripts/run-test.cjs', 'npm', 'run', suite], {
      stdio: 'inherit',
      env: process.env,
    });
    if (result.error || result.signal || result.status !== 0) {
      console.error(`[shard ${index}] FAILED: ${suite}`);
      failed = true;
      break;
    }
  }

  process.exit(failed ? 1 : 0);
}

if (require.main === module) {
  main();
}

module.exports = {
  extractOrderedSuites,
};
