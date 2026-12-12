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

// jsdom does not implement form named-property shadowing (Firefox does), so
// it is emulated with own properties that hide the prototype members.
function shadow(form, names) {
  for (const name of names) {
    Object.defineProperty(form, name, { value: form.querySelector(`[name="${name}"]`), configurable: true });
  }
}

test('field names that shadow form members still work', async () => {
  const names = ['elements', 'requestSubmit', 'checkValidity', 'getAttribute', 'hasAttribute', 'ownerDocument'];
  const page = loadPage(`<form toolname="s" tooldescription="d" toolautosubmit>
    ${names.map((n) => `<input name="${n}">`).join('')}</form>`);
  const form = page.window.document.querySelector('form');
  form.addEventListener('submit', (e) => e.preventDefault());
  shadow(form, names);
  await page.settle();
  assert.equal(ofType(page, 'tool.register').length, 1);
  const reply = await page.call('s', { elements: '1' });
  assert.equal(reply.result?.status, 'submitted', reply.error);
});

test('one unreadable form does not hide the others', async () => {
  const page = loadPage(`<form toolname="bad" tooldescription="d"><input name="a"></form>
    <form toolname="good" tooldescription="d"><input name="b"></form>`);
  Object.defineProperty(page.window.document.querySelector('input'), 'labels', {
    get() { throw new Error('unreadable'); },
  });
  await page.settle();
  assert.deepEqual(ofType(page, 'tool.register').map((m) => m.tool.name), ['good']);
});

test('values a control would alter are rejected before anything is filled', async () => {
  const page = await formPage(`<form toolname="s" tooldescription="d" toolautosubmit novalidate>
    <input name="q"><input type="date" name="d"><input type="time" name="t"><input type="color" name="c">
    <input type="range" name="r" min="0" max="10"><input type="number" name="n" max="8"></form>`);
  const bad = [{ d: 'tomorrow' }, { t: '5pm' }, { c: 'red' }, { r: 100 }, { n: 100 }, { q: 'a\nb' }];
  for (const args of bad) {
    const reply = await page.call('s', { q: 'x', ...args });
    assert.equal(reply.error, `invalid_arguments: ${Object.keys(args)[0]}`, JSON.stringify(args));
  }
  assert.equal(page.submits.length, 0);
  assert.equal(page.window.document.querySelector('input').value, '');
});

test('equivalent spellings of a value are accepted', async () => {
  const page = await formPage(`<form toolname="s" tooldescription="d" toolautosubmit>
    <input type="date" name="d"><input type="color" name="c"><input type="range" name="r" min="0" max="10">
    <textarea name="m"></textarea></form>`);
  const reply = await page.call('s', { d: '2026-12-12', c: '#FF0000', r: 7, m: 'a\r\nb' });
  assert.equal(reply.result?.status, 'submitted', reply.error);
});

test('readonly fields are not offered or overwritten', async () => {
  const page = await formPage(`<form toolname="s" tooldescription="d" toolautosubmit>
    <input name="price" value="9.99" readonly><input name="q"></form>`);
  const [msg] = ofType(page, 'tool.register');
  assert.deepEqual(Object.keys(msg.tool.inputSchema.properties), ['q']);
  const reply = await page.call('s', { price: '0.01' });
  assert.equal(reply.error, 'invalid_arguments: price');
  assert.equal(page.window.document.querySelector('input').value, '9.99');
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
