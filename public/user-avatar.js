import { showSettingsEditor } from './workspace-settings.js';

const allowedTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const maxRawBytes = 2 * 1024 * 1024;
const maxDimension = 512;

function initialsOf(name) {
  return String(name || '?').trim().split(/\s+/).slice(0, 2)
    .map(word => Array.from(word)[0] || '').join('').toUpperCase() || '?';
}

function readAsBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : '');
    });
    reader.addEventListener('error', () => reject(new Error('Could not read the selected image.')));
    reader.readAsDataURL(blob);
  });
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.addEventListener('load', () => resolve(img), { once: true });
    img.addEventListener('error', () => reject(new Error('Choose a valid PNG, JPEG, GIF, or WebP image.')), { once: true });
    img.src = url;
  });
}

async function prepareAvatarFile(file) {
  if (!file || !allowedTypes.has(file.type)) {
    throw new Error('Choose a PNG, JPEG, GIF, or WebP image.');
  }
  if (file.type === 'image/gif') {
    if (file.size > maxRawBytes) throw new Error('Choose a GIF up to 2 MB.');
    return { type: file.type, encoded: await readAsBase64(file), previewBlob: file };
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await loadImage(objectUrl);
    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    if (!width || !height) throw new Error('Choose a valid PNG, JPEG, GIF, or WebP image.');
    if (file.size <= 350_000 && width <= maxDimension && height <= maxDimension) {
      return { type: file.type, encoded: await readAsBase64(file), previewBlob: file };
    }
    const side = Math.min(width, height);
    const sx = Math.floor((width - side) / 2);
    const sy = Math.floor((height - side) / 2);
    const out = Math.min(side, maxDimension);
    const canvas = document.createElement('canvas');
    canvas.width = out;
    canvas.height = out;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, sx, sy, side, side, 0, 0, out, out);
    const preferredType = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
    const exportBlob = (type, quality) => new Promise(resolve => canvas.toBlob(resolve, type, quality));
    let blob = await exportBlob(preferredType, 0.88);
    if (!blob || (blob.size > 450_000 && preferredType === 'image/png')) {
      blob = await exportBlob('image/jpeg', 0.88);
    }
    if (!blob || blob.size > maxRawBytes) {
      blob = await exportBlob('image/jpeg', 0.78);
    }
    if (!blob || blob.size > maxRawBytes) {
      throw new Error('Choose a smaller image (up to 2 MB).');
    }
    return { type: blob.type || 'image/jpeg', encoded: await readAsBase64(blob), previewBlob: blob };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function initUserAvatar({ api, getWorkspace, getUser, onChanged, notice }) {
  const dialog = document.querySelector('#profile-picture-dialog');
  const title = document.querySelector('#profile-picture-title');
  const sectionTitle = document.querySelector('#profile-picture-section-title');
  const description = document.querySelector('#profile-picture-description');
  const form = document.querySelector('#profile-picture-form');
  const preview = document.querySelector('#profile-picture-preview');
  const fileInput = document.querySelector('#profile-picture-file');
  const scopeRow = document.querySelector('#profile-picture-scope-row');
  const scopeToggle = form.elements.workspaceOnly;
  const scopeWorkspace = document.querySelector('#profile-picture-workspace-name');
  const statusNote = document.querySelector('#profile-picture-status');
  const errorBox = document.querySelector('#profile-picture-error');
  const saveButton = document.querySelector('#profile-picture-save');
  const removeButton = document.querySelector('#profile-picture-remove');

  let sequence = 0;
  let target = null; // { id, name, isSelf }
  let currentInfo = null;
  let draftUrl = null;
  let draftImage = null;
  let busy = false;

  function showError(message = '') {
    errorBox.textContent = message;
    errorBox.hidden = !message;
  }

  function clearDraft() {
    if (draftUrl) URL.revokeObjectURL(draftUrl);
    draftUrl = null;
    draftImage = null;
    fileInput.value = '';
  }

  function renderPreview(url) {
    const label = initialsOf(target?.name || getUser()?.name);
    preview.dataset.initials = label;
    preview.classList.toggle('has-avatar-img', Boolean(url));
    if (url) {
      const img = document.createElement('img');
      img.className = 'avatar-img';
      img.alt = '';
      img.src = url;
      preview.replaceChildren(img);
    } else {
      preview.replaceChildren(document.createTextNode(label));
    }
  }

  function syncControls() {
    const ws = getWorkspace();
    const isSelf = Boolean(target?.isSelf);
    scopeRow.hidden = !isSelf;
    if (ws) scopeWorkspace.textContent = ws.name;
    const activeUrl = draftUrl || (isSelf && scopeToggle.checked
      ? (currentInfo?.workspaceUrl || currentInfo?.avatarUrl)
      : currentInfo?.avatarUrl);
    renderPreview(activeUrl);
    saveButton.disabled = busy || !draftImage;
    const removable = isSelf
      ? Boolean(scopeToggle.checked ? currentInfo?.hasWorkspace : (currentInfo?.hasWorkspace || currentInfo?.hasGlobal))
      : Boolean(currentInfo?.hasWorkspace);
    removeButton.hidden = !removable;
    removeButton.disabled = busy;
    if (isSelf && currentInfo?.hasWorkspace && currentInfo?.hasGlobal) {
      removeButton.textContent = scopeToggle.checked ? 'Use account photo' : 'Remove photo';
    } else if (isSelf && currentInfo?.hasWorkspace) {
      removeButton.textContent = 'Remove workspace photo';
    } else {
      removeButton.textContent = 'Remove photo';
    }
    if (!currentInfo) {
      statusNote.textContent = '';
    } else if (draftImage) {
      statusNote.textContent = 'Preview ready — click Save photo to apply.';
    } else if (isSelf && currentInfo.hasWorkspace) {
      statusNote.textContent = `Using a workspace-specific photo for ${ws?.name || 'this workspace'}.`;
    } else if (isSelf && currentInfo.hasGlobal) {
      statusNote.textContent = 'Using your account profile picture across workspaces.';
    } else if (!isSelf && currentInfo.hasWorkspace) {
      statusNote.textContent = `Custom photo set for ${ws?.name || 'this workspace'}.`;
    } else if (!isSelf && currentInfo.hasGlobal) {
      statusNote.textContent = 'Currently showing their account profile picture. Upload a photo to override it for this workspace.';
    } else {
      statusNote.textContent = 'No profile picture set yet — initials are shown.';
    }
  }

  async function openFor(member) {
    const ws = getWorkspace();
    const user = getUser();
    if (!ws || !user) return;
    const isSelf = !member || member.id === user.id;
    target = isSelf ? { id: user.id, name: user.name, isSelf: true } : { id: member.id, name: member.name, isSelf: false };
    const reqId = ++sequence;
    clearDraft();
    currentInfo = null;
    showError();
    title.textContent = isSelf ? 'Profile picture' : `Profile picture · ${target.name}`;
    sectionTitle.textContent = isSelf ? 'Your photo' : `${target.name}’s photo`;
    description.textContent = isSelf
      ? 'Shown to teammates in Inbox and Team, to customers in Messenger, and on Help Center articles you author.'
      : `Set the photo customers and teammates see for ${target.name} in ${ws.name}.`;
    scopeToggle.checked = false;
    busy = true;
    syncControls();
    if (!dialog.open) showSettingsEditor(dialog);
    try {
      const info = await api(`/api/workspaces/${ws.id}/avatars/${target.id}/info`);
      if (reqId !== sequence) return;
      currentInfo = info;
      if (isSelf) scopeToggle.checked = Boolean(info.hasWorkspace);
    } catch (err) {
      if (reqId !== sequence) return;
      showError(err.message);
    } finally {
      if (reqId === sequence) {
        busy = false;
        syncControls();
      }
    }
  }

  document.querySelector('#open-profile-picture')?.addEventListener('click', () => {
    const menu = document.querySelector('#account');
    if (menu) menu.open = false;
    openFor(null);
  });

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    showError();
    if (!file) {
      clearDraft();
      syncControls();
      return;
    }
    const reqId = sequence;
    busy = true;
    syncControls();
    try {
      const prepared = await prepareAvatarFile(file);
      if (reqId !== sequence) return;
      if (draftUrl) URL.revokeObjectURL(draftUrl);
      draftUrl = URL.createObjectURL(prepared.previewBlob);
      draftImage = { type: prepared.type, encoded: prepared.encoded };
    } catch (err) {
      if (reqId !== sequence) return;
      clearDraft();
      showError(err.message);
    } finally {
      if (reqId === sequence) {
        busy = false;
        syncControls();
      }
    }
  });

  scopeToggle.addEventListener('change', () => syncControls());

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const ws = getWorkspace();
    if (!ws || !target || !draftImage || busy) return;
    const reqId = ++sequence;
    busy = true;
    showError();
    syncControls();
    try {
      const scope = !target.isSelf || scopeToggle.checked ? 'workspace' : 'account';
      const info = await api(`/api/workspaces/${ws.id}/avatars/${target.id}`, 'PUT', {
        image: draftImage,
        scope,
      });
      if (reqId !== sequence) return;
      currentInfo = info;
      clearDraft();
      onChanged?.(target.id, info);
      if (dialog.matches(':modal')) dialog.close();
      notice?.(target.isSelf ? 'Profile picture saved.' : `Saved profile picture for ${target.name}.`);
    } catch (err) {
      if (reqId === sequence) showError(err.message);
    } finally {
      if (reqId === sequence) {
        busy = false;
        syncControls();
      }
    }
  });

  removeButton.addEventListener('click', async () => {
    const ws = getWorkspace();
    if (!ws || !target || busy) return;
    const reqId = ++sequence;
    busy = true;
    showError();
    syncControls();
    try {
      const scope = !target.isSelf || scopeToggle.checked ? 'workspace' : 'effective';
      const info = await api(`/api/workspaces/${ws.id}/avatars/${target.id}?scope=${scope}`, 'DELETE');
      if (reqId !== sequence) return;
      currentInfo = info;
      clearDraft();
      if (target.isSelf) scopeToggle.checked = Boolean(info.hasWorkspace);
      onChanged?.(target.id, info);
      notice?.(target.isSelf ? 'Profile picture updated.' : `Removed workspace photo for ${target.name}.`);
    } catch (err) {
      if (reqId === sequence) showError(err.message);
    } finally {
      if (reqId === sequence) {
        busy = false;
        syncControls();
      }
    }
  });

  dialog.addEventListener('close', () => {
    sequence++;
    clearDraft();
    busy = false;
  });

  return {
    openForSelf: () => openFor(null),
    openForMember: member => openFor(member),
    close() { if (dialog.open) dialog.close(); },
  };
}
