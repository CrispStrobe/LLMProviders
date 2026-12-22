'use strict';

/**
 * Provider fetcher health check.
 *
 * Runs every provider fetcher and asserts it still returns a sane number of
 * models. This catches the failure mode where an upstream page/API changes
 * shape and a scraper silently returns 0 (or throws) — as happened when Nebius
 * rebranded to Token Factory and Mistral moved to Astro.
 *
 * Exit code:
 *   0 — all checked providers healthy
 *   1 — one or more providers broke (below their minimum, or threw)
 *
 * Providers that require an API key are only checked when that key is present
 * in the environment; otherwise they are reported as SKIP (neutral), so the
 * check still passes on forks / environments without secrets.
 *
 * Providers marked `blocked` are still fetched, so a recovery shows up as PASS,
 * but a failure is reported as SKIP with the reason (and a CI warning) instead
 * of failing the run: the source refuses automated clients and nothing in this
 * repo can fix that.
 *
 * Usage: node scripts/healthcheck.js
 */

const path = require('path');
// Load any local .env via load-env so keyed-provider
// detection is deterministic before we probe process.env. No-op in CI.
require('./load-env').loadEnv();

// key: provider module under scripts/providers/
// min: lowest model count we still consider healthy (set well below the live
//      count so normal catalog churn never trips it, but a broken scraper does)
// keyEnv: env var(s) required to reach the source (null = public scrape).
//         An array means any one of them is enough.
const CHECKS = [
  { key: 'scaleway',          min: 8,   keyEnv: null },
  { key: 'ovhcloud',          min: 10,  keyEnv: null },
  { key: 'stackit',           min: 4,   keyEnv: null },
  { key: 'mistral',           min: 10,  keyEnv: null },
  { key: 'langdock',          min: 12,  keyEnv: null },
  { key: 'groq',              min: 8,   keyEnv: null },
  { key: 'infomaniak',        min: 6,   keyEnv: null },
  { key: 'ionos',             min: 5,   keyEnv: null },
  { key: 'black-forest-labs', min: 6,   keyEnv: null },
  // The public page answers 403 to automated clients since 2026-11; the API needs a key.
  { key: 'nebius',            min: 10,  keyEnv: 'NEBIUS_API_KEY' },
  { key: 'nscale',            min: 5,   keyEnv: ['NSCALE_TOKEN', 'NSCALE_API_KEY'] },
  { key: 'eurouter',          min: 80,  keyEnv: null },
  { key: 'hostyourai',        min: 15,  keyEnv: null },
  { key: 'hetzner',           min: 2,   keyEnv: null },
  { key: 'regolo',            min: 6,   keyEnv: null },
  { key: 'tensorx',           min: 6,   keyEnv: null },
  // Small catalog: 4 models, one of them retiring on 2027-01-15.
  { key: 'verda',             min: 2,   keyEnv: null },
  { key: 'requesty',          min: 40,  keyEnv: null },
  { key: 'openrouter',        min: 80,  keyEnv: null },
];

const TIMEOUT_MS = 120000;

function loadFetcher(key) {
  const mod = require(path.join(__dirname, 'providers', key));
  const fn = Object.values(mod).find((v) => typeof v === 'function');
  if (!fn) throw new Error(`module ${key} exports no fetcher function`);
  return { fn, providerName: mod.providerName || key };
}

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms)),
  ]).catch((e) => { throw new Error(`${label}: ${e.message}`); });
}

// A known-blocked source turns a failure into a neutral SKIP that says why.
function blockedOr(blocked, failure) {
  if (!blocked) return failure;
  const note = `blocked upstream: ${blocked} (${failure.note})`;
  if (process.env.GITHUB_ACTIONS) console.log(`::warning title=${failure.providerName} skipped::${note}`);
  return { ...failure, status: 'SKIP', note };
}

async function main() {
  const results = [];

  for (const check of CHECKS) {
    const { key, min, keyEnv, blocked } = check;
    let providerName = key;

    const keyEnvs = keyEnv == null ? [] : (Array.isArray(keyEnv) ? keyEnv : [keyEnv]);
    if (keyEnvs.length && !keyEnvs.some((k) => process.env[k])) {
      results.push({ key, providerName, status: 'SKIP', count: null, note: `no ${keyEnvs.join(' / ')}` });
      continue;
    }

    try {
      const { fn, providerName: name } = loadFetcher(key);
      providerName = name;
      const models = await withTimeout(Promise.resolve().then(fn), TIMEOUT_MS, key);
      const count = Array.isArray(models) ? models.length : 0;
      if (count >= min) {
        results.push({ key, providerName, status: 'PASS', count, note: `>= ${min}` });
      } else {
        results.push(blockedOr(blocked, { key, providerName, status: 'FAIL', count, note: `expected >= ${min}` }));
      }
    } catch (err) {
      results.push(blockedOr(blocked, { key, providerName, status: 'FAIL', count: null, note: err.message }));
    }
  }

  // Report
  const pad = (s, n) => String(s).padEnd(n);
  console.log('\nProvider fetcher health check\n' + '='.repeat(60));
  for (const r of results) {
    const mark = r.status === 'PASS' ? '✓' : r.status === 'SKIP' ? '–' : '✗';
    const count = r.count == null ? '' : `${r.count} models`;
    console.log(`  ${mark} ${pad(r.status, 5)} ${pad(r.providerName, 20)} ${pad(count, 12)} ${r.note}`);
  }
  console.log('='.repeat(60));

  const failed = results.filter((r) => r.status === 'FAIL');
  const passed = results.filter((r) => r.status === 'PASS').length;
  const skipped = results.filter((r) => r.status === 'SKIP').length;
  console.log(`  ${passed} passed, ${failed.length} failed, ${skipped} skipped\n`);

  if (failed.length) {
    console.error('BROKEN FETCHERS: ' + failed.map((r) => r.providerName).join(', '));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Health check crashed:', err);
  process.exit(1);
});
