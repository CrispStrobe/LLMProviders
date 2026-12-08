'use strict';

/**
 * Hetzner Inference API — pay-per-token, OpenAI- and Anthropic-compatible.
 * Hetzner Online GmbH, Gunzenhausen (Germany); hosted in Hetzner's own
 * European data centres. Paid service since 2026-12 (the free experiment at
 * /api/v1 is gone); base URL https://inference.hetzner.com/v1.
 *
 * The product page is server-rendered: every model is a
 * `.inference-models-row` whose input cell holds the regular price and, when
 * offered, a second "cached" price; prices sit in the `eurPrice` attribute of
 * `<ho-price-container>`. A JSON blob (`data-inference-code-models`) maps the
 * display names ("GLM 5.3") to the API ids ("zai-org/GLM-5.3"); the API id is
 * used as the model name so it matches what clients send.
 *
 * Prices are EUR per 1M tokens, excl. VAT.
 *
 * Source: https://www.hetzner.com/ai/inference-api/  (verified 2026-12-08, 4 models)
 */

const cheerio = require('cheerio');
const { getText } = require('../fetch-utils');

const PAGE_URL = 'https://www.hetzner.com/ai/inference-api/';

const num = (v) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : undefined;
};

async function fetchHetzner() {
  const html = await getText(PAGE_URL, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'en-US,en;q=0.9',
    },
  });
  const $ = cheerio.load(html);

  // Display name -> API id, from the code-example widget(s).
  const apiNames = new Map();
  $('script[data-inference-code-models]').each((_, el) => {
    try {
      const data = JSON.parse($(el).html());
      for (const m of data.models || []) if (m.name && m.apiName) apiNames.set(m.name, m.apiName);
    } catch { /* widget changed shape — fall back to display names */ }
  });

  const models = [];
  const seen = new Set();
  $('.inference-models-row').each((_, row) => {
    const display = $(row).find('.inference-models-model-name').first().text().trim();
    if (!display || seen.has(display)) return;
    const tasks = ($(row).attr('data-tasks') || '').toLowerCase().split(/\s+/);

    const inputPrices = $(row).find('.inference-models-input ho-price-container')
      .map((_, c) => num($(c).attr('eurprice'))).get();
    const outputPrices = $(row).find('.inference-models-output ho-price-container')
      .map((_, c) => num($(c).attr('eurprice'))).get();
    const input = inputPrices[0];
    if (input == null) return;

    const name = apiNames.get(display) || display;
    const entry = { name, display_name: display, currency: 'EUR', input_price_per_1m: input };
    if (tasks.includes('embedding')) {
      entry.type = 'embedding';
      entry.output_price_per_1m = 0;
    } else {
      entry.type = tasks.includes('vision') ? 'vision' : 'chat';
      entry.output_price_per_1m = outputPrices[0] ?? 0;
      if (tasks.includes('vision')) entry.capabilities = ['vision'];
    }
    // The second price in the input cell is the cached-input rate.
    if (inputPrices.length > 1 && inputPrices[1] != null) entry.cached_input_price_per_1m = inputPrices[1];
    if (/^[^/\s]+\/[^/\s]+$/.test(name)) entry.hf_id = name;

    seen.add(display);
    models.push(entry);
  });

  if (models.length === 0) {
    throw new Error('No models parsed from the Hetzner Inference API page (structure changed?)');
  }
  models.sort((a, b) => a.input_price_per_1m - b.input_price_per_1m);
  return models;
}

module.exports = { fetchHetzner, providerName: 'Hetzner' };

// Run standalone: node scripts/providers/hetzner.js
if (require.main === module) {
  fetchHetzner()
    .then((models) => {
      console.log(`Fetched ${models.length} models from Hetzner\n`);
      models.forEach((m) =>
        console.log(
          `  ${m.name.padEnd(28)} ${m.type.padEnd(10)} €${m.input_price_per_1m} / €${m.output_price_per_1m}` +
            (m.cached_input_price_per_1m != null ? `   cached €${m.cached_input_price_per_1m}` : '')
        )
      );
    })
    .catch((err) => {
      console.error('Error:', err.message);
      process.exit(1);
    });
}
