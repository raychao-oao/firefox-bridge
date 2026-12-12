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

const AUTO = '<form toolname="s" tooldescription="d" toolautosubmit><input name="q"></form>';

async function formPage(html = AUTO, onSubmit) {
  const page = loadPage(html);
  const submits = [];
  const form = page.window.document.querySelector('form');
  form.addEventListener('submit', (e) => {
    submits.push(e);
    if (onSubmit) onSubmit(e, page.window);
    else e.preventDefault();
  });
  await page.settle();
  return { ...page, form, submits };
}

test('respondWith result is returned', async () => {
  const page = await formPage(AUTO, (e, window) => {
    e.preventDefault();
    const input = window.document.querySelector('input');
    e.respondWith(Promise.resolve({ hit: `${e.agentInvoked}:${input.value}` }));
  });
  const reply = await page.call('s', { q: 'x' });
  assert.deepEqual(plain(reply.result), { hit: 'true:x' });
});

test('without toolautosubmit nothing is submitted', async () => {
  const page = await formPage(AUTO.replace(' toolautosubmit', ''));
  const reply = await page.call('s', { q: 'x' });
  assert.equal(reply.result.status, 'filled_awaiting_user');
  assert.equal(page.submits.length, 0);
  assert.equal(page.window.document.querySelector('input').value, 'x');
});

test('plain submit returns submitted', async () => {
  const page = await formPage();
  const reply = await page.call('s', { q: 'x' });
  assert.equal(reply.result.status, 'submitted');
  assert.equal(page.submits.length, 1);
});

test('invalid form reports the field', async () => {
  const page = await formPage(AUTO.replace('name="q"', 'name="q" required'));
  const reply = await page.call('s', {});
  assert.equal(reply.error, 'validation_failed: q');
});

test('bad arguments change nothing', async () => {
  const page = await formPage(`<form toolname="s" tooldescription="d" toolautosubmit>
    <input name="q"><input type="checkbox" name="c">
    <select name="t"><option value="a">A</option></select></form>`);
  for (const args of [{ q: 'x', nope: 1 }, { q: 'x', t: 'z' }, { q: 'x', c: 'false' }]) {
    const reply = await page.call('s', args);
    assert.match(reply.error, /^invalid_arguments:/);
  }
  assert.equal(page.submits.length, 0);
  assert.equal(page.window.document.querySelector('input').value, '');
});

test('checkboxes, radios and multi-selects are filled', async () => {
  const page = await formPage(`<form toolname="s" tooldescription="d" toolautosubmit>
    <input type="checkbox" name="c"><input type="radio" name="r" value="a"><input type="radio" name="r" value="b">
    <input type="checkbox" name="g" value="1"><input type="checkbox" name="g" value="2">
    <select name="m" multiple><option value="x">X</option><option value="y">Y</option></select></form>`);
  const reply = await page.call('s', { c: true, r: 'b', g: ['2'], m: ['y'] });
  assert.equal(reply.result.status, 'submitted');
  const data = new page.window.FormData(page.form);
  assert.deepEqual([...data.entries()].map((e) => e.join('=')), ['c=on', 'r=b', 'g=2', 'm=y']);
});

test('rejected respondWith surfaces as error', async () => {
  const page = await formPage(AUTO, (e) => {
    e.preventDefault();
    e.respondWith(Promise.reject(new Error('boom')));
  });
  const reply = await page.call('s', { q: 'x' });
  assert.equal(reply.error, 'boom');
});

test('respondWith without preventDefault', async () => {
  let thrown;
  const page = await formPage(AUTO, (e) => {
    try { e.respondWith(Promise.resolve(1)); } catch (err) { thrown = err.name; }
    e.preventDefault();
  });
  const reply = await page.call('s', { q: 'x' });
  assert.equal(thrown, 'InvalidStateError');
  assert.equal(reply.result.status, 'submitted');
});

test('clobbering field names still work', async () => {
  const page = await formPage(`<form toolname="s" tooldescription="d" toolautosubmit>
    <input name="requestSubmit"><input name="elements"><input name="checkValidity"></form>`);
  const reply = await page.call('s', { requestSubmit: '1', elements: '2' });
  assert.equal(reply.result.status, 'submitted');
});

test('human submit is untouched', async () => {
  const page = await formPage();
  page.form.requestSubmit();
  assert.equal(page.submits[0].agentInvoked, undefined);
});

test('prototype is not patched', async () => {
  const page = await formPage();
  await page.call('s', { q: 'x' });
  assert.equal(page.submits[0].agentInvoked, true);
  assert.equal('agentInvoked' in page.window.SubmitEvent.prototype, false);
});

test('toolactivated names the tool', async () => {
  const page = await formPage();
  const seen = [];
  page.window.document.modelContext.addEventListener('toolactivated', (e) => seen.push(e.toolName));
  await page.call('s', { q: 'x' });
  assert.deepEqual(seen, ['s']);
});
