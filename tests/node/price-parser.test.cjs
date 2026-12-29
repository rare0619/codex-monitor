'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parsePricing } = require('../../src/core/price-parser.cjs');

const { page, tier } = require('./fixtures/pricing.cjs');

test('parses text-only tiers, reorders columns and preserves unavailable rates', () => {
  const { models, shortUpTo } = parsePricing(page().replaceAll('\n', '\r\n'));
  assert.equal(shortUpTo, 192000);
  assert.deepEqual(Object.keys(models), ['demo-2.1', 'demo-mini']);
  const model = models['demo-2.1'];
  assert.deepEqual(model.standard, [
    [2, 0.025, 16, 3.5, 7],
    [9, null, 18, 11, 21],
  ]);
  assert.deepEqual(model.fast, [
    [4, 0.025, 16, 3.5, 7],
    [null, null, null, null, null],
  ]);
  assert.deepEqual([model.ultrafast[0][0], model.batch[0][0], model.flex[0][0]], [6, 1, 3]);
  for (const name of ['standard', 'fast', 'batch', 'flex']) {
    assert.deepEqual(models['demo-mini'][name], [[0.2, null, 0.75, null, null]]);
  }
  assert.equal(models['demo-mini'].ultrafast, undefined);
  assert.deepEqual(parsePricing(page(true)).models['demo-mini'].ultrafast, [
    [0.2, null, 0.75, null, null],
  ]);
});

test('rejects maintenance pages, truncated data, unknown sections and changed unit or threshold', () => {
  const source = page();
  for (const invalid of [
    null,
    '<html>Maintenance</html>',
    source.slice(0, source.indexOf('#### Flex')),
    source.replace('<a id="image-tokens"></a>', ''),
    source.replace('### Fast pricing data', '### Other pricing data'),
    source.replace('#### Flex', '#### Batch'),
    source.replace('1M tokens', '1K tokens'),
    source.replace('Above 192,000', 'Above 256,000'),
    source.replace('192K context', '128K context'),
    source.replaceAll('192,000', '19,20,00'),
    source.replace(tier('#### Flex', 3), tier('#### Flex', 3, false)),
  ]) {
    assert.throws(() => parsePricing(invalid), /Invalid text-token pricing/);
  }
});

test('rejects changed column meaning, malformed rows, duplicate IDs and partial amounts', () => {
  const source = page();
  const rowText = source.split('\n').find((line) => line.startsWith('| demo-mini'));
  for (const invalid of [
    source.replace('Short context output', 'Short context input'),
    source.replace('12h write', '24h write'),
    source.replace('---', '--'),
    source.replace(rowText, ''),
    source.replace(rowText, rowText + '\n' + rowText),
    source.replace(rowText, rowText.slice(0, -1)),
    source.replace(rowText, '| demo-mini | $1 | $2 |'),
    source.replace('demo-mini', '__proto__'),
    source.replace('demo-mini', 'constructor'),
    source.replace('demo-mini', 'other-model'),
    source.replace('$18', '-'),
    ...['1', '€2', '$2 per token', '$-1', '$0.00001', '$1e3', '$NaN', '', '-'].map((s) =>
      source.replace('$16', () => s),
    ),
  ]) {
    assert.throws(() => parsePricing(invalid), /Invalid text-token pricing/);
  }
});
