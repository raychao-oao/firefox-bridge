// Runs the real injected shim source inside a jsdom page.
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';

const require = createRequire(import.meta.url);
const { buildWebmcpHookSource } = require('../../../extension/webmcp-hook.js');

export function loadPage(html) {
  const { window } = new JSDOM(html, { runScripts: 'outside-only' });
  const messages = [];
  window.addEventListener('message', (event) => {
    if (event.data?.source === 'firefox-bridge-webmcp') messages.push(event.data);
  });
  window.eval(buildWebmcpHookSource());

  const settle = () => new Promise((resolve) => setTimeout(resolve, 100));
  let nextId = 0;
  async function call(toolName, args) {
    const requestId = `req-${++nextId}`;
    window.dispatchEvent(new window.MessageEvent('message', {
      source: window,
      data: { source: 'firefox-bridge-webmcp', version: 1, type: 'tool.call', requestId, toolName, arguments: args },
    }));
    for (let i = 0; i < 50; i++) {
      const reply = messages.find((m) => m.requestId === requestId && (m.type === 'tool.result' || m.type === 'tool.error'));
      if (reply) return reply;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`no reply for ${toolName}`);
  }

  return { window, messages, settle, call };
}

// jsdom objects belong to another realm, which deepStrictEqual rejects.
export const plain = (value) => JSON.parse(JSON.stringify(value));
