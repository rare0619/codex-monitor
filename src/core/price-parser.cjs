'use strict';

// Only the text-token tables use the accounting units and columns in prices.cjs.
// A missing section or a changed schema invalidates the entire candidate snapshot.
const headings = [
  ['### Standard pricing data', 'standard'],
  ['### Fast pricing data', 'fast'],
  ['### Ultrafast pricing data', 'ultrafast'],
  ['### Batch pricing data', null],
  ['#### Batch', 'batch'],
  ['#### Flex', 'flex'],
];
const ordinary = ['Model', 'Input', 'Output', 'Cached input'];
const context = [
  'Model',
  ...['Short', 'Long'].flatMap((length) =>
    ['input', 'output', 'cached input', '30m write', '12h write'].map(
      (column) => length + ' context ' + column,
    ),
  ),
];

function check(ok, reason) {
  if (!ok) throw new Error('Invalid text-token pricing: ' + reason);
}

function dollars(value) {
  if (value === '-') return null;
  // The integer accounting engine represents four decimal places per million.
  check(/^\$(?:0|[1-9]\d{0,5})(?:\.\d{1,4})?$/.test(value), 'invalid USD amount');
  return Number(value.slice(1));
}

function rates([input, output, cached, write30m = null, write12h = null], long = false) {
  const row = [input, cached, output, write30m, write12h];
  if (long && row.every((value) => value === null)) return row;
  check(input !== null && output !== null, 'partial rate');
  return row;
}

function cells(line) {
  check(line.startsWith('|') && line.endsWith('|'), 'broken table row');
  return line
    .slice(1, -1)
    .split('|')
    .map((cell) => cell.trim());
}

function readTable(lines, start, tier, models, shortUpTo) {
  const header = cells(lines[start]);
  const split = header.length === context.length;
  const expected = split ? context : ordinary;
  check(header.length === expected.length && header.every((s, i) => s === expected[i]), 'columns');
  const divider = cells(lines[start + 1] || '');
  check(divider.length === header.length && divider.every((s) => /^:?-{3,}:?$/.test(s)), 'divider');
  let i = start + 2;
  for (; i < lines.length && lines[i].startsWith('|'); i++) {
    const row = cells(lines[i]);
    check(row.length === header.length, 'wrong cell count');
    const match = /^([a-z][a-z0-9]*(?:[.-][a-z0-9]+)*)(?: \(<([1-9]\d*)K context length\))?$/.exec(
      row[0],
    );
    check(match && match[1].length <= 128 && !Object.hasOwn(Object.prototype, match[1]), 'model ID');
    const [, id, limit] = match;
    if (limit) check(split && Number(limit) * 1000 === shortUpTo, 'conflicting context limits');
    if (tier === 'standard') {
      check(!Object.hasOwn(models, id), 'duplicate standard model');
      models[id] = {};
    }
    check(Object.hasOwn(models, id), 'missing standard price');
    const model = models[id];
    check(!Object.hasOwn(model, tier), 'duplicate tier price');
    const values = row.slice(1).map(dollars);
    const prices = split ? [rates(values.slice(0, 5)), rates(values.slice(5), true)] : [rates(values)];
    check(!model.standard || model.standard.length === prices.length, 'inconsistent context bands');
    model[tier] = prices;
  }
  check(i > start + 2, 'empty table');
  return { next: i, split };
}

function parsePricing(markdown) {
  check(typeof markdown === 'string', 'expected Markdown');
  const lines = markdown
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim());
  const start = lines.indexOf('<a id="text-tokens"></a>');
  const end = lines.indexOf('<a id="image-tokens"></a>');
  check(lines[0] === '# Pricing' && start > 0 && end > start, 'missing section boundaries');
  check(start === lines.lastIndexOf(lines[start]) && end === lines.lastIndexOf(lines[end]), 'sections');
  const text = lines.slice(start + 1, end);
  const units = text.filter((line) => /^Prices per /.test(line));
  check(units.length === 1 && units[0] === 'Prices per 1M tokens.', 'unexpected unit');
  const bounds = text.filter((line) => /\bup to .* input tokens/i.test(line));
  check(bounds.length === 1, 'missing or ambiguous context limit');
  const limit = /\bup to ([\d,]+) input tokens\b.*\bAbove ([\d,]+) input tokens\b/.exec(bounds[0]);
  check(limit && limit[1] === limit[2] && /^[1-9]\d{0,2}(?:,\d{3})+$/.test(limit[1]), 'context limit');
  const shortUpTo = Number(limit[1].replaceAll(',', ''));
  check(Number.isSafeInteger(shortUpTo), 'context limit out of range');

  const models = {};
  let section = 0;
  let tier = null;
  const tables = new Set();
  for (let i = 0; i < text.length; ) {
    const line = text[i];
    if (line.startsWith('#')) {
      check(headings[section]?.[0] === line, 'unexpected tier heading');
      tier = headings[section++][1];
    } else if (line.includes('|')) {
      check(tier, 'unexpected table');
      const { next, split } = readTable(text, i, tier, models, shortUpTo);
      const key = tier + (split ? ':context' : ':ordinary');
      check(!tables.has(key), 'repeated table');
      tables.add(key);
      i = next;
      continue;
    }
    i++;
  }
  for (const [, name] of headings) {
    if (!name) continue;
    check(tables.has(name + ':context'), 'missing ' + name + ' context table');
    if (name !== 'ultrafast') check(tables.has(name + ':ordinary'), 'missing ' + name + ' table');
  }
  return { models, shortUpTo };
}

module.exports = { parsePricing };
