'use strict';

/**
 * Verda (formerly DataCrunch) — pay-per-token open-weight models in the EU.
 * Helsinki, Finland; own data centres in Finland and Germany. Verda Inference
 * has been in preview since November 2026.
 *
 * Prices come from the server-rendered table in the "Inference" section of the
 * pricing page: Model | Context | Input | Cache read | Output, per 1M tokens.
 * Columns are located by header text, not index. A discounted cell holds the
 * price billed now plus a struck-through "usual price"; we store the billed
 * one, so the daily run picks up the end of an offer by itself.
 *
 * Capabilities, weights (HF id) and the processing country come from the
 * Markdown docs, one page per model. They are optional: if the docs are
 * unreachable or a model has no page yet, its price is still returned.
 *
 * Sources: https://verda.com/pricing
 *          https://docs.verda.com/inference/models/index.md
 * (verified 2026-12-22, 4 models)
 */

const cheerio = require('cheerio');
const { getText } = require('../fetch-utils');

// Without the parameter the site may choose the currency itself.
const PRICING_URL = 'https://verda.com/pricing?currency=usd';
const DOCS_INDEX_URL = 'https://docs.verda.com/inference/models/index.md';

const COUNTRY_CODES = { germany: 'DE', finland: 'FI' };

const normName = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function parsePrice(text) {
  const m = String(text).replace(/,/g, '').match(/([$€])\s*(\d+(?:\.\d+)?)/);
  return m ? { currency: m[1] === '€' ? 'EUR' : 'USD', value: parseFloat(m[2]) } : undefined;
}

function parsePricing(html) {
  const $ = cheerio.load(html);
  const text = (el) => $(el).text().replace(/\s+/g, ' ').trim();

  for (const table of $('table').get()) {
    const headers = $(table).find('th').map((_, th) => text(th).toLowerCase()).get();
    const col = (re) => headers.findIndex((h) => re.test(h));
    const iName = col(/^model/), iCtx = col(/context/);
    const iIn = col(/^input/), iCache = col(/cache/), iOut = col(/^output/);
    if ([iName, iIn, iOut].some((i) => i < 0)) continue;

    const models = [];
    $(table).find('tr').each((_, tr) => {
      const cells = $(tr).find('td');
      if (!cells.length) return;
      const priceAt = (i) => {
        if (i < 0) return undefined;
        const cell = cells.eq(i).clone();
        cell.find('del, [data-usual-price]').remove();
        return parsePrice(cell.text());
      };
      const name = text(cells.eq(iName));
      const input = priceAt(iIn), output = priceAt(iOut), cached = priceAt(iCache);
      if (!name || !input || !output) return;

      const entry = {
        name,
        type: 'chat',
        currency: input.currency,
        input_price_per_1m: input.value,
        output_price_per_1m: output.value,
      };
      if (cached) entry.cached_input_price_per_1m = cached.value;
      // The exact window is in the tooltip: title="1,048,576 tokens".
      const title = iCtx < 0 ? '' : cells.eq(iCtx).find('[title]').attr('title') || '';
      const ctx = parseInt(title.replace(/,/g, ''), 10);
      if (ctx) entry.context_window = ctx;
      models.push(entry);
    });
    if (models.length) return models;
  }
  throw new Error('No token price table on the Verda pricing page (structure changed?)');
}

// Docs index row: | [GLM 5.4](https://docs.verda.com/inference/models/glm-5-4/) | Z.ai | `glm-5-4` |
function parseDocsIndex(md) {
  const pages = new Map();
  for (const m of md.matchAll(/^\|\s*\[([^\]]+)\]\((https:\/\/docs\.verda\.com\/inference\/models\/[^)\s]+?)\/?\)/gm)) {
    pages.set(normName(m[1]), `${m[2]}/index.md`);
  }
  return pages;
}

function parseModelDoc(md) {
  const spec = (label) =>
    (md.match(new RegExp(`^\\|\\s*${label}\\s*\\|\\s*(.*?)\\s*\\|\\s*$`, 'mi')) || [])[1] || '';
  const features = spec('Features').toLowerCase();
  const details = {};

  const caps = [];
  if (/image/i.test(spec('Input'))) caps.push('vision');
  if (features.includes('tool')) caps.push('tools');
  if (features.includes('reasoning')) caps.push('reasoning');
  if (caps.length) details.capabilities = caps;
  if (caps.includes('vision')) details.type = 'vision';

  const hf = spec('Weights').match(/huggingface\.co\/([^/\s)]+\/[^/\s)]+)/);
  if (hf) details.hf_id = hf[1];

  // All or nothing: a country we cannot map must not be dropped silently.
  const countries = spec('Runs in').split(/,|\band\b/).map((s) => s.trim().toLowerCase()).filter(Boolean);
  const codes = countries.map((c) => COUNTRY_CODES[c]);
  if (codes.length && codes.every(Boolean)) details.processing_regions = codes;
  else if (codes.length) console.warn(`  ⚠ Verda: unknown processing country "${spec('Runs in')}"`);

  return details;
}

async function fetchVerda() {
  const [html, docsIndex] = await Promise.all([
    getText(PRICING_URL),
    getText(DOCS_INDEX_URL, { retries: 2 }).catch((err) => {
      console.warn(`  ⚠ Verda docs unavailable: ${err.message}`);
      return '';
    }),
  ]);
  const models = parsePricing(html);
  const pages = parseDocsIndex(docsIndex);

  await Promise.all(models.map(async (model) => {
    const url = pages.get(normName(model.name));
    if (!url) return;
    try {
      Object.assign(model, parseModelDoc(await getText(url, { retries: 2 })));
    } catch (err) {
      console.warn(`  ⚠ Verda docs for ${model.name}: ${err.message}`);
    }
  }));

  return models.sort((a, b) => a.input_price_per_1m - b.input_price_per_1m);
}

module.exports = { fetchVerda, providerName: 'Verda' };

// Run standalone: node scripts/providers/verda.js
if (require.main === module) {
  fetchVerda()
    .then((models) => {
      console.log(`Fetched ${models.length} models from Verda\n`);
      models.forEach((m) =>
        console.log(
          `  ${m.name.padEnd(28)} ${m.type.padEnd(8)} ${m.currency} ${m.input_price_per_1m} / ${m.output_price_per_1m}` +
            (m.cached_input_price_per_1m != null ? `   cached ${m.cached_input_price_per_1m}` : '') +
            `   ${m.hf_id || '-'}   ${(m.processing_regions || []).join(',')}   ${(m.capabilities || []).join(',')}`
        )
      );
    })
    .catch((err) => {
      console.error('Error:', err.message);
      process.exit(1);
    });
}
