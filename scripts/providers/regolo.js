'use strict';

/**
 * Regolo.ai — pay-per-token or subscription inference on open models.
 * Run by Seeweb S.r.l. (Italy) in its own Italian data centres; zero data
 * retention per its terms.
 *
 * Pricing: the public pricing page renders each category as a CSS grid (no
 * <table>). The "Large Language Models" panel (#models-tab-chat) has the
 * columns Model | Input €/1M | Output €/1M | Subscription. Other panels
 * (embedding per request, speech per second, image, OCR, rerank) use units
 * this schema does not have, so they are ignored.
 *
 * Subscription weighting: the public, keyless OpenAI-compatible /v1/models
 * endpoint reports a `usage_multiplier` per model. On the flat-rate plans a
 * token of a model with multiplier 5 (e.g. glm5.3) uses up 5 tokens of the
 * monthly pool. It is carried through as `subscription_usage_multiplier`.
 *
 * No cached-input price is published: Regolo's prefix caching speeds up
 * requests but is not discounted (its "Context engineering 101, part 3" post:
 * the Core plan is "a unified token pool rather than per-token cached-input
 * billing tiers").
 *
 * Sources: https://regolo.ai/pricing/ and https://api.regolo.ai/v1/models
 *          (verified 2026-12-08, 12 chat models)
 */

const cheerio = require('cheerio');
const { getText, getJson } = require('../fetch-utils');

const PRICING_URL = 'https://regolo.ai/pricing/';
const MODELS_URL = 'https://api.regolo.ai/v1/models';

const REASON_KEYWORDS = ['deepseek', 'glm', 'gpt-oss', 'qwen3'];

const price = (text) => {
  const n = parseFloat(String(text || '').replace(/[€$\s]/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : undefined;
};

const getSizeB = (name) => {
  const m = (name || '').match(/(?:\b|-)(\d+(?:\.\d+)?)b(?:\b|-|$)/i);
  if (!m) return undefined;
  const n = parseFloat(m[1]);
  return n > 0 && n < 2000 ? n : undefined;
};

async function fetchMultipliers() {
  try {
    const data = await getJson(MODELS_URL, { retries: 1 });
    return new Map((data.data || [])
      .filter((m) => typeof m.usage_multiplier === 'number')
      .map((m) => [m.id, m.usage_multiplier]));
  } catch (e) {
    console.warn(`  (Regolo /v1/models unavailable: ${e.message} — no subscription multipliers)`);
    return new Map();
  }
}

async function fetchRegolo() {
  const [html, multipliers] = await Promise.all([
    getText(PRICING_URL, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    }),
    fetchMultipliers(),
  ]);
  const $ = cheerio.load(html);
  const panel = $('#models-tab-chat');
  if (!panel.length) throw new Error('Regolo pricing page: chat panel (#models-tab-chat) not found');

  const models = [];
  const seen = new Set();
  // Every data row is a 4-cell grid: name | input | output | subscription.
  panel.find('div.grid').each((_, row) => {
    const cells = $(row).children('div').map((_, c) => $(c).text().trim()).get();
    if (cells.length !== 4) return;
    const [name, inText, outText, plan] = cells;
    const input = price(inText);
    const output = price(outText);
    if (!name || input == null || output == null || seen.has(name)) return;

    const entry = {
      name,
      type: 'chat',
      input_price_per_1m: input,
      output_price_per_1m: output,
      currency: 'EUR',
    };
    if (REASON_KEYWORDS.some((k) => name.toLowerCase().includes(k))) entry.capabilities = ['reasoning'];
    if (/included/i.test(plan)) {
      entry.subscription_included = true;
      if (multipliers.has(name)) entry.subscription_usage_multiplier = multipliers.get(name);
    }
    const size_b = getSizeB(name);
    if (size_b) entry.size_b = size_b;
    seen.add(name);
    models.push(entry);
  });

  if (models.length === 0) throw new Error('No models parsed from Regolo pricing page (structure changed?)');
  models.sort((a, b) => a.input_price_per_1m - b.input_price_per_1m);
  return models;
}

module.exports = { fetchRegolo, providerName: 'Regolo' };

// Run standalone: node scripts/providers/regolo.js
if (require.main === module) {
  fetchRegolo()
    .then((models) => {
      console.log(`Fetched ${models.length} models from Regolo\n`);
      models.forEach((m) =>
        console.log(
          `  ${m.name.padEnd(24)} €${m.input_price_per_1m} / €${m.output_price_per_1m}` +
            (m.subscription_usage_multiplier != null ? `   plan ×${m.subscription_usage_multiplier}` : '')
        )
      );
    })
    .catch((err) => {
      console.error('Error:', err.message);
      process.exit(1);
    });
}
