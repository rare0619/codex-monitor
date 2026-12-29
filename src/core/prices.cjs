'use strict';
const { createHash } = require('node:crypto');
const bundled = require('./api-prices.json');
// Ignore the order of models, tiers and the last check time. Reprice history
// only when the actual rates or context boundary change.
function rateRevision({ models, shortUpTo }) {
  const rates = Object.keys(models)
    .sort()
    .map((model) => [
      model,
      Object.keys(models[model])
        .sort()
        .map((tier) => [tier, models[model][tier]]),
    ]);
  return createHash('sha256')
    .update(JSON.stringify([shortUpTo, rates]))
    .digest('hex');
}
let sheet = { ...bundled, syncedAt: 0, syncState: 'bundled' };
let revision = rateRevision(sheet);
let quotes = new WeakMap();
function setSheet(next) {
  const nextRevision = rateRevision(next);
  if (nextRevision !== revision) quotes = new WeakMap();
  revision = nextRevision;
  sheet = next;
}
function quoteForRow(row) {
  // Log rows are append-only. Copies with different usage must be priced anew.
  if (!quotes.has(row)) quotes.set(row, quote(row.model, row.u, row.tier));
  return quotes.get(row);
}
// One integer unit is 1e-10 USD. Rates are dollars / million, with up to 4 decimal places.
const SCALE = 1e10;
const usd = (amount) => amount / SCALE;
function normalizeTier(tier) {
  const t = String(tier ?? '').toLowerCase();
  return t === 'priority' ? 'fast' : ['default', 'auto', 'standard', ''].includes(t) ? 'standard' : t;
}
function quote(model, u, tier) {
  const [input, cached, output, , total] = u;
  const write = u.write ?? 0;
  const key = String(model ?? '').replace(/-\d{4}-\d\d-\d\d$/, '');
  const band = normalizeTier(tier);
  const tiers = Object.hasOwn(sheet.models, key) ? sheet.models[key] : null;
  const pricing = tiers && Object.hasOwn(tiers, band) ? tiers[band] : null;
  const long = !!pricing && pricing.length === 2 && input > sheet.shortUpTo;
  const rates = pricing?.[long ? 1 : 0];
  const result = { tier: band, assumed: !tier || tier === 'auto', long, units: null, reason: null };
  function skip(reason) {
    return { ...result, reason };
  }
  if (!tiers) return skip('模型无报价');
  if (!rates || rates[0] == null || rates[2] == null) return skip('此档位或长度无报价');
  if (u.knownCache === false && input > 0 && rates[1] != null) return skip('缓存读取计数缺失');
  if (
    ![input, cached, output, write].every((v) => Number.isSafeInteger(v) && v >= 0) ||
    cached + write > input ||
    !Number.isSafeInteger(total) ||
    total !== input + output
  )
    return skip('计数不一致');
  const writePrice = rates[u.retention === '12h' ? 4 : 3];
  if ((cached && rates[1] == null) || (write && writePrice == null)) return skip('缺少缓存报价');
  const part = (n, rate) => n * Math.round((rate || 0) * 10000);
  const fees = [
    part(input - cached - write, rates[0]),
    part(cached, rates[1]),
    part(output, rates[2]),
    part(write, writePrice),
  ];
  const units = fees.reduce((a, b) => a + b, 0);
  if (!Number.isSafeInteger(units)) return skip('金额超出范围');
  return { ...result, units, fees };
}
function emptyCost() {
  return {
    units: 0,
    input: 0,
    read: 0,
    output: 0,
    write: 0,
    priced: 0,
    omitted: 0,
    missingTokens: 0,
    assumed: 0,
    fast: 0,
    long: 0,
  };
}
function addQuote(x, q, tokens) {
  if (q.units == null) {
    x.omitted++;
    x.missingTokens += tokens;
    return;
  }
  x.units += q.units;
  x.input += q.fees[0];
  x.read += q.fees[1];
  x.output += q.fees[2];
  x.write += q.fees[3];
  x.priced++;
  x.assumed += Number(q.assumed);
  x.fast += Number(q.tier === 'fast');
  x.long += Number(q.long);
}
function addCosts(x, y) {
  if (y) for (const k in x) x[k] += y[k];
  return x;
}
function summary(x) {
  return {
    apiEstimateUSD: x.priced ? usd(x.units) : null,
    pricedRequests: x.priced,
    unpricedRequests: x.omitted,
    unpricedTokens: x.missingTokens,
    assumedStandardRequests: x.assumed,
    longContextRequests: x.long,
    fastRequests: x.fast,
  };
}
module.exports = {
  get sheet() {
    return sheet;
  },
  get revision() {
    return revision;
  },
  rateRevision,
  setSheet,
  quoteForRow,
  SCALE,
  usd,
  quote,
  emptyCost,
  addQuote,
  addCosts,
  summary,
  normalizeTier,
};
