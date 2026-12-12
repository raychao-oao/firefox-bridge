// repo/extension/webmcp-declarative.js
//
// Declarative WebMCP (<form toolname tooldescription>) support for the shim.
// webmcp-hook.js embeds createWebmcpDeclarative.toString() into the page-world
// source, so the factory MUST stay self-contained: no references to anything
// declared outside of it.
//
// Loaded as a background-page global (manifest.json's background.scripts,
// before webmcp-hook.js) and require()'d by webmcp-hook.js under Node tests.
function createWebmcpDeclarative() {
  var SKIPPED_TYPES = ['hidden', 'submit', 'button', 'reset', 'image'];
  var UNFILLABLE_TYPES = ['password', 'file'];
  var WATCHED_ATTRIBUTES = [
    'toolname', 'tooldescription', 'toolautosubmit', 'toolparamdescription', 'name', 'type',
    'required', 'disabled', 'value', 'min', 'max', 'multiple', 'aria-description', 'id', 'form',
  ];

  // A field named "elements" or "requestSubmit" shadows the form's own
  // member, so those are always taken from the prototype.
  function formProto(form) {
    return form.ownerDocument.defaultView.HTMLFormElement.prototype;
  }

  // name -> controls sharing it, in document order.
  function fieldGroups(form) {
    var elements = Object.getOwnPropertyDescriptor(formProto(form), 'elements').get.call(form);
    var groups = new Map();
    Array.prototype.forEach.call(elements, function (el) {
      if (['input', 'select', 'textarea'].indexOf(el.localName) === -1) return;
      var name = el.getAttribute('name');
      if (!name || el.matches(':disabled') || SKIPPED_TYPES.indexOf(el.type) !== -1) return;
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(el);
    });
    return groups;
  }

  function labelText(el) {
    var label = el.labels && el.labels[0];
    if (!label) return '';
    var copy = label.cloneNode(true);
    copy.querySelectorAll('input, select, textarea, button').forEach(function (child) { child.remove(); });
    return copy.textContent.replace(/\s+/g, ' ').trim();
  }

  function describe(controls) {
    var first = controls[0];
    var explicit = first.getAttribute('toolparamdescription');
    // In a radio/checkbox group each <label> names one option, not the field.
    var isGroup = first.type === 'radio' || (first.type === 'checkbox' && controls.length > 1);
    return explicit || (isGroup ? '' : labelText(first)) || first.getAttribute('aria-description') || '';
  }

  function values(elements) {
    return Array.prototype.filter.call(elements, function (el) { return !el.disabled; })
      .map(function (el) { return el.value; });
  }

  function fieldSchema(controls) {
    var first = controls[0];
    if (first.type === 'radio') return { type: 'string', enum: values(controls) };
    if (first.type === 'checkbox') {
      return controls.length > 1
        ? { type: 'array', items: { type: 'string', enum: values(controls) } }
        : { type: 'boolean' };
    }
    if (first.type === 'select-one') return { type: 'string', enum: values(first.options) };
    if (first.type === 'select-multiple') {
      return { type: 'array', items: { type: 'string', enum: values(first.options) } };
    }
    if (first.type === 'number' || first.type === 'range') {
      var schema = { type: 'number' };
      if (first.getAttribute('min')) schema.minimum = Number(first.getAttribute('min'));
      if (first.getAttribute('max')) schema.maximum = Number(first.getAttribute('max'));
      return schema;
    }
    return { type: 'string' };
  }

  // null means the form cannot be completed by an agent and is not listed.
  function buildFormSchema(form) {
    var properties = {};
    var required = [];
    var blocked = false;
    fieldGroups(form).forEach(function (controls, name) {
      var isRequired = controls.some(function (el) { return el.required; });
      if (UNFILLABLE_TYPES.indexOf(controls[0].type) !== -1) {
        if (isRequired) blocked = true;
        return;
      }
      var schema = fieldSchema(controls);
      var description = describe(controls);
      if (description) schema.description = description;
      properties[name] = schema;
      if (isRequired) required.push(name);
    });
    return blocked ? null : { type: 'object', properties: properties, required: required };
  }

  function watchForms(document, onUpsert, onRemove) {
    var known = new Map(); // tool name -> {signature, form}
    var scheduled = false;

    function scan() {
      scheduled = false;
      var found = new Map();
      document.querySelectorAll('form[toolname][tooldescription]').forEach(function (form) {
        var name = form.getAttribute('toolname');
        var description = form.getAttribute('tooldescription');
        if (!name || !description || found.has(name)) return;
        var inputSchema = buildFormSchema(form);
        if (inputSchema) found.set(name, { form: form, tool: { name: name, description: description, inputSchema: inputSchema } });
      });
      found.forEach(function (entry, name) {
        var signature = JSON.stringify(entry.tool);
        var previous = known.get(name);
        if (previous && previous.signature === signature && previous.form === entry.form) return;
        known.set(name, { signature: signature, form: entry.form });
        onUpsert(entry.tool, entry.form);
      });
      Array.from(known.keys()).forEach(function (name) {
        if (found.has(name)) return;
        known.delete(name);
        onRemove(name);
      });
    }

    // Debounced full rescan: simpler than tracking individual mutations.
    function schedule() {
      if (scheduled) return;
      scheduled = true;
      setTimeout(scan, 50);
    }

    // Observes the document itself -- at document_start there is no body yet.
    new (document.defaultView.MutationObserver)(schedule).observe(document, {
      subtree: true, childList: true, attributes: true, attributeFilter: WATCHED_ATTRIBUTES,
    });
    document.addEventListener('DOMContentLoaded', schedule);
    schedule();
  }

  return { buildFormSchema: buildFormSchema, watchForms: watchForms };
}

if (typeof module !== 'undefined') {
  module.exports = { createWebmcpDeclarative };
}
