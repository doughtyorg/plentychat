import { createDocument, Editor, Node } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Image from '@tiptap/extension-image';
import Placeholder from '@tiptap/extension-placeholder';
import { Details, DetailsContent, DetailsSummary } from '@tiptap/extension-details';
import { TableKit } from '@tiptap/extension-table';
import { EditorState } from '@tiptap/pm/state';
import { renderArticle, richArticleBody, webLink } from './article-content.js';
import { articleButtonSpec, articleEmbedProviders, articleEmbedSpec, resolveArticleEmbed } from './article-embeds.js';

const calloutKinds = ['note', 'tip', 'warning'];
const Callout = Node.create({
  name: 'callout',
  group: 'block',
  content: 'block+',
  defining: true,
  addAttributes() {
    return { kind: {
      default: 'note',
      parseHTML: element => calloutKinds.find(kind =>
        kind === element.dataset.kind || element.classList.contains('callout-' + kind)) || 'note',
      renderHTML: ({ kind }) => ({ 'data-kind': kind, class: 'article-callout callout-' + kind }),
    } };
  },
  parseHTML: () => [{ tag: 'aside.article-callout' }],
  renderHTML: ({ HTMLAttributes }) => ['aside', HTMLAttributes, 0],
});

const ArticleImage = Image.extend({
  parseHTML: () => [{ tag: 'img[src]', getAttrs: element => webLink(element.getAttribute('src')) ? null : false }],
});

function articleBlock(name, selector, readValue, spec, describe) {
  return Node.create({
    name,
    group: 'block',
    atom: true,
    addOptions: () => ({ edit: () => {} }),
    addAttributes: () => ({ url: { default: '', rendered: false }, label: { default: '', rendered: false } }),
    parseHTML: () => [{ tag: selector, priority: 60, getAttrs(element) {
      const attrs = readValue(element);
      return spec(attrs.url, attrs.label) ? attrs : false;
    } }],
    renderHTML: ({ node }) => spec(node.attrs.url, node.attrs.label) || ['div'],
    addNodeView() {
      return ({ node, getPos }) => {
        const dom = document.createElement('div');
        const icon = document.createElement('span');
        const copy = document.createElement('span');
        const label = document.createElement('strong');
        const description = document.createElement('small');
        const button = document.createElement('button');
        dom.className = 'kb-media-node';
        dom.contentEditable = 'false';
        icon.className = 'icon ' + (name === 'articleEmbed' ? 'i-panel' : 'i-external');
        icon.setAttribute('aria-hidden', 'true');
        copy.className = 'kb-media-copy';
        copy.append(label, description);
        button.className = 'button';
        button.type = 'button';
        button.textContent = name === 'articleEmbed' ? 'Edit embed' : 'Edit button';
        dom.append(icon, copy, button);
        let current;
        function show(next) {
          current = next;
          const detail = describe(current.attrs.url);
          label.textContent = current.attrs.label || detail;
          description.textContent = current.attrs.label ? detail : new URL(current.attrs.url).hostname;
        }
        show(node);
        button.addEventListener('click', () => {
          const from = getPos();
          if (typeof from === 'number') this.options.edit(name, current.attrs, { from, to: from + current.nodeSize });
        });
        return {
          dom,
          stopEvent: event => button.contains(event.target),
          update(next) {
            if (next.type !== node.type) return false;
            show(next);
            return true;
          },
        };
      };
    },
  });
}

const ArticleEmbed = articleBlock('articleEmbed', 'figure[data-article-embed]',
  element => ({ url: element.dataset.url, label: element.dataset.label || '' }), articleEmbedSpec,
  url => {
    const embed = resolveArticleEmbed(url);
    return embed ? embed.provider + ' ' + embed.kind : 'Embed';
  });
const ArticleButton = articleBlock('articleButton', 'a[data-article-button]',
  element => ({ url: element.getAttribute('href'), label: element.textContent }), articleButtonSpec, () => 'Button');

const insertions = [
  ['embed', 'Embed', 'Add a video or interactive demo'], ['button', 'Button', 'Add a link that stands out'],
  ['link', 'Link', 'Link text to a page'], ['upload', 'Upload image', 'Choose an image from your device'],
  ['image', 'Image from URL', 'Insert an image and add alt text'], ['table', 'Table', 'Compare details in rows and columns'],
  ['note', 'Note', 'Call out important context'], ['tip', 'Tip', 'Highlight a useful suggestion'],
  ['warning', 'Warning', 'Make a caution easy to spot'], ['details', 'Collapsible section', 'Keep extra detail behind a heading'],
  ['divider', 'Divider', 'Separate sections'], ['import', 'Import Markdown', 'Add a Markdown or text file'],
];

const toggles = {
  bold: 'toggleBold', italic: 'toggleItalic', underline: 'toggleUnderline',
  bulletList: 'toggleBulletList', orderedList: 'toggleOrderedList',
};
const formats = {
  paragraph: ['setParagraph'], h2: ['setHeading', { level: 2 }], h3: ['setHeading', { level: 3 }],
  h4: ['setHeading', { level: 4 }], h5: ['setHeading', { level: 5 }], h6: ['setHeading', { level: 6 }],
  blockquote: ['toggleBlockquote'], codeBlock: ['setCodeBlock'],
};
const preservedCommands = ['undo', 'redo', 'addRowAfter', 'addColumnAfter', 'deleteRow', 'deleteColumn', 'deleteTable'];

export function initArticleEditor({ onChange, onUpload, onImport }) {
  const find = id => document.getElementById(id);
  const mount = find('kb-rich-body');
  const toolbar = find('kb-format-toolbar');
  const style = find('kb-block-style');
  const tableTools = find('kb-table-toolbar');
  const insertButton = find('kb-open-insert');
  const lineButton = find('kb-line-insert');
  const palette = find('kb-insert-menu');
  const search = find('kb-insert-search');
  const results = find('kb-insert-results');
  const dialog = find('kb-format-dialog');
  const form = find('kb-format-form');
  const buttons = toolbar.querySelectorAll('[data-format]');
  let dialogType = '';
  let dialogSelection;
  let dialogBlock;
  let paletteTrigger;
  let cursorUpdate;
  const editBlock = (type, attributes, range) =>
    openFormatDialog(type === 'articleEmbed' ? 'embed' : 'button', { ...attributes, range });

  const editor = new Editor({
    element: mount,
    injectCSS: false,
    extensions: [
      StarterKit.configure({ link: { openOnClick: false, isAllowedUri: url => Boolean(webLink(url)) } }),
      ArticleImage, ArticleEmbed.configure({ edit: editBlock }), ArticleButton.configure({ edit: editBlock }),
      TableKit, Details, DetailsSummary, DetailsContent, Callout,
      Placeholder.configure({
        includeChildren: true, showOnlyCurrent: false,
        placeholder: ({ node }) => node.type.name === 'detailsSummary' ? 'Section heading' : 'Start writing, or type / to insert a block…',
      }),
    ],
    editorProps: {
      attributes: { role: 'textbox', 'aria-label': 'Article body', 'aria-multiline': 'true', spellcheck: 'true' },
      handleKeyDown(view, event) {
        if (event.isComposing) return false;
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
          event.preventDefault();
          event.stopPropagation();
          openFormatDialog('link');
          return true;
        }
        const { empty, $from } = view.state.selection;
        if (event.key !== '/' || event.metaKey || event.ctrlKey || !empty ||
            $from.parent.type.name !== 'paragraph' || $from.parent.content.size !== 0) return false;
        event.preventDefault();
        syncCursor();
        openPalette(lineButton.hidden ? insertButton : lineButton);
        return true;
      },
    },
    onUpdate: ({ editor }) => onChange(editor.isEmpty ? '' : richArticleBody(editor.getHTML())),
    onTransaction: ({ editor }) => { syncToolbar(editor); scheduleCursorUpdate(); },
    onFocus: scheduleCursorUpdate,
    onBlur: scheduleCursorUpdate,
  });

  function syncToolbar(view) {
    const heading = view.getAttributes('heading').level;
    const block = Object.keys(formats).find(key => !key.startsWith('h') && key !== 'paragraph' && view.isActive(key));
    style.value = heading ? 'h' + heading : block || 'paragraph';
    for (const button of buttons) {
      const { format } = button.dataset;
      if (format in toggles || format === 'link') button.setAttribute('aria-pressed', String(view.isActive(format)));
      if (format === 'undo' || format === 'redo') button.disabled = !view.isEditable || !view.can()[format]();
    }
    tableTools.hidden = !view.isActive('table');
  }

  function fillPalette() {
    const query = search.value.trim().toLowerCase();
    results.replaceChildren();
    for (const [key, label, description] of insertions.filter(([, name, help]) => (name + ' ' + help).toLowerCase().includes(query))) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.format = key;
      const title = document.createElement('strong');
      const hint = document.createElement('span');
      title.textContent = label;
      hint.textContent = description;
      button.append(title, hint);
      results.append(button);
    }
    if (!results.childElementCount) results.textContent = 'No matching blocks.';
  }

  function scheduleCursorUpdate() {
    if (cursorUpdate) return;
    cursorUpdate = requestAnimationFrame(() => {
      cursorUpdate = undefined;
      syncCursor();
    });
  }

  function syncCursor() {
    const { empty, $head } = editor.state.selection;
    const show = editor.isEditable && !mount.closest('[hidden]') && empty && $head.parent.isTextblock &&
      (editor.isFocused || paletteTrigger === lineButton || document.activeElement === lineButton);
    lineButton.hidden = !show;
    if (show) {
      const rect = editor.view.coordsAtPos($head.pos);
      const offset = (rect.top + rect.bottom) / 2 - mount.getBoundingClientRect().top;
      lineButton.style.setProperty('--kb-caret-offset', offset + 'px');
    }
    if (paletteTrigger) positionPalette();
  }

  function positionPalette() {
    const rect = paletteTrigger.getBoundingClientRect();
    const height = document.documentElement.clientHeight;
    if (rect.bottom < 50 || rect.top >= height) return closePalette();
    const width = document.documentElement.clientWidth;
    const roomBelow = height - rect.bottom - 14;
    const roomAbove = rect.top - 14;
    const above = roomBelow < 250 && roomAbove > roomBelow;
    palette.style.left = Math.max(10, Math.min(rect.left, width - palette.offsetWidth - 10)) + 'px';
    palette.style.top = above ? 'auto' : rect.bottom + 6 + 'px';
    palette.style.bottom = above ? height - rect.top + 6 + 'px' : 'auto';
    palette.style.setProperty('--kb-insert-height', Math.max(42, Math.min(300, (above ? roomAbove : roomBelow) - 50)) + 'px');
  }

  function openPalette(trigger) {
    if (!editor.isEditable) return;
    closePalette();
    paletteTrigger = trigger;
    search.value = '';
    fillPalette();
    palette.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    positionPalette();
    search.focus();
  }

  function closePalette() {
    palette.hidden = true;
    paletteTrigger?.setAttribute('aria-expanded', 'false');
    paletteTrigger = undefined;
    scheduleCursorUpdate();
  }

  function openFormatDialog(type, options = {}) {
    if (!editor.isEditable) return;
    dialogType = type;
    dialogBlock = options.range;
    const isLink = type === 'link';
    const isEmbed = type === 'embed';
    const isButton = type === 'button';
    const currentLink = isLink ? editor.getAttributes('link').href : null;
    if (currentLink && editor.state.selection.empty) editor.commands.extendMarkRange('link');
    const { from, to } = editor.state.selection;
    dialogSelection = { from, to };
    const action = (currentLink || dialogBlock ? 'Update ' : 'Insert ') + type;
    find('kb-format-dialog-title').textContent = action;
    find('kb-format-submit').textContent = action;
    find('kb-format-url-label').hidden = Boolean(options.uploaded);
    form.elements.url.value = options.url || currentLink || '';
    form.elements.url.placeholder = isEmbed ? 'Paste a video or demo URL' : 'https://example.com';
    form.elements.label.value = options.label || (isLink ? editor.state.doc.textBetween(from, to, ' ') : '');
    form.elements.label.required = isButton;
    const caption = { link: 'Link text', image: 'Alt text', embed: 'Title (optional)', button: 'Button text' };
    const placeholders = { link: 'Optional when text is selected', image: 'Describe the image', embed: 'Describe the video or demo', button: 'Open order details' };
    form.elements.label.placeholder = placeholders[type];
    find('kb-format-text-label').textContent = caption[type];
    const hint = find('kb-format-hint');
    hint.textContent = isEmbed ? 'Use a link from ' + articleEmbedProviders + '.' : '';
    hint.hidden = !isEmbed;
    const remove = find('kb-format-remove');
    remove.hidden = !currentLink && !dialogBlock;
    remove.textContent = 'Remove ' + type;
    find('kb-format-error').hidden = true;
    dialog.showModal();
    (options.uploaded ? form.elements.label : form.elements.url).focus();
  }

  function runAction(command) {
    closePalette();
    if (!editor.isEditable) return;
    if (['link', 'image', 'embed', 'button'].includes(command)) return openFormatDialog(command);
    if (command === 'upload') return onUpload();
    if (command === 'import') return onImport();
    const chain = editor.chain().focus();
    if (command in toggles) chain[toggles[command]]().run();
    else if (preservedCommands.includes(command)) chain[command]().run();
    else if (command === 'table') chain.insertTable({ rows: 3, cols: 2, withHeaderRow: true }).run();
    else if (command === 'details') chain.setDetails().run();
    else if (command === 'divider') chain.setHorizontalRule().run();
    else if (calloutKinds.includes(command)) chain.wrapIn('callout', { kind: command }).run();
  }

  for (const group of [toolbar, tableTools, palette]) {
    group.addEventListener('mousedown', event => {
      if (event.target.closest('button')) event.preventDefault();
    });
    group.addEventListener('click', event => {
      const command = event.target.closest('button[data-format]')?.dataset.format;
      if (command) runAction(command);
    });
  }
  style.addEventListener('change', () => {
    const [command, options] = formats[style.value];
    editor.chain().focus()[command](options).run();
  });
  for (const trigger of [insertButton, lineButton]) {
    trigger.addEventListener('mousedown', event => event.preventDefault());
    trigger.addEventListener('click', () => {
      if (paletteTrigger === trigger) { closePalette(); editor.commands.focus(); }
      else openPalette(trigger);
    });
  }
  lineButton.addEventListener('focus', scheduleCursorUpdate);
  lineButton.addEventListener('blur', scheduleCursorUpdate);
  for (const scroller of [mount.closest('.knowledge-content'), mount.closest('.kb-write-area'), mount.closest('form')]) {
    scroller?.addEventListener('scroll', scheduleCursorUpdate, { passive: true });
  }
  new ResizeObserver(scheduleCursorUpdate).observe(mount);
  search.addEventListener('input', fillPalette);
  palette.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closePalette();
      editor.commands.focus();
      return;
    }
    const choices = [...results.querySelectorAll('button')];
    if (event.key === 'Enter' && event.target === search && choices.length) {
      event.preventDefault();
      runAction(choices[0].dataset.format);
    } else if (['ArrowUp', 'ArrowDown'].includes(event.key) && choices.length) {
      event.preventDefault();
      const position = choices.indexOf(document.activeElement);
      const index = event.key === 'ArrowDown' ? (position + 1) % choices.length :
        position <= 0 ? choices.length - 1 : position - 1;
      choices[index].focus();
    }
  });
  document.addEventListener('pointerdown', event => {
    if (paletteTrigger && !palette.contains(event.target) && ![insertButton, lineButton].some(button => button.contains(event.target))) closePalette();
  });

  find('kb-format-cancel').addEventListener('click', () => dialog.close());
  find('kb-format-remove').addEventListener('click', () => {
    if (dialogBlock) editor.commands.deleteRange(dialogBlock);
    else editor.chain().setTextSelection(dialogSelection).unsetLink().run();
    dialog.close();
  });
  dialog.addEventListener('close', () => {
    if (!mount.closest('[hidden]')) editor.commands.focus();
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const input = form.elements.url.value.trim();
    const embed = dialogType === 'embed' ? resolveArticleEmbed(input) : null;
    const url = dialogType === 'embed' ? embed?.page : webLink(input);
    const label = form.elements.label.value.trim();
    if (!url) {
      const error = find('kb-format-error');
      error.textContent = dialogType === 'embed' ? 'Enter a video or demo URL from ' + articleEmbedProviders + '.' : 'Enter a valid web address.';
      error.hidden = false;
      return;
    }
    const chain = editor.chain().setTextSelection(dialogSelection);
    if (dialogType === 'embed' || dialogType === 'button') {
      const type = dialogType === 'embed' ? 'articleEmbed' : 'articleButton';
      const content = { type, attrs: { url, label: label.slice(0, 160) } };
      if (!dialogBlock) chain.insertContent(content).run();
      else editor.commands.insertContentAt(dialogBlock, content);
    } else if (dialogType === 'image') chain.setImage({ src: url, alt: label }).run();
    else if (dialogSelection.from !== dialogSelection.to && (!label ||
        label === editor.state.doc.textBetween(dialogSelection.from, dialogSelection.to, ' '))) chain.setLink({ href: url }).run();
    else chain.insertContent({ type: 'text', text: label || url, marks: [{ type: 'link', attrs: { href: url } }] }).run();
    dialog.close();
  });

  syncToolbar(editor);
  return {
    load(body) {
      closePalette();
      if (dialog.open) dialog.close();
      const doc = createDocument(renderArticle(body), editor.schema);
      editor.view.updateState(EditorState.create({ doc, plugins: editor.state.plugins }));
      syncToolbar(editor);
      scheduleCursorUpdate();
    },
    append(body) {
      editor.chain().focus('end').insertContent(renderArticle(body)).run();
    },
    setEditable(editable) {
      editor.setEditable(editable, false);
      syncToolbar(editor);
      scheduleCursorUpdate();
    },
    get selection() { return { from: editor.state.selection.from, to: editor.state.selection.to }; },
    get wordCount() { return editor.state.doc.textBetween(0, editor.state.doc.content.size, ' ').trim().split(/\s+/).filter(Boolean).length; },
    focus() { editor.commands.focus(); },
    insertDynamic(key) {
      editor.chain().focus().insertContent({ type: 'text', text: '{{content:' + key + '}}' }).run();
    },
    insertUploadedImage(url, selection) {
      editor.commands.setTextSelection(selection || editor.state.doc.content.size);
      openFormatDialog('image', { url, uploaded: true });
    },
    close() {
      closePalette();
      if (dialog.open) dialog.close();
    },
  };
}
