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

  // Where a readonly attribute actually stops a person from editing.
  var READONLY_IGNORED_TYPES = ['checkbox', 'radio', 'range', 'color', 'select-one', 'select-multiple'];
  // Types whose value the browser rewrites into a canonical spelling.
  var RESPELLED_TYPES = ['date', 'time', 'month', 'week', 'datetime-local'];

  // A field named "elements", "getAttribute", "ownerDocument", ... shadows the
  // form's own member, so form members are only reached through prototypes.
  function attr(form, name) {
    return Element.prototype.getAttribute.call(form, name);
  }

  function hasAttr(form, name) {
    return Element.prototype.hasAttribute.call(form, name);
  }

  // name -> controls sharing it, in document order.
  function fieldGroups(form) {
    var elements = Object.getOwnPropertyDescriptor(HTMLFormElement.prototype, 'elements').get.call(form);
    var groups = new Map();
    Array.prototype.forEach.call(elements, function (el) {
      if (['input', 'select', 'textarea'].indexOf(el.localName) === -1) return;
      var name = el.getAttribute('name');
      if (!name || el.matches(':disabled') || SKIPPED_TYPES.indexOf(el.type) !== -1) return;
      if (el.readOnly && READONLY_IGNORED_TYPES.indexOf(el.type) === -1) return;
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

  var pendingSubmits = new Map(); // form -> state of the agent call in flight

  // Registered at document_start in the capture phase, so it runs before the
  // page's own handlers. Both members go on this one event object only;
  // SubmitEvent.prototype stays untouched so pages' feature detection of
  // native support keeps answering "no".
  function onSubmit(event) {
    var call = pendingSubmits.get(event.target);
    if (!call) return; // a person's submit
    pendingSubmits.delete(event.target);
    Object.defineProperty(event, 'agentInvoked', { value: true });
    Object.defineProperty(event, 'respondWith', {
      value: function (response) {
        if (!call.open || !event.defaultPrevented) {
          throw new DOMException(
            'respondWith() needs preventDefault() first, during the submit event', 'InvalidStateError');
        }
        call.response = { promise: response };
      },
    });
  }

  function isStringIn(value, allowed) {
    return typeof value === 'string' && allowed.indexOf(value) !== -1;
  }

  // The browser silently rewrites values a control cannot hold ("tomorrow" in a
  // date field becomes empty), so each one is tried on a detached copy first.
  function holds(control, value) {
    var probe = control.cloneNode(false);
    setProperty(probe, 'value', value);
    if (RESPELLED_TYPES.indexOf(probe.type) !== -1) return value === '' || probe.value !== '';
    if (probe.type === 'color') return probe.value === value.toLowerCase();
    if (probe.type === 'textarea') return probe.value === value.replace(/\r\n?/g, '\n');
    return probe.value === value;
  }

  function accepts(controls, value) {
    var schema = fieldSchema(controls);
    if (schema.type === 'boolean') return typeof value === 'boolean';
    if (schema.type === 'number') {
      // min/max are checked here too: novalidate forms skip checkValidity.
      return typeof value === 'number' && isFinite(value)
        && !(value < schema.minimum) && !(value > schema.maximum) && holds(controls[0], String(value));
    }
    if (schema.type === 'array') {
      return Array.isArray(value) && value.every(function (item) { return isStringIn(item, schema.items.enum); });
    }
    if (schema.enum) return isStringIn(value, schema.enum);
    return typeof value === 'string' && holds(controls[0], value);
  }

  // Prototype setters, so frameworks that wrap the instance property still
  // notice the change when the events below fire.
  function setProperty(el, property, value) {
    var view = el.ownerDocument.defaultView;
    var proto = { input: view.HTMLInputElement, select: view.HTMLSelectElement, textarea: view.HTMLTextAreaElement }[el.localName].prototype;
    Object.getOwnPropertyDescriptor(proto, property).set.call(el, value);
  }

  function fill(controls, value) {
    var first = controls[0];
    var view = first.ownerDocument.defaultView;
    var changed = controls;
    if (first.type === 'radio') {
      controls.forEach(function (el) { if (el.value === value) setProperty(el, 'checked', true); });
      changed = controls.filter(function (el) { return el.value === value; });
    } else if (first.type === 'checkbox') {
      controls.forEach(function (el) {
        setProperty(el, 'checked', Array.isArray(value) ? value.indexOf(el.value) !== -1 : value);
      });
    } else if (first.type === 'select-multiple') {
      Array.prototype.forEach.call(first.options, function (option) { option.selected = value.indexOf(option.value) !== -1; });
    } else {
      setProperty(first, 'value', String(value));
    }
    changed.forEach(function (el) {
      el.dispatchEvent(new view.Event('input', { bubbles: true }));
      el.dispatchEvent(new view.Event('change', { bubbles: true }));
    });
  }

  async function runFormTool(form, args) {
    var input = args === undefined ? {} : args;
    var groups = fieldGroups(form);

    // Everything is checked before anything is filled.
    var bad = Object.keys(input).filter(function (name) {
      var controls = groups.get(name);
      return !controls || UNFILLABLE_TYPES.indexOf(controls[0].type) !== -1 || !accepts(controls, input[name]);
    });
    if (bad.length) throw new Error('invalid_arguments: ' + bad.join(', '));

    Object.keys(input).forEach(function (name) { fill(groups.get(name), input[name]); });

    var activated = new Event('toolactivated');
    Object.defineProperty(activated, 'toolName', { value: attr(form, 'toolname') });
    document.modelContext.dispatchEvent(activated);

    if (!hasAttr(form, 'toolautosubmit')) {
      var button = Element.prototype.querySelector.call(
        form, 'button:not([type]), button[type="submit"], input[type="submit"], input[type="image"]');
      if (button) button.focus();
      return { status: 'filled_awaiting_user' };
    }

    if (!hasAttr(form, 'novalidate') && !HTMLFormElement.prototype.checkValidity.call(form)) {
      var invalid = [];
      fieldGroups(form).forEach(function (controls, name) {
        if (controls.some(function (el) { return !el.validity.valid; })) invalid.push(name);
      });
      throw new Error('validation_failed: ' + invalid.join(', '));
    }

    var call = { open: true, response: null };
    pendingSubmits.set(form, call);
    try {
      HTMLFormElement.prototype.requestSubmit.call(form); // dispatches submit synchronously
    } finally {
      call.open = false;
      pendingSubmits.delete(form);
    }
    return call.response ? call.response.promise : { status: 'submitted' };
  }

  function watchForms(document, onUpsert, onRemove) {
    document.defaultView.addEventListener('submit', onSubmit, true);

    var known = new Map(); // tool name -> {signature, form}
    var scheduled = false;

    function scan() {
      scheduled = false;
      var found = new Map();
      document.querySelectorAll('form[toolname][tooldescription]').forEach(function (form) {
        try {
          var name = attr(form, 'toolname');
          var description = attr(form, 'tooldescription');
          if (!name || !description || found.has(name)) return;
          var inputSchema = buildFormSchema(form);
          if (inputSchema) found.set(name, { form: form, tool: { name: name, description: description, inputSchema: inputSchema } });
        } catch (err) {
          console.warn('firefox-bridge: skipped a declarative form', err); // one odd form must not hide the rest
        }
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

  return { buildFormSchema: buildFormSchema, watchForms: watchForms, runFormTool: runFormTool };
}

if (typeof module !== 'undefined') {
  module.exports = { createWebmcpDeclarative };
}
