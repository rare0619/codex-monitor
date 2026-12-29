'use strict';
// Synthetic models and amounts. The tests never need an internet connection.
const row = (cells) => '| ' + cells.join(' | ') + ' |';
function table(columns, data) {
  return [row(columns), row(columns.map(() => '---')), row(data)].join('\n');
}
function tier(name, input, flat = true) {
  const columns = ['input', 'output', 'cached input', '30m write', '12h write'];
  const long = input === 4 ? ['-', '-', '-', '-', '-'] : ['$9', '$18', '-', '$11', '$21'];
  const context = table(
    ['Model', ...columns.map((s) => 'Short context ' + s), ...columns.map((s) => 'Long context ' + s)],
    ['demo-2.1 (<192K context length)', '$' + input, '$16', '$0.025', '$3.50', '$7', ...long],
  );
  const ordinary = table(
    ['Model', 'Input', 'Output', 'Cached input'],
    ['demo-mini', '$0.20', '$0.75', '-'],
  );
  return [name, context, flat ? ordinary : ''].join('\n\n');
}
function page(ultraFlat = false) {
  return [
    '# Pricing',
    '<a id="text-tokens"></a>',
    'Short applies up to 192,000 input tokens. Above 192,000 input tokens use long rates.',
    '   Prices per 1M tokens.',
    tier('### Standard pricing data', 2),
    tier('### Fast pricing data', 4),
    tier('### Ultrafast pricing data', 6, ultraFlat),
    '### Batch pricing data',
    tier('#### Batch', 1),
    tier('#### Flex', 3),
    '<a id="image-tokens"></a>',
    '### Unrelated pricing data',
    '| Model | Input | Output | Cached input |',
    '| --- | --- | --- | --- |',
    '| demo-mini | $999 | $999 | - |',
  ].join('\n\n');
}
module.exports = { page, tier };
