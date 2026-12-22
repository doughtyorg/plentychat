export function initInstructions(panel, onChange) {
  const compare = panel.querySelector('#ai-compare-instructions');
  const dialog = panel.querySelector('#ai-expand-instructions');
  const fields = [...panel.querySelectorAll('.ai-instruction-field')].map(section => {
    const input = section.querySelector('textarea[name]');
    const saved = section.querySelector('textarea:not([name])');
    const count = section.querySelector('.ai-range-value');
    const expand = section.querySelector('[data-expand]');
    const label = section.querySelector('h4').textContent;
    let limit;

    // Keep the entire paste editable, even when it exceeds the limit.
    function validate() {
      if (!limit) {
        count.textContent = '';
        input.setCustomValidity('');
        return;
      }
      const length = input.value.length;
      const excess = length - limit;
      const message = excess > 0 ? `Remove ${excess.toLocaleString()} ${excess === 1 ? 'character' : 'characters'}` : '';
      input.setCustomValidity(message);
      input.setAttribute('aria-invalid', String(Boolean(message)));
      count.textContent = message || `${length.toLocaleString()} / ${limit.toLocaleString()} characters`;
      count.classList.toggle('form-error', Boolean(message));
    }

    input.addEventListener('input', () => {
      validate();
      onChange();
    });

    expand.addEventListener('click', () => {
      // Move the actual editor so expanded edits use the same value and undo stack.
      const position = document.createComment(label);
      const scrollTop = input.scrollTop;
      section.replaceWith(position);
      dialog.prepend(section);
      dialog.setAttribute('aria-label', label);
      dialog.showModal();
      input.focus();
      input.scrollTop = scrollTop;
      dialog.addEventListener('close', () => {
        const scrollTop = input.scrollTop;
        position.replaceWith(section);
        input.scrollTop = scrollTop;
        expand.focus({ preventScroll: true });
      }, { once: true });
    });

    return {
      input, saved,
      load(agent, limits, editable, submitted) {
        limit = limits?.[input.name];
        saved.value = agent?.[input.name] ?? '';
        // Preserve edits typed while a save was in flight.
        if (!submitted || submitted[input.name] === input.value) input.value = saved.value;
        input.readOnly = !editable;
        validate();
      },
    };
  });

  dialog.querySelector('button').addEventListener('click', () => dialog.close());
  function setComparing(enabled) {
    panel.classList.toggle('is-comparing', enabled);
    compare.setAttribute('aria-pressed', String(enabled));
    compare.textContent = enabled ? 'Done comparing' : 'Compare';
    for (const { input, saved } of fields) {
      saved.parentElement.hidden = !enabled;
      input.previousElementSibling.hidden = !enabled;
    }
  }
  compare.addEventListener('click', () => setComparing(!panel.classList.contains('is-comparing')));

  function changes() {
    const overrides = {};
    for (const { input, saved } of fields) {
      if (input.value.trim() !== saved.value || !input.validity.valid) overrides[input.name] = input.value;
    }
    return overrides;
  }

  window.addEventListener('beforeunload', event => {
    if (Object.keys(changes()).length) {
      event.preventDefault();
      event.returnValue = true;
    }
  });

  return {
    changes,
    get dirty() { return Object.keys(changes()).length > 0; },
    get valid() { return fields.every(({ input }) => input.validity.valid); },
    load(data, editable = false, submitted = null) {
      if (!data) dialog.close();
      if (!data || !editable) setComparing(false);
      compare.hidden = !editable;
      for (const field of fields) field.load(data?.agent, data?.instructionLimits, editable, submitted);
    },
  };
}
