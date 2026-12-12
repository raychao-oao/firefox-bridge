import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPage, plain } from './helpers/webmcp-page.js';

test('modelContext is an EventTarget and keeps registerTool', () => {
  const { window } = loadPage('<body></body>');
  let seen = 0;
  window.document.modelContext.addEventListener('toolactivated', () => seen++);
  window.document.modelContext.dispatchEvent(new window.Event('toolactivated'));
  assert.equal(seen, 1);
  assert.equal(typeof window.document.modelContext.registerTool, 'function');
});
