import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');

test('settings test email controls live outside the settings form', () => {
  const formStart = html.indexOf('<form id="settings-form"');
  assert.ok(formStart >= 0, 'settings form exists');
  const formEnd = html.indexOf('</form>', formStart);
  assert.ok(formEnd > formStart, 'settings form closes');

  const assertOutside = (needle) => {
    const index = html.indexOf(needle);
    assert.ok(index >= 0, `${needle} exists`);
    assert.ok(index > formEnd, `${needle} is outside the settings form`);
  };

  assertOutside('name="testEmail"');
  assertOutside('id="settings-test-email"');
  assertOutside('Testing uses saved settings. Save changes first.');
  assert.ok(html.includes('id="settings-test-email-input"'));
});
