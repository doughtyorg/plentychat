import { chatText } from './chat-i18n.js';

// Visitors can send images, which show in the conversation, and PDFs, which download (chat-attachments.mjs).
const imageExtensions = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
const pdfType = 'application/pdf';
const fileLimit = 2;
const imageBytes = 3 * 1024 * 1024;
const totalBytes = 10 * 1024 * 1024;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

// Some systems give a PDF no type, or a generic one; its name says what it is, and the server checks its bytes.
function fileType(file) {
  if (imageExtensions[file.type]) return file.type;
  return file.type === pdfType || ((!file.type || file.type === 'application/octet-stream') && /\.pdf$/i.test(file.name)) ? pdfType : null;
}

export const dragsFiles = event => [...(event.dataTransfer?.types || [])].includes('Files');

function fileSize(bytes) {
  if (bytes < 1024 * 1024) return Math.max(1, Math.round(bytes / 1024)) + ' KB';
  return (bytes / 1024 / 1024).toFixed(1).replace(/\.0$/, '') + ' MB';
}

function documentBadge() {
  const badge = element('span', 'chat-file-type', 'PDF');
  badge.setAttribute('aria-hidden', 'true');
  return badge;
}

function encodeFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = () => reject(new Error(chatText('This file could not be read. Choose it again.')));
    reader.readAsDataURL(file);
  });
}

export function attachmentDraft(form) {
  const input = form.querySelector('input[type="file"]');
  const previews = form.querySelector('[data-image-previews]');
  const status = form.querySelector('[data-image-status]');
  const message = form.elements.message;
  let files = [];

  function render() {
    message.required = !files.length;
    previews.hidden = !files.length;
    previews.replaceChildren(...files.map(item => {
      const row = element('li', 'chat-file-preview');
      let preview = documentBadge();
      if (item.url) {
        preview = element('img');
        preview.alt = '';
        preview.src = item.url;
      }
      const name = element('span', '', item.name);
      const caption = element('input');
      caption.value = item.caption;
      caption.maxLength = 500;
      caption.placeholder = chatText('Add a caption');
      caption.setAttribute('aria-label', chatText('Caption for') + ' ' + item.name);
      caption.addEventListener('input', () => { item.caption = caption.value; });
      const remove = element('button', '', chatText('Remove'));
      remove.type = 'button';
      remove.setAttribute('aria-label', chatText('Remove') + ' ' + item.name);
      remove.addEventListener('click', () => {
        if (item.url) URL.revokeObjectURL(item.url);
        files = files.filter(file => file !== item);
        showStatus('');
        render();
        message.focus();
      });
      row.append(preview, name, caption, remove);
      return row;
    }));
  }

  function showStatus(text) {
    status.textContent = text;
    status.hidden = !text;
  }

  function set(items) {
    for (const item of files) if (item.url) URL.revokeObjectURL(item.url);
    files = items.map(({ file, name, type, caption }) =>
      ({ file, name, type, caption, url: type === pdfType ? null : URL.createObjectURL(file) }));
    input.value = '';
    showStatus('');
    render();
  }

  // Files chosen, dropped or pasted. Returns whether they were added; if not, the status says why.
  function add(list) {
    if (input.disabled || !list.length) return false;
    if (files.length + list.length > fileLimit) {
      showStatus(chatText('Attach up to two files.'));
      return false;
    }
    const added = [];
    for (const file of list) {
      const type = fileType(file);
      // Pasted screenshots can arrive with no name.
      const name = file.name || (type === pdfType ? 'document.pdf' : type ? 'image.' + imageExtensions[type] : '');
      const problem = !type ? 'You can attach PDFs and PNG, JPEG, GIF or WebP images.' : !file.size ? 'This file is empty.'
        : type !== pdfType && file.size > imageBytes ? 'Choose images up to 3 MB.'
        : name.length > 160 ? 'Use file names of up to 160 characters.' : '';
      if (problem) {
        showStatus(chatText(problem));
        return false;
      }
      added.push({ file, name, type, caption: '' });
    }
    const next = [...files, ...added];
    if (next.reduce((total, item) => total + item.file.size, 0) > totalBytes) {
      showStatus(chatText('Attach files up to 10 MB in all.'));
      return false;
    }
    set(next);
    return true;
  }

  input.addEventListener('change', () => {
    add([...input.files]);
    input.value = '';
  });

  message.addEventListener('paste', event => {
    const data = event.clipboardData;
    const pasted = [...(data?.files || [])];
    if (!pasted.length) return;
    // Cells copied from a spreadsheet arrive as text and a picture of the cells: paste the text. A copied file arrives
    // as the file and, in some browsers, its name or path as text: attach the file.
    const text = data.getData('text/plain').trim();
    if (text && pasted.every(file => imageExtensions[file.type] && !(file.name && text.includes(file.name)))) return;
    event.preventDefault();
    add(pasted);
  });

  return {
    get hasFiles() { return files.length > 0; },
    get accepting() { return !input.disabled; },
    add,
    moveTo(other) {
      other.set(files);
      set([]);
    },
    set,
    clear: () => set([]),
    lock(locked) {
      input.disabled = locked;
      for (const control of previews.querySelectorAll('input, button')) control.disabled = locked;
    },
    encode: () => Promise.all(files.map(async ({ file, name, type, caption }) => ({
      filename: name, mime: type, caption, data: await encodeFile(file),
    }))),
    summary(list) {
      list.hidden = !files.length;
      list.replaceChildren(...files.map(({ name, caption, url }) => {
        const row = element('li', 'chat-file-preview');
        let preview = documentBadge();
        if (url) {
          preview = element('img');
          preview.alt = '';
          preview.src = url;
        }
        row.append(preview, element('strong', '', name));
        if (caption) row.append(element('span', '', caption));
        return row;
      }));
    },
  };
}

export function initChatImageViewer(dialog, log) {
  const title = dialog.querySelector('#chat-image-title');
  const zoomButton = dialog.querySelector('#chat-image-zoom');
  const downloadButton = dialog.querySelector('#chat-image-download');
  const stage = dialog.querySelector('#chat-image-stage');
  const viewport = dialog.querySelector('#chat-image-viewport');
  const preview = dialog.querySelector('#chat-image-preview');
  const status = dialog.querySelector('#chat-image-status');
  const prevButton = dialog.querySelector('#chat-image-prev');
  const nextButton = dialog.querySelector('#chat-image-next');
  const caption = dialog.querySelector('#chat-image-caption');
  const cache = new Map();
  let generation = 0;
  let serial = 0;
  let entries = [];
  let index = 0;
  let zoomed = false;
  let currentAsset = null;
  let trigger = null;
  let triggerKey = '';
  let statusKey = '';
  let backdropDown = false;

  function load(file, fetchFile, cacheKey = String(file.id)) {
    if (cache.has(cacheKey)) return cache.get(cacheKey);
    const currentGen = generation;
    const pending = (async () => {
      const response = await fetchFile(file.id);
      if (!response.ok) throw new Error();
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      if (currentGen !== generation) {
        URL.revokeObjectURL(url);
        throw new Error();
      }
      return { url, blob };
    })().catch(error => {
      if (cache.get(cacheKey) === pending) cache.delete(cacheKey);
      throw error;
    });
    cache.set(cacheKey, pending);
    return pending;
  }

  function zoomDimensions() {
    const nw = preview.naturalWidth;
    const nh = preview.naturalHeight;
    if (!nw || !nh) return null;
    const rect = preview.getBoundingClientRect();
    const downscaled = rect.width > 0 && rect.height > 0 && (nw > rect.width * 1.05 || nh > rect.height * 1.05);
    if (downscaled) return { width: nw, height: nh };
    const scale = Math.min(2, Math.max(1.25, 4096 / Math.max(nw, nh)));
    return { width: Math.max(1, Math.round(nw * scale)), height: Math.max(1, Math.round(nh * scale)) };
  }

  function updateZoomLabel() {
    zoomButton.textContent = chatText(zoomed ? 'Fit to screen' : 'Zoom in');
    zoomButton.setAttribute('aria-pressed', String(zoomed));
  }

  function setZoom(nextZoomed) {
    if (nextZoomed) {
      if (zoomed) return;
      const dims = zoomDimensions();
      if (!dims) return;
      preview.setAttribute('width', String(dims.width));
      preview.setAttribute('height', String(dims.height));
      zoomed = true;
      viewport.tabIndex = 0;
    } else {
      if (document.activeElement === viewport) dialog.focus({ preventScroll: true });
      viewport.tabIndex = -1;
      preview.removeAttribute('width');
      preview.removeAttribute('height');
      zoomed = false;
    }
    dialog.dataset.zoomed = zoomed ? 'true' : 'false';
    updateZoomLabel();
    viewport.scrollTop = 0;
    viewport.scrollLeft = 0;
  }

  function showStatus(key) {
    statusKey = key;
    status.textContent = key ? chatText(key) : '';
    status.hidden = !key;
  }

  function isBackdropHit(event) {
    const target = event.target;
    if (target === dialog || target === stage) return true;
    if (target !== viewport) return false;
    const rect = viewport.getBoundingClientRect();
    return event.clientX >= rect.left && event.clientX < rect.left + viewport.clientWidth
      && event.clientY >= rect.top && event.clientY < rect.top + viewport.clientHeight;
  }

  async function show(nextIndex) {
    if (!entries.length) return;
    index = ((nextIndex % entries.length) + entries.length) % entries.length;
    const entry = entries[index];
    const token = ++serial;
    const currentGen = generation;
    currentAsset = null;
    setZoom(false);
    title.textContent = entry.file.filename;
    caption.textContent = entry.file.caption || '';
    caption.hidden = !entry.file.caption;
    prevButton.hidden = nextButton.hidden = entries.length <= 1;
    if (document.activeElement === zoomButton || document.activeElement === downloadButton) dialog.focus({ preventScroll: true });
    zoomButton.disabled = true;
    downloadButton.disabled = true;
    preview.hidden = true;
    preview.onload = preview.onerror = null;
    preview.removeAttribute('src');
    showStatus('Loading image…');

    try {
      const asset = await load(entry.file, entry.fetchFile, entry.cacheKey);
      if (token !== serial || currentGen !== generation || !dialog.open) return;
      currentAsset = { ...asset, filename: entry.file.filename };
      preview.alt = entry.file.caption || entry.file.filename;
      preview.onload = () => {
        if (token !== serial || currentGen !== generation || !dialog.open) return;
        showStatus('');
        preview.hidden = false;
        zoomButton.disabled = false;
        downloadButton.disabled = false;
      };
      preview.onerror = () => {
        if (token !== serial || currentGen !== generation || !dialog.open) return;
        preview.hidden = true;
        zoomButton.disabled = true;
        downloadButton.disabled = false;
        showStatus('This image could not be loaded.');
      };
      preview.src = asset.url;
    } catch {
      if (token !== serial || currentGen !== generation || !dialog.open) return;
      preview.hidden = true;
      zoomButton.disabled = true;
      downloadButton.disabled = true;
      showStatus('This image could not be loaded.');
    }
  }

  function open(button) {
    const buttons = [...log.querySelectorAll('.chat-file-thumb')].filter(node => node._attachment);
    entries = buttons.map(node => node._attachment);
    if (!entries.length) return;
    trigger = button;
    triggerKey = button._attachment?.cacheKey || '';
    const startIndex = buttons.indexOf(button);
    if (!dialog.open) dialog.showModal();
    void show(startIndex >= 0 ? startIndex : 0);
  }

  function close() {
    if (dialog.open) dialog.close();
  }

  function reset() {
    generation++;
    serial++;
    currentAsset = null;
    for (const pending of cache.values()) pending.then(asset => URL.revokeObjectURL(asset.url)).catch(() => {});
    cache.clear();
    close();
  }

  zoomButton.addEventListener('click', () => {
    if (zoomButton.disabled) return;
    setZoom(!zoomed);
  });
  preview.addEventListener('click', () => {
    if (zoomButton.disabled) return;
    setZoom(!zoomed);
    (zoomed ? viewport : dialog).focus({ preventScroll: true });
  });
  downloadButton.addEventListener('click', () => {
    if (!currentAsset) return;
    const link = element('a');
    link.href = currentAsset.url;
    link.download = currentAsset.filename;
    link.click();
  });
  prevButton.addEventListener('click', () => { void show(index - 1); });
  nextButton.addEventListener('click', () => { void show(index + 1); });
  dialog.addEventListener('pointerdown', event => {
    backdropDown = event.button === 0 && isBackdropHit(event);
  });
  dialog.addEventListener('click', event => {
    const shouldClose = backdropDown && isBackdropHit(event);
    backdropDown = false;
    if (shouldClose) close();
  });
  document.addEventListener('keydown', event => {
    if (!dialog.open || event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
    const target = event.target instanceof Element ? event.target : null;
    const activeDialog = target?.closest('dialog[open]');
    if (activeDialog && activeDialog !== dialog) return;
    if (target?.closest('input, textarea, select, [contenteditable]')) return;
    const panningX = zoomed && target === viewport && viewport.scrollWidth > viewport.clientWidth;
    if (event.key === 'ArrowLeft' && entries.length > 1 && !panningX) { event.preventDefault(); void show(index - 1); }
    else if (event.key === 'ArrowRight' && entries.length > 1 && !panningX) { event.preventDefault(); void show(index + 1); }
    else if ((event.key === 'z' || event.key === 'Z' || event.key === '+' || event.key === '=') && !zoomButton.disabled) {
      event.preventDefault();
      setZoom(event.key === '+' || event.key === '=' ? true : !zoomed);
      if (zoomed && document.activeElement === dialog) viewport.focus({ preventScroll: true });
    } else if ((event.key === '-' || event.key === '0') && zoomed) {
      event.preventDefault();
      setZoom(false);
    }
  });
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    serial++;
    entries = [];
    currentAsset = null;
    zoomed = false;
    backdropDown = false;
    viewport.tabIndex = -1;
    delete dialog.dataset.zoomed;
    preview.onload = preview.onerror = null;
    preview.removeAttribute('src');
    preview.removeAttribute('width');
    preview.removeAttribute('height');
    preview.hidden = true;
    showStatus('');
    const focusTarget = trigger?.isConnected ? trigger
      : triggerKey ? [...log.querySelectorAll('.chat-file-thumb')].find(node => node._attachment?.cacheKey === triggerKey) : null;
    if (focusTarget) focusTarget.focus({ preventScroll: true });
    trigger = null;
    triggerKey = '';
  });

  return {
    open,
    close,
    load,
    reset,
    refreshLanguage() {
      updateZoomLabel();
      if (statusKey && !status.hidden) status.textContent = chatText(statusKey);
    },
    get isOpen() { return dialog.open; },
  };
}

export function attachmentGroup(files, fetchFile, feedback, options = {}) {
  const { viewer, threadId } = options;
  const list = element('ul', 'chat-file-group');
  list.setAttribute('aria-label', chatText('Attached files'));
  for (const file of files) {
    const row = element('li');
    if (file.safety === 'quarantined') {
      row.append(element('strong', '', file.filename), element('span', '', chatText('This file is unavailable under the upload policy.')));
      if (file.caption) row.append(element('span', '', file.caption));
      list.append(row);
      continue;
    }
    const isImage = Object.hasOwn(imageExtensions, file.mime);
    if (!isImage) {
      const pdf = file.mime === pdfType;
      const download = element('button', pdf ? 'chat-file-document' : '', pdf ? '' : file.filename);
      download.type = 'button';
      download.setAttribute('aria-label', chatText('Download') + ' ' + file.filename);
      if (pdf) {
        const text = element('span', 'chat-file-text');
        text.append(element('strong', '', file.filename), element('small', '', fileSize(file.size)));
        download.title = file.filename;
        download.append(documentBadge(), text);
      }
      let loaded;
      const blob = () => loaded ??= fetchFile(file.id).then(response => {
        if (!response.ok) throw new Error();
        return response.blob();
      }).catch(error => {
        loaded = undefined;
        throw error;
      });
      download.addEventListener('click', async () => {
        download.disabled = true;
        feedback();
        try {
          const url = URL.createObjectURL(await blob());
          const link = element('a');
          link.href = url;
          link.download = file.filename;
          link.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch {
          feedback(chatText('This file could not be downloaded.'));
        } finally { download.disabled = false; }
      });
      row.append(download);
      if (file.caption) row.append(element('span', '', file.caption));
      list.append(row);
      continue;
    }

    row.className = 'chat-file-image-item';
    const button = element('button', 'chat-file-thumb');
    button.type = 'button';
    button.title = file.filename;
    button.setAttribute('aria-label', `${chatText('View')} ${file.filename}`);
    const cacheKey = `${threadId ?? ''}:${file.id}`;
    button._attachment = { file, fetchFile, cacheKey };
    const placeholder = element('span', 'chat-file-placeholder', file.filename);
    const image = element('img');
    image.alt = file.caption || file.filename;
    image.decoding = 'async';
    image.hidden = true;
    button.append(image, placeholder);

    if (viewer) {
      viewer.load(file, fetchFile, cacheKey).then(({ url }) => {
        if (!button.isConnected) return;
        const log = button.closest('[role="log"]');
        const atBottom = log && log.scrollHeight - log.scrollTop - log.clientHeight < 60;
        image.addEventListener('load', () => {
          image.hidden = false;
          placeholder.hidden = true;
          delete button.dataset.imageError;
          if (atBottom && log) log.scrollTop = log.scrollHeight;
        }, { once: true });
        image.addEventListener('error', () => {
          image.hidden = true;
          placeholder.hidden = false;
          button.dataset.imageError = 'true';
        }, { once: true });
        image.src = url;
      }).catch(() => {
        button.dataset.imageError = 'true';
      });
      button.addEventListener('click', () => {
        feedback();
        viewer.open(button);
      });
    }
    row.append(button);
    if (file.caption) row.append(element('span', 'chat-file-caption', file.caption));
    list.append(row);
  }
  return list;
}
