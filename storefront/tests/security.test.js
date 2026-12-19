import assert from 'node:assert/strict';
import test from 'node:test';

globalThis.window = { matchMedia: () => ({ matches: false }) };
const { esc } = await import('../src/scripts/core/utils.js');

test('escapes HTML delimiters and both quote types in catalog text', () => {
  const payload = `</p><img src=x onerror='alert(1)'>&`;

  assert.equal(
    esc(payload),
    '&lt;/p&gt;&lt;img src=x onerror=&#39;alert(1)&#39;&gt;&amp;',
  );
});
