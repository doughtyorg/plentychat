// Any button with data-copy-target="<element id>" copies that element's text (or a field's value),
// then reads "Copied" for a moment so people know it worked.
let announcer;

function announce(message) {
  if (!announcer) {
    announcer = document.createElement('p');
    announcer.className = 'visually-hidden';
    announcer.setAttribute('role', 'status');
    document.body.append(announcer);
  }
  announcer.textContent = '';
  requestAnimationFrame(() => { announcer.textContent = message; });
}

function labelNode(button) {
  return [...button.childNodes].reverse().find(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
}

export function initCopyButtons(root = document) {
  root.addEventListener('click', async event => {
    const button = event.target.closest('[data-copy-target]');
    if (!button || button.disabled) return;
    const source = document.getElementById(button.dataset.copyTarget);
    if (!source) return;
    event.preventDefault();
    const text = (['INPUT', 'TEXTAREA'].includes(source.tagName) ? source.value : source.textContent).trim();
    const label = labelNode(button);
    const original = button.dataset.copyLabel ??= label?.textContent ?? '';
    let copied = true;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      copied = false;
      if (['INPUT', 'TEXTAREA'].includes(source.tagName)) source.select();
      else {
        const range = document.createRange();
        range.selectNodeContents(source);
        getSelection().removeAllRanges();
        getSelection().addRange(range);
      }
    }
    const shortcut = /Mac|iPhone|iPad/.test(navigator.platform) ? 'Press ⌘C to copy' : 'Press Ctrl+C to copy';
    if (label) label.textContent = copied ? 'Copied' : shortcut;
    if (copied) button.dataset.copied = '';
    announce(copied ? button.dataset.copyNotice || 'Copied to clipboard.' : `The text is selected. ${shortcut}.`);
    clearTimeout(button.copyTimer);
    button.copyTimer = setTimeout(() => {
      if (label) label.textContent = original;
      delete button.dataset.copied;
    }, copied ? 1600 : 4000);
  });
}
