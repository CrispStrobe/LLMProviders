'use strict';

/**
 * TensorX (formerly Tensorix) — pay-per-token open-weight models in the EU.
 * TensorX Ltd, Dublin (Ireland). GPU hosting per its sub-processor list in
 * Helsinki (Verda) and Dublin (Digital Realty); some supporting infrastructure
 * is US-owned (AWS eu-west-1, Cloudflare), so read the DPA before treating it
 * as fully sovereign.
 *
 * The pricing page is a server-rendered table (`.so-pricing-models-table`)
 * with columns Model Name | Description | Provider | Context | Input Price |
 * Cache Read | Output Price. Columns are located by header text, not index.
 * Prices are USD per 1M tokens; "-" means not offered (embeddings have no
 * cache or output price).
 *
 * Source: https://tensorx.ai/pricing/  (verified 2026-12-08, 12 models)
 */

const cheerio = require('cheerio');
const { getText } = require('../fetch-utils');

const PRICING_URL = 'https://tensorx.ai/pricing/';
const VISION_HINTS = ['multimodal', 'vision', 'image'];
const REASON_HINTS = ['reasoning'];

const price = (text) => {
  const s = String(text || '').replace(/[$€,\s]/g, '');
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : undefined;
};

// "1M" -> 1048576 (TensorX advertises 1,048,576-token windows), "256K" -> 256000
function parseContext(text) {
  const m = String(text || '').trim().match(/^([\d.]+)\s*([KkMm])$/);
  if (!m) return undefined;
  const n = parseFloat(m[1]);
  return m[2].toLowerCase() === 'm' ? Math.round(n * 1048576) : Math.round(n * 1000);
}

async function fetchTensorx() {
  const html = await getText(PRICING_URL, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      Accept: 'text/html,application/xhtml+xml',
    },
  });
  const $ = cheerio.load(html);
  const table = $('table.so-pricing-models-table').first();
  const headers = table.find('thead th').map((_, th) => $(th).text().trim().toLowerCase()).get();
  const col = (re) => headers.findIndex((h) => re.test(h));
  const iName = col(/model/), iDesc = col(/description/), iCtx = col(/context/);
  const iIn = col(/input/), iCache = col(/cache/), iOut = col(/output/);
  if ([iName, iIn, iOut].some((i) => i < 0)) {
    throw new Error(`TensorX pricing table headers changed: ${headers.join(' | ')}`);
  }

  const models = [];
  table.find('tbody tr').each((_, tr) => {
    const cells = $(tr).find('td').map((_, td) => $(td).text().trim()).get();
    const name = cells[iName];
    const input = price(cells[iIn]);
    if (!name || input == null) return;
    const output = price(cells[iOut]);
    const desc = (cells[iDesc] || '').toLowerCase();

    const entry = { name, currency: 'USD', input_price_per_1m: input };
    if (output == null && /embed/i.test(name)) {
      entry.type = 'embedding';
      entry.output_price_per_1m = 0;
    } else {
      const caps = [];
      if (VISION_HINTS.some((k) => desc.includes(k))) caps.push('vision');
      if (REASON_HINTS.some((k) => desc.includes(k))) caps.push('reasoning');
      entry.type = caps.includes('vision') ? 'vision' : 'chat';
      entry.output_price_per_1m = output ?? 0;
      if (caps.length) entry.capabilities = caps;
    }
    const cached = iCache >= 0 ? price(cells[iCache]) : undefined;
    if (cached != null) entry.cached_input_price_per_1m = cached;
    const ctx = iCtx >= 0 ? parseContext(cells[iCtx]) : undefined;
    if (ctx) entry.context_window = ctx;
    models.push(entry);
  });

  if (models.length === 0) throw new Error('No models parsed from TensorX pricing page (structure changed?)');
  models.sort((a, b) => a.input_price_per_1m - b.input_price_per_1m);
  return models;
}

module.exports = { fetchTensorx, providerName: 'TensorX' };

// Run standalone: node scripts/providers/tensorx.js
if (require.main === module) {
  fetchTensorx()
    .then((models) => {
      console.log(`Fetched ${models.length} models from TensorX\n`);
      models.forEach((m) =>
        console.log(
          `  ${m.name.padEnd(40)} ${m.type.padEnd(10)} $${m.input_price_per_1m} / $${m.output_price_per_1m}` +
            (m.cached_input_price_per_1m != null ? `   cached $${m.cached_input_price_per_1m}` : '')
        )
      );
    })
    .catch((err) => {
      console.error('Error:', err.message);
      process.exit(1);
    });
}
