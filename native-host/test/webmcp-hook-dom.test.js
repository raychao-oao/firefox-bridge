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

const FORM = `<form toolname="book" tooldescription="Book a table">
  <label for="n">Your name</label><input id="n" name="who" required>
  <input type="number" name="seats" min="1" max="8">
  <input type="checkbox" name="patio">
  <select name="time" toolparamdescription="Slot"><option value="12">noon</option><option value="18">six</option></select>
  <input type="radio" name="area" value="a"><input type="radio" name="area" value="b">
  <input type="checkbox" name="diet" value="veg"><input type="checkbox" name="diet" value="gf">
  <input type="hidden" name="csrf"><input name="off" disabled><button>Go</button>
</form>`;

const ofType = (page, type) => page.messages.filter((m) => m.type === type);

test('a declarative form registers with a synthesized schema', async () => {
  const page = loadPage(FORM);
  await page.settle();
  const [msg] = ofType(page, 'tool.register');
  assert.equal(msg.tool.name, 'book');
  assert.equal(msg.tool.description, 'Book a table');
  assert.deepEqual(plain(msg.tool.inputSchema), {
    type: 'object',
    properties: {
      who: { type: 'string', description: 'Your name' },
      seats: { type: 'number', minimum: 1, maximum: 8 },
      patio: { type: 'boolean' },
      time: { type: 'string', enum: ['12', '18'], description: 'Slot' },
      area: { type: 'string', enum: ['a', 'b'] },
      diet: { type: 'array', items: { type: 'string', enum: ['veg', 'gf'] } },
    },
    required: ['who'],
  });
});

test('forms with a required password or file field are not listed', async () => {
  const page = loadPage(`
    <form toolname="login" tooldescription="d"><input type="password" name="p" required></form>
    <form toolname="send" tooldescription="d"><input type="file" name="f" required></form>`);
  await page.settle();
  assert.equal(ofType(page, 'tool.register').length, 0);
});

test('removing a form posts tool.unregister', async () => {
  const page = loadPage(FORM);
  await page.settle();
  page.window.document.querySelector('form').remove();
  await page.settle();
  assert.deepEqual(ofType(page, 'tool.unregister').map((m) => m.toolName), ['book']);
});

test('a form added after load is registered', async () => {
  const page = loadPage('<body></body>');
  await page.settle();
  page.window.document.body.innerHTML = FORM;
  await page.settle();
  assert.equal(ofType(page, 'tool.register').length, 1);
});

test('registerTool wins over a same-named form', async () => {
  const page = loadPage(FORM);
  page.window.document.modelContext.registerTool({ name: 'book', description: 'js', execute() {} });
  await page.settle();
  page.window.document.querySelector('form').remove();
  await page.settle();
  assert.deepEqual(ofType(page, 'tool.register').map((m) => m.tool.description), ['js']);
  assert.equal(ofType(page, 'tool.unregister').length, 0);
});
