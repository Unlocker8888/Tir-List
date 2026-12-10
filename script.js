(function () {
  'use strict';

  const APP_KEY = 'tierlist_app_v1';
  const OLD_SINGLE_KEY = 'tierlist_v1'; // previous single-list version, migrated on first load

  const DEFAULT_TIERS = [
    { id: 't-s', label: 'S', color: '#FF5C5C', collapsed: false },
    { id: 't-a', label: 'A', color: '#FF9F43', collapsed: false },
    { id: 't-b', label: 'B', color: '#FFD93D', collapsed: false },
    { id: 't-c', label: 'C', color: '#6BCB77', collapsed: false },
    { id: 't-d', label: 'D', color: '#4D96FF', collapsed: false },
    { id: 't-f', label: 'F', color: '#9B9B9B', collapsed: false },
  ];

  const COLOR_CYCLE = ['#FF5C5C', '#FF9F43', '#FFD93D', '#6BCB77', '#4D96FF', '#9B9B9B', '#C084FC', '#4DD0E1'];

  function genId() {
    return (crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now() + '-' + Math.random().toString(16).slice(2));
  }

  // ---------- storage layer: IndexedDB (large quota) with a localStorage
  // mirror as a fallback for browsers/contexts where IndexedDB isn't
  // available (notably: Firefox blocks IndexedDB entirely on file:// pages) ----------

  const DB_NAME = 'tierlist_db';
  const STORE_NAME = 'kv';
  const RECORD_KEY = 'app_state';

  function openDb() {
    return new Promise((resolve) => {
      try {
        if (!window.indexedDB) { resolve(null); return; }
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => { req.result.createObjectStore(STORE_NAME); };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch (e) {
        resolve(null);
      }
    });
  }
  const dbPromise = openDb();

  async function idbGet() {
    const db = await dbPromise;
    if (!db) return undefined;
    return new Promise((resolve) => {
      try {
        const req = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(RECORD_KEY);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(undefined);
      } catch (e) { resolve(undefined); }
    });
  }

  async function idbSet(value) {
    const db = await dbPromise;
    if (!db) return false;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(value, RECORD_KEY);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch (e) { resolve(false); }
    });
  }

  function freshTiers() {
    return DEFAULT_TIERS.map(t => ({ ...t }));
  }

  function makeList(name) {
    return { id: genId(), name: name, tiers: freshTiers(), images: [] };
  }

  // ---------- app (multi-list) state ----------

  let app;   // assigned once loadApp() resolves, see the init block at the bottom
  let state; // reference into app.lists — mutate in place, never reassign

  async function loadApp() {
    // 1) IndexedDB first — much larger quota, this is the main store going forward
    const fromIdb = await idbGet();
    if (fromIdb && Array.isArray(fromIdb.lists) && fromIdb.lists.length && fromIdb.activeId) {
      return fromIdb;
    }

    // 2) fall back to the localStorage mirror (also covers browsers/contexts
    // where IndexedDB isn't available, e.g. Firefox on file:// pages)
    try {
      const raw = localStorage.getItem(APP_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.lists) && parsed.lists.length && parsed.activeId) {
          return parsed;
        }
      }
    } catch (e) { /* ignore corrupt state */ }

    // 3) migrate from the earlier single-list version, if present
    try {
      const oldRaw = localStorage.getItem(OLD_SINGLE_KEY);
      if (oldRaw) {
        const oldState = JSON.parse(oldRaw);
        if (oldState && Array.isArray(oldState.tiers) && Array.isArray(oldState.images)) {
          const migrated = { id: genId(), name: 'Тир-лист 1', tiers: oldState.tiers, images: oldState.images };
          localStorage.removeItem(OLD_SINGLE_KEY);
          return { lists: [migrated], activeId: migrated.id };
        }
      }
    } catch (e) { /* ignore corrupt state */ }

    const first = makeList('Тир-лист 1');
    return { lists: [first], activeId: first.id };
  }

  function getActiveList() {
    return app.lists.find(l => l.id === app.activeId) || app.lists[0];
  }

  // writes the current state to this device only (no revision bump, no cloud sync)
  async function persistLocal() {
    const okIdb = await idbSet(app);
    let okLs = false;
    try { localStorage.setItem(APP_KEY, JSON.stringify(app)); okLs = true; } catch (e) { /* likely quota — fine as long as IndexedDB took it */ }
    if (!okIdb && !okLs) {
      console.warn('Не удалось сохранить состояние ни в IndexedDB, ни в localStorage — вероятно, хранилище браузера недоступно или переполнено.');
    }
    return okIdb || okLs;
  }

  // every user-made change gets a newer revision number; the cloud sync uses it
  // to tell which side (this device or the cloud) has the newer data
  function touch() {
    app.rev = Math.max(Date.now(), (app.rev || 0) + 1);
  }

  // called after every user change: bump revision, save locally, queue a cloud sync
  async function saveState() {
    touch();
    const ok = await persistLocal();
    scheduleSync();
    return ok;
  }

  // ---------- dom refs ----------

  const boardEl = document.getElementById('board');
  const poolGridEl = document.getElementById('pool-grid');
  const poolCountEl = document.getElementById('pool-count');
  const fileInput = document.getElementById('file-input');
  const currentListNameEl = document.getElementById('current-list-name');
  const listsToggleBtn = document.getElementById('lists-toggle-btn');
  const listsPanel = document.getElementById('lists-panel');
  const listsItemsEl = document.getElementById('lists-items');
  const newListBtn = document.getElementById('new-list-btn');

  // ---------- rendering: board ----------

  function render() {
    currentListNameEl.value = state.name;

    boardEl.innerHTML = '';
    state.tiers.forEach(tier => boardEl.appendChild(buildTierEl(tier)));

    poolGridEl.innerHTML = '';
    const poolImages = state.images.filter(img => !img.tierId);
    poolImages.forEach(img => poolGridEl.appendChild(buildCardEl(img)));
    poolCountEl.textContent = poolImages.length;

    renderListsPanel();
    if (isListsPanelOpen()) {
      listsPanel.style.maxHeight = listsPanel.scrollHeight + 'px';
    }
  }

  function buildTierEl(tier) {
    const wrap = document.createElement('div');
    wrap.className = 'tier' + (tier.collapsed ? ' collapsed' : '');
    wrap.dataset.tierId = tier.id;
    wrap.style.setProperty('--tier-color', tier.color);

    const header = document.createElement('div');
    header.className = 'tier-header';
    header.dataset.drop = 'tier';
    header.dataset.tierId = tier.id;

    const collapseBtn = document.createElement('button');
    collapseBtn.className = 'collapse-btn';
    collapseBtn.type = 'button';
    collapseBtn.title = tier.collapsed ? 'Развернуть' : 'Свернуть';
    collapseBtn.textContent = '▾';
    collapseBtn.addEventListener('click', () => {
      tier.collapsed = !tier.collapsed;
      saveState();
      render();
    });

    const grip = document.createElement('span');
    grip.className = 'tier-grip';
    grip.title = 'Перетащите, чтобы изменить порядок тиров';
    grip.textContent = '⠿';
    grip.draggable = true;
    grip.addEventListener('dragstart', (e) => {
      if (touchDrag) { e.preventDefault(); return; }
      e.stopPropagation();
      e.dataTransfer.setData('application/x-tier-id', tier.id);
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setDragImage(wrap, 16, 16);
      wrap.classList.add('tier-dragging');
    });
    grip.addEventListener('dragend', () => wrap.classList.remove('tier-dragging'));

    const label = document.createElement('input');
    label.className = 'tier-label';
    label.value = tier.label;
    label.spellcheck = false;
    label.addEventListener('change', () => {
      tier.label = label.value.trim() || tier.label;
      saveState();
    });

    const color = document.createElement('input');
    color.className = 'tier-color';
    color.type = 'color';
    color.value = tier.color;
    color.title = 'Цвет тира';
    color.addEventListener('input', () => {
      tier.color = color.value;
      wrap.style.setProperty('--tier-color', tier.color);
      saveState();
    });

    const count = document.createElement('span');
    count.className = 'tier-count';
    const n = state.images.filter(i => i.tierId === tier.id).length;
    count.textContent = n;

    const spacer = document.createElement('div');
    spacer.className = 'tier-spacer';

    const removeBtn = document.createElement('button');
    removeBtn.className = 'tier-remove';
    removeBtn.type = 'button';
    removeBtn.title = 'Удалить тир (фото вернутся в пул)';
    removeBtn.textContent = '✕';
    removeBtn.addEventListener('click', () => {
      if (!confirm('Удалить тир "' + tier.label + '"? Фото из него вернутся в пул.')) return;
      state.images.forEach(img => { if (img.tierId === tier.id) img.tierId = null; });
      state.tiers = state.tiers.filter(t => t.id !== tier.id);
      saveState();
      render();
    });

    header.append(grip, collapseBtn, label, color, count, spacer, removeBtn);

    const body = document.createElement('div');
    body.className = 'tier-body';
    body.dataset.drop = 'tier';
    body.dataset.tierId = tier.id;
    state.images.filter(i => i.tierId === tier.id).forEach(img => body.appendChild(buildCardEl(img)));

    attachDropZone(header, tier.id);
    attachDropZone(body, tier.id);

    wrap.append(header, body);
    return wrap;
  }

  function buildCardEl(img) {
    const card = document.createElement('div');
    card.className = 'card';
    card.draggable = true;
    card.dataset.imageId = img.id;

    const el = document.createElement('img');
    el.src = img.dataUrl;
    el.alt = img.name || '';
    el.loading = 'lazy';

    const removeBtn = document.createElement('button');
    removeBtn.className = 'card-remove';
    removeBtn.type = 'button';
    removeBtn.title = 'Удалить фото';
    removeBtn.textContent = '✕';
    removeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!confirm('Удалить это фото?\n\nЭто действие нельзя отменить.')) return;
      state.images = state.images.filter(i => i.id !== img.id);
      saveState();
      render();
    });

    card.addEventListener('dragstart', (e) => {
      if (touchDrag) { e.preventDefault(); return; }
      e.dataTransfer.setData('text/plain', img.id);
      e.dataTransfer.effectAllowed = 'move';
      requestAnimationFrame(() => card.classList.add('dragging'));
    });
    card.addEventListener('dragend', () => card.classList.remove('dragging'));

    // precise drop target: hovering the left/right half of a card
    // inserts the dragged photo before/after it, instead of just
    // dropping it at the end of the tier
    card.addEventListener('dragover', (e) => {
      if (!e.dataTransfer.types.includes('text/plain')) return; // tier-reorder drags fall through to the container
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';
      const rect = card.getBoundingClientRect();
      const before = (e.clientX - rect.left) < rect.width / 2;
      card.classList.toggle('drop-before', before);
      card.classList.toggle('drop-after', !before);
    });
    card.addEventListener('dragleave', () => {
      card.classList.remove('drop-before', 'drop-after');
    });
    card.addEventListener('drop', (e) => {
      if (!e.dataTransfer.types.includes('text/plain')) return;
      e.preventDefault();
      e.stopPropagation();
      card.classList.remove('drop-before', 'drop-after');
      const draggedId = e.dataTransfer.getData('text/plain');
      if (!draggedId || draggedId === img.id) return;
      const rect = card.getBoundingClientRect();
      const insertAfter = (e.clientX - rect.left) >= rect.width / 2;
      reorderImage(draggedId, img.id, insertAfter);
    });

    card.append(el, removeBtn);
    return card;
  }

  function reorderImage(draggedId, targetId, insertAfter) {
    const fromIdx = state.images.findIndex(i => i.id === draggedId);
    if (fromIdx === -1) return;
    const [draggedImg] = state.images.splice(fromIdx, 1);

    const toIdx = state.images.findIndex(i => i.id === targetId);
    if (toIdx === -1) {
      state.images.push(draggedImg);
    } else {
      const targetImg = state.images[toIdx];
      draggedImg.tierId = targetImg.tierId; // adopt the tier (or pool) of the drop target
      state.images.splice(insertAfter ? toIdx + 1 : toIdx, 0, draggedImg);
    }
    saveState();
    render();
  }

  // ---------- drag & drop targets (tiers + pool) ----------

  function attachDropZone(el, tierId /* null for pool */) {
    el.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      el.classList.add('drag-over');
    });
    el.addEventListener('dragleave', () => el.classList.remove('drag-over'));
    el.addEventListener('drop', (e) => {
      e.preventDefault();
      el.classList.remove('drag-over');

      // dragging a whole tier by its grip — reorder tiers, not images
      const draggedTierId = e.dataTransfer.getData('application/x-tier-id');
      if (draggedTierId) {
        if (tierId && draggedTierId !== tierId) reorderTier(draggedTierId, tierId);
        return;
      }

      // files dragged straight from the OS/file explorer
      if (e.dataTransfer.files && e.dataTransfer.files.length) {
        loadFiles(e.dataTransfer.files, tierId);
        return;
      }

      // a card's own dragover/drop handler already dealt with this
      // (precise position within the tier); this only fires when the
      // photo was dropped on empty space, so append it at the end
      const imageId = e.dataTransfer.getData('text/plain');
      const img = state.images.find(i => i.id === imageId);
      if (!img) return;
      img.tierId = tierId;
      saveState();
      render();
    });
  }

  function reorderTier(sourceId, targetId) {
    const fromIdx = state.tiers.findIndex(t => t.id === sourceId);
    const toIdx = state.tiers.findIndex(t => t.id === targetId);
    if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return;
    const [moved] = state.tiers.splice(fromIdx, 1);
    state.tiers.splice(toIdx, 0, moved);
    saveState();
    render();
  }

  attachDropZone(poolGridEl, null);

  // safety net: stop the browser from navigating away if a file is
  // dropped outside a recognized drop zone
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => e.preventDefault());

  // ---------- file loading ----------

  async function loadFiles(fileList, tierId) {
    const files = Array.from(fileList).filter(f => f.type.startsWith('image/'));
    if (!files.length) return;

    // one at a time: decoding several 12-megapixel photos in parallel can run a phone out of memory
    for (const file of files) {
      try {
        const small = await downscaleToBlob(file, 1200, 0.88);
        const dataUrl = await readFileAsDataUrl(small);
        state.images.push({ id: genId(), dataUrl, name: file.name, tierId: tierId || null });
      } catch (e) {
        console.warn('Не удалось добавить файл', file.name, e);
      }
    }
    saveState();
    render();
  }

  // shrinks big photos (max side 1200px, WebP) so they upload fast and fit the
  // free storage quota; small images are left untouched
  function downscaleToBlob(blob, maxDim, quality) {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
        if (scale === 1 && blob.size <= 500 * 1024) { resolve(blob); return; }
        const w = Math.max(1, Math.round(img.naturalWidth * scale));
        const h = Math.max(1, Math.round(img.naturalHeight * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        canvas.getContext('2d').drawImage(img, 0, 0, w, h);
        canvas.toBlob(b => resolve(b && (b.size < blob.size || scale < 1) ? b : blob), 'image/webp', quality);
      };
      img.onerror = () => { URL.revokeObjectURL(url); resolve(blob); };
      img.src = url;
    });
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  fileInput.addEventListener('change', () => {
    loadFiles(fileInput.files, null);
    fileInput.value = '';
  });

  // ---------- wallpaper ----------

  const wallpaperInput = document.getElementById('wallpaper-input');
  const wallpaperResetBtn = document.getElementById('wallpaper-reset-btn');

  function applyWallpaper(dataUrl) {
    if (dataUrl) {
      document.body.style.backgroundImage = 'url("' + dataUrl + '")';
      document.body.classList.add('has-wallpaper');
      wallpaperResetBtn.hidden = false;
    } else {
      document.body.style.backgroundImage = '';
      document.body.classList.remove('has-wallpaper');
      wallpaperResetBtn.hidden = true;
    }
  }

  // downscale to a sane max size before storing — a full-resolution photo
  // straight from a phone can be several MB, and localStorage has a fairly
  // small quota, so this keeps wallpapers from eating the space your tier
  // lists need
  function loadImageAsResizedDataUrl(file, maxDim, quality) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          let { width, height } = img;
          if (width > maxDim || height > maxDim) {
            if (width >= height) { height = Math.round(height * (maxDim / width)); width = maxDim; }
            else { width = Math.round(width * (maxDim / height)); height = maxDim; }
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          canvas.getContext('2d').drawImage(img, 0, 0, width, height);
          resolve(canvas.toDataURL('image/jpeg', quality));
        };
        img.onerror = reject;
        img.src = reader.result;
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  wallpaperInput.addEventListener('change', () => {
    const file = wallpaperInput.files[0];
    wallpaperInput.value = '';
    if (!file || !file.type.startsWith('image/')) return;

    loadImageAsResizedDataUrl(file, 1920, 0.82).then(async dataUrl => {
      const previous = app.wallpaper;
      app.wallpaper = dataUrl;
      const ok = await saveState();
      if (ok) {
        applyWallpaper(dataUrl);
      } else {
        app.wallpaper = previous;
        alert('Не удалось сохранить обои — вероятно, фото слишком большое для локального хранилища браузера. Попробуйте другое изображение.');
      }
    }).catch(() => alert('Не удалось загрузить это изображение.'));
  });

  wallpaperResetBtn.addEventListener('click', () => {
    app.wallpaper = null;
    saveState();
    applyWallpaper(null);
  });

  // ---------- toolbar actions ----------

  document.getElementById('add-tier-btn').addEventListener('click', () => {
    const label = prompt('Название нового тира:', '');
    if (label === null) return;
    const color = COLOR_CYCLE[state.tiers.length % COLOR_CYCLE.length];
    state.tiers.push({ id: genId(), label: label.trim() || 'Новый тир', color, collapsed: false });
    saveState();
    render();
  });

  document.getElementById('collapse-all-btn').addEventListener('click', (e) => {
    const shouldCollapse = !state.tiers.every(t => t.collapsed);
    state.tiers.forEach(t => t.collapsed = shouldCollapse);
    e.target.textContent = shouldCollapse ? 'Развернуть всё' : 'Свернуть всё';
    saveState();
    render();
  });

  document.getElementById('reset-btn').addEventListener('click', () => {
    if (!confirm('Удалить все фото и тиры в текущем тир-листе "' + state.name + '" и начать заново со стандартными тирами?')) return;
    state.tiers = freshTiers();
    state.images = [];
    saveState();
    render();
  });

  // "Сохранить фото": first ask how many photos should fit in one row
  const exportOverlay = document.getElementById('export-overlay');
  const EXPORT_COLS_KEY = 'tierlist_export_cols';

  function lastExportCols() {
    try {
      const v = parseInt(localStorage.getItem(EXPORT_COLS_KEY), 10);
      return [7, 10, 12].includes(v) ? v : 7;
    } catch (e) { return 7; }
  }

  function openExportChooser() {
    const last = lastExportCols();
    exportOverlay.querySelectorAll('.export-opt').forEach(b => b.classList.toggle('last', Number(b.dataset.cols) === last));
    exportOverlay.hidden = false;
  }
  function closeExportChooser() { exportOverlay.hidden = true; }

  document.getElementById('export-btn').addEventListener('click', openExportChooser);
  document.getElementById('export-cancel').addEventListener('click', closeExportChooser);
  exportOverlay.addEventListener('click', (e) => { if (e.target === exportOverlay) closeExportChooser(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeExportChooser(); });
  exportOverlay.querySelectorAll('.export-opt').forEach(b => {
    b.addEventListener('click', () => {
      const cols = Number(b.dataset.cols);
      try { localStorage.setItem(EXPORT_COLS_KEY, String(cols)); } catch (e) { /* not critical */ }
      closeExportChooser();
      runExport(cols);
    });
  });

  function runExport(cols) {
    const btn = document.getElementById('export-btn');
    const original = btn.textContent;
    btn.textContent = 'Сохраняю…';
    btn.disabled = true;

    const node = buildExportCard(state, cols);
    // rendered off-screen (not display:none — html2canvas needs real layout)
    // but tucked behind everything else so nothing flashes on screen
    node.style.position = 'fixed';
    node.style.top = '0';
    node.style.left = '0';
    node.style.zIndex = '-9999';
    node.style.pointerEvents = 'none';
    document.body.appendChild(node);

    waitForImages(node).then(() => {
      // render at 2x for sharpness, but cap the total pixel count / width so
      // phones don't run out of canvas memory on big lists
      const w = node.offsetWidth, h = node.offsetHeight;
      const scale = Math.max(1, Math.min(2, Math.sqrt(14e6 / (w * h)), 8192 / w));
      return html2canvas(node, { backgroundColor: '#15161A', scale, windowWidth: Math.max(1400, w + 100), useCORS: true }).then(canvas => {
        const link = document.createElement('a');
        link.download = (state.name || 'tier-list').replace(/[\\/:*?"<>|]/g, '_') + '.png';
        link.href = canvas.toDataURL('image/png');
        link.click();
      });
    }).catch(err => {
      console.error(err);
      alert('Не удалось сохранить изображение.');
    }).finally(() => {
      document.body.removeChild(node);
      btn.textContent = original;
      btn.disabled = false;
    });
  }

  // photos stored in the cloud load over the network, so wait for them before taking the picture
  function waitForImages(root) {
    const pending = Array.from(root.querySelectorAll('img')).map(im =>
      im.complete ? null : new Promise(r => { im.onload = im.onerror = r; }));
    return Promise.race([Promise.all(pending), new Promise(r => setTimeout(r, 20000))]);
  }

  // builds a clean, share-ready version of the tier list: title + date,
  // tiers always fully expanded (ignores collapsed state), only the color
  // badge and photos — no edit inputs, remove buttons or drag handles.
  // The unsorted pool is left out on purpose, this is a snapshot of the
  // finished ranking.
  function buildExportCard(list, cols) {
    // fixed geometry (must match the .export-* CSS)
    const GAP = 2;
    const size = 152;         // photo size is the same for every option...
    cols = cols || 7;         // ...exactly this many photos per row, so more per row = a wider picture
    const rootWidth = 1280 + (cols - 7) * (size + GAP); // 1280px is the width that fits 7 photos

    const root = document.createElement('div');
    root.className = 'export-root';
    root.style.width = rootWidth + 'px';

    const header = document.createElement('div');
    header.className = 'export-header';

    const title = document.createElement('h2');
    title.className = 'export-title';
    title.textContent = list.name;

    const brand = document.createElement('div');
    brand.className = 'export-brand';
    const brandMark = document.createElement('span');
    brandMark.className = 'export-brand-mark';
    brandMark.textContent = 'TL';
    const brandName = document.createElement('span');
    brandName.className = 'export-brand-name';
    brandName.textContent = 'Тир-лист';
    brand.append(brandMark, brandName);

    header.append(title, brand);
    root.appendChild(header);

    const tiersWrap = document.createElement('div');
    tiersWrap.className = 'export-tiers';

    list.tiers.forEach(tier => {
      const row = document.createElement('div');
      row.className = 'export-tier-row';
      row.style.minHeight = Math.max(size + 4, 92) + 'px'; // one row of photos, but tall enough for the big label letter

      const badge = document.createElement('div');
      badge.className = 'export-tier-badge';
      badge.style.background = tier.color;
      badge.style.color = '#000000'; // always black, regardless of tier color
      badge.textContent = tier.label;
      // big letter for short labels, smaller for longer names
      const len = (tier.label || '').length;
      badge.style.fontSize = (len <= 2 ? 72 : len <= 5 ? 44 : len <= 10 ? 28 : 22) + 'px';

      const grid = document.createElement('div');
      grid.className = 'export-tier-grid';
      const imgs = list.images.filter(i => i.tierId === tier.id);
      if (!imgs.length) {
        const empty = document.createElement('span');
        empty.className = 'export-tier-empty';
        empty.textContent = 'пусто';
        grid.appendChild(empty);
      } else {
        imgs.forEach(img => {
          const el = document.createElement('img');
          if (!isLocalData(img.dataUrl)) el.crossOrigin = 'anonymous';
          el.src = img.dataUrl;
          el.className = 'export-card';
          el.style.width = size + 'px';
          el.style.height = size + 'px';
          grid.appendChild(el);
        });
      }

      row.append(badge, grid);
      tiersWrap.appendChild(row);
    });

    root.appendChild(tiersWrap);

    const footer = document.createElement('div');
    footer.className = 'export-footer';
    footer.textContent = 'Тир-лист · ' + new Date().toLocaleDateString('ru-RU');
    root.appendChild(footer);

    return root;
  }


  // ---------- current list name ----------

  currentListNameEl.addEventListener('change', () => {
    state.name = currentListNameEl.value.trim() || state.name;
    currentListNameEl.value = state.name;
    saveState();
    renderListsPanel();
  });

  // ---------- lists panel (save / switch / duplicate / delete) ----------

  function renderListsPanel() {
    listsItemsEl.innerHTML = '';
    app.lists.forEach(list => {
      const item = document.createElement('div');
      item.className = 'list-item' + (list.id === app.activeId ? ' active' : '');

      const name = document.createElement('span');
      name.className = 'list-item-name';
      name.textContent = list.name;

      const count = document.createElement('span');
      count.className = 'list-item-count';
      count.textContent = list.images.length;

      const actions = document.createElement('div');
      actions.className = 'list-item-actions';

      const dupBtn = document.createElement('button');
      dupBtn.className = 'list-item-btn';
      dupBtn.type = 'button';
      dupBtn.title = 'Дублировать';
      dupBtn.textContent = '⧉';
      dupBtn.addEventListener('click', (e) => { e.stopPropagation(); duplicateList(list.id); });

      const delBtn = document.createElement('button');
      delBtn.className = 'list-item-btn danger';
      delBtn.type = 'button';
      delBtn.title = 'Удалить';
      delBtn.textContent = '✕';
      delBtn.addEventListener('click', (e) => { e.stopPropagation(); deleteList(list.id); });

      actions.append(dupBtn, delBtn);
      item.append(name, count, actions);

      item.addEventListener('click', () => switchList(list.id));

      listsItemsEl.appendChild(item);
    });
  }

  function switchList(id) {
    if (id === app.activeId) { closeListsPanel(); return; }
    app.activeId = id;
    state = getActiveList();
    saveState();
    render();
    closeListsPanel();
  }

  function duplicateList(id) {
    const original = app.lists.find(l => l.id === id);
    if (!original) return;
    const copy = JSON.parse(JSON.stringify(original));
    copy.id = genId();
    copy.name = original.name + ' (копия)';
    // give images fresh ids so the two lists don't share references
    copy.images.forEach(img => { img.id = genId(); });
    const idx = app.lists.findIndex(l => l.id === id);
    app.lists.splice(idx + 1, 0, copy);
    app.activeId = copy.id;
    state = getActiveList();
    saveState();
    render();
  }

  function deleteList(id) {
    if (app.lists.length <= 1) {
      alert('Это единственный тир-лист — удалить его нельзя. Можно очистить его через «Очистить всё».');
      return;
    }
    const list = app.lists.find(l => l.id === id);
    if (!list) return;
    if (!confirm('Удалить тир-лист "' + list.name + '" вместе со всеми фото? Это необратимо.')) return;

    app.lists = app.lists.filter(l => l.id !== id);
    if (app.activeId === id) {
      app.activeId = app.lists[0].id;
      state = getActiveList();
    }
    saveState();
    render();
  }

  newListBtn.addEventListener('click', () => {
    const name = prompt('Название нового тир-листа:', 'Тир-лист ' + (app.lists.length + 1));
    if (name === null) return;
    const list = makeList(name.trim() || ('Тир-лист ' + (app.lists.length + 1)));
    app.lists.push(list);
    app.activeId = list.id;
    state = getActiveList();
    saveState();
    render();
    closeListsPanel();
  });

  // ---------- backup: export / import all tier lists as a JSON file ----------
  // localStorage is tied to this exact file's location in the browser, so it
  // won't follow the files if they're moved to a new folder or opened in a
  // different browser — export/import makes the data portable.

  document.getElementById('export-all-btn').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(app, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const stamp = new Date().toISOString().slice(0, 10);
    link.download = 'tier-listy-backup-' + stamp + '.json';
    link.href = url;
    link.click();
    URL.revokeObjectURL(url);
  });

  document.getElementById('import-all-input').addEventListener('change', (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;

    const reader = new FileReader();
    reader.onload = () => {
      let imported;
      try {
        imported = JSON.parse(reader.result);
      } catch (err) {
        alert('Не удалось прочитать файл — это не корректный JSON.');
        return;
      }
      if (!imported || !Array.isArray(imported.lists) || !imported.lists.length) {
        alert('Файл не похож на резервную копию тир-листов.');
        return;
      }

      // give every imported list/image a fresh id so it never collides
      // with what's already here — imported lists are added alongside
      // the current ones, nothing existing gets overwritten
      const importedLists = imported.lists.map(list => {
        const newList = JSON.parse(JSON.stringify(list));
        newList.id = genId();
        newList.images.forEach(img => { img.id = genId(); });
        return newList;
      });

      app.lists.push(...importedLists);
      app.activeId = importedLists[0].id;
      state = getActiveList();
      saveState();
      render();

      alert('Импортировано тир-листов: ' + importedLists.length + '. Они добавлены к уже существующим.');
    };
    reader.onerror = () => alert('Не удалось прочитать файл.');
    reader.readAsText(file);
  });

  function isListsPanelOpen() {
    return listsPanel.classList.contains('open');
  }

  function openListsPanel() {
    renderListsPanel(); // build content first so scrollHeight is accurate
    listsPanel.classList.add('open');
    listsToggleBtn.classList.add('open');
    listsPanel.style.maxHeight = listsPanel.scrollHeight + '600px';
  }

  function closeListsPanel() {
    // if it's already at height 0 there's nothing to animate
    if (!isListsPanelOpen()) { listsPanel.style.maxHeight = '0px'; return; }
    listsPanel.classList.remove('open');
    listsToggleBtn.classList.remove('open');
    listsPanel.style.maxHeight = '0px';
  }

  listsToggleBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (isListsPanelOpen()) closeListsPanel(); else openListsPanel();
  });
  document.addEventListener('click', (e) => {
    if (isListsPanelOpen() && !listsPanel.contains(e.target) && e.target !== listsToggleBtn && !listsToggleBtn.contains(e.target)) {
      closeListsPanel();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeListsPanel();
  });

  // ---------- touch drag & drop (phones / tablets) ----------
  // The browser's built-in drag-and-drop doesn't start from a finger on most
  // mobile browsers, so on touch screens we run our own: press and hold a photo
  // for a moment (or touch a tier's ⠿ handle) and drag it; a copy follows the
  // finger and the page scrolls when you get near the top/bottom edge.

  let touchDrag = null;     // active drag: { kind, id, ghost, sourceEl, x, y, raf }
  let touchPending = null;  // press that may turn into a drag after a short hold
  const LONG_PRESS_MS = 250;

  function moveImageToTier(imageId, tierId) {
    const img = state.images.find(i => i.id === imageId);
    if (!img) return;
    img.tierId = tierId || null;
    saveState();
    render();
  }

  function clearDropMarks() {
    document.querySelectorAll('.drag-over, .drop-before, .drop-after, .tier-drop-target')
      .forEach(el => el.classList.remove('drag-over', 'drop-before', 'drop-after', 'tier-drop-target'));
  }

  function cancelPendingTouch() {
    if (touchPending) { clearTimeout(touchPending.timer); touchPending = null; }
  }

  function resolveTouchTarget(d, x, y) {
    const under = document.elementFromPoint(x, y);
    if (!under) return null;
    if (d.kind === 'tier') {
      const tierEl = under.closest('.tier');
      return tierEl ? { type: 'tier', tierEl, tierId: tierEl.dataset.tierId } : null;
    }
    const card = under.closest('.card');
    if (card && card.dataset.imageId !== d.id) {
      const r = card.getBoundingClientRect();
      return { type: 'card', card, after: x >= r.left + r.width / 2 };
    }
    const zone = under.closest('[data-drop]');
    return zone ? { type: 'zone', zone, tierId: zone.dataset.tierId || null } : null;
  }

  function markTouchTarget(target) {
    clearDropMarks();
    if (!target) return;
    if (target.type === 'card') target.card.classList.add(target.after ? 'drop-after' : 'drop-before');
    else if (target.type === 'zone') target.zone.classList.add('drag-over');
    else if (target.type === 'tier') {
      const header = target.tierEl.querySelector('.tier-header');
      if (header) header.classList.add('tier-drop-target');
    }
  }

  function placeGhost(d) {
    const dx = d.kind === 'image' ? d.w / 2 : 24;
    const dy = d.kind === 'image' ? d.h * 1.1 : d.h * 1.6; // sit above the finger so it stays visible
    d.ghost.style.transform = 'translate(' + (d.x - dx) + 'px,' + (d.y - dy) + 'px)';
  }

  function touchLoop() {
    if (!touchDrag) return;
    const edge = 90, speed = 16, H = window.innerHeight;
    if (touchDrag.y < edge) window.scrollBy(0, -Math.ceil(speed * (edge - touchDrag.y) / edge));
    else if (touchDrag.y > H - edge) window.scrollBy(0, Math.ceil(speed * (touchDrag.y - (H - edge)) / edge));
    markTouchTarget(resolveTouchTarget(touchDrag, touchDrag.x, touchDrag.y));
    touchDrag.raf = requestAnimationFrame(touchLoop);
  }

  function startTouchDrag(kind, id, sourceEl, x, y) {
    const ghost = document.createElement('div');
    ghost.className = 'touch-ghost' + (kind === 'tier' ? ' touch-ghost-tier' : '');
    if (kind === 'image') {
      const r = sourceEl.getBoundingClientRect();
      ghost.style.width = r.width + 'px';
      ghost.style.height = r.height + 'px';
      const im = sourceEl.querySelector('img');
      if (im) ghost.appendChild(im.cloneNode());
      sourceEl.classList.add('dragging');
    } else {
      const tier = state.tiers.find(t => t.id === id);
      ghost.textContent = '⇅ ' + (tier ? tier.label : '');
      ghost.style.background = tier ? tier.color : '#888';
      sourceEl.classList.add('tier-dragging');
    }
    document.body.appendChild(ghost);
    const gr = ghost.getBoundingClientRect();
    touchDrag = { kind, id, ghost, sourceEl, x, y, w: gr.width, h: gr.height, raf: 0 };
    document.body.classList.add('touch-dragging');
    placeGhost(touchDrag);
    if (kind === 'image' && navigator.vibrate) navigator.vibrate(15);
    touchDrag.raf = requestAnimationFrame(touchLoop);
  }

  function endTouchDrag(commit) {
    const d = touchDrag;
    if (!d) return;
    const target = commit ? resolveTouchTarget(d, d.x, d.y) : null;
    touchDrag = null;
    cancelAnimationFrame(d.raf);
    d.ghost.remove();
    d.sourceEl.classList.remove('dragging', 'tier-dragging');
    document.body.classList.remove('touch-dragging');
    clearDropMarks();
    if (!target) return;

    if (d.kind === 'image') {
      if (target.type === 'card') reorderImage(d.id, target.card.dataset.imageId, target.after);
      else if (target.type === 'zone') moveImageToTier(d.id, target.tierId);
    } else if (target.type === 'tier' && target.tierId !== d.id) {
      reorderTier(d.id, target.tierId);
    }
  }

  document.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1 || touchDrag) return;
    const t = e.touches[0];
    const grip = e.target.closest('.tier-grip');
    const card = grip ? null : e.target.closest('.card');
    if (!grip && !card) return;
    if (card && e.target.closest('.card-remove')) return;
    cancelPendingTouch();

    if (grip) { // dedicated handle: start right away
      const tierEl = grip.closest('.tier');
      startTouchDrag('tier', tierEl.dataset.tierId, tierEl, t.clientX, t.clientY);
      return;
    }
    // photos: only after a short hold, so normal swipes still scroll the page
    touchPending = {
      startX: t.clientX, startY: t.clientY, lastX: t.clientX, lastY: t.clientY,
      timer: setTimeout(() => {
        const p = touchPending;
        touchPending = null;
        if (p) startTouchDrag('image', card.dataset.imageId, card, p.lastX, p.lastY);
      }, LONG_PRESS_MS),
    };
  }, { passive: true });

  document.addEventListener('touchmove', (e) => {
    const t = e.touches[0];
    if (!t) return;
    if (touchDrag) {
      e.preventDefault(); // keep the page from scrolling while dragging
      touchDrag.x = t.clientX;
      touchDrag.y = t.clientY;
      placeGhost(touchDrag);
      return;
    }
    if (touchPending) {
      touchPending.lastX = t.clientX;
      touchPending.lastY = t.clientY;
      if (Math.hypot(t.clientX - touchPending.startX, t.clientY - touchPending.startY) > 10) cancelPendingTouch();
    }
  }, { passive: false });

  function onTouchEnd(e) {
    cancelPendingTouch();
    if (touchDrag) {
      if (e.cancelable) e.preventDefault();
      endTouchDrag(e.type === 'touchend');
    }
  }
  document.addEventListener('touchend', onTouchEnd, { passive: false });
  document.addEventListener('touchcancel', onTouchEnd, { passive: false });

  // no "save image / copy" menu popping up on a long press while dragging
  document.addEventListener('contextmenu', (e) => {
    if (touchDrag || touchPending) e.preventDefault();
  });

  // ---------- cloud sync (Supabase) ----------
  // Photos go to Supabase Storage (public bucket), the tier lists themselves
  // (names, tiers, photo links, order) go into one row of the tier_state table.
  // Row-level security makes that row readable/writable only by its owner.

  const SUPABASE_URL = 'https://wnsdpkyghzubsfkjpfbn.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_qtK-wYFvYe_zMZIHpgftvw_2ySvaJbh'; // publishable key: safe to be public
  const BUCKET = 'images';

  let sb = null;          // supabase client, stays null if the library couldn't be loaded
  let session = null;
  let syncTimer = null;
  let syncChain = Promise.resolve();
  let uploadFailures = 0;

  const syncChipEl = document.getElementById('sync-status');
  const logoutBtn = document.getElementById('logout-btn');
  const authOverlay = document.getElementById('auth-overlay');
  const authForm = document.getElementById('auth-form');
  const authEmail = document.getElementById('auth-email');
  const authPassword = document.getElementById('auth-password');
  const authError = document.getElementById('auth-error');
  const authSubmit = document.getElementById('auth-submit');
  const authSkip = document.getElementById('auth-skip');

  function isLocalData(u) { return typeof u === 'string' && u.startsWith('data:'); }

  function isMeaningful(a) {
    return !!a.wallpaper || a.lists.length > 1 || a.lists.some(l => l.images.length > 0);
  }

  function hasPendingMedia() {
    return isLocalData(app.wallpaper) || app.lists.some(l => l.images.some(i => isLocalData(i.dataUrl)));
  }

  function setSyncStatus(text, kind) {
    syncChipEl.textContent = text;
    syncChipEl.className = 'sync-chip' + (kind ? ' ' + kind : '');
  }

  function showAuth() { authOverlay.hidden = false; authEmail.focus(); }
  function hideAuth() { authOverlay.hidden = true; }

  function updateAuthUi() {
    logoutBtn.hidden = !session;
    if (!session) setSyncStatus('☁ Не вошли — нажмите, чтобы войти', 'off');
  }

  function initCloud() {
    if (!window.supabase || !window.supabase.createClient) {
      setSyncStatus('☁ Облако недоступно (нет связи)', 'err');
      return;
    }
    sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
    sb.auth.onAuthStateChange((event, s) => { session = s; });
    sb.auth.getSession().then(({ data }) => {
      session = data.session;
      updateAuthUi();
      if (session) syncNow(); else showAuth();
    });

    document.addEventListener('visibilitychange', () => { if (!document.hidden) syncNow(); });
    window.addEventListener('online', () => syncNow());
  }

  authForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!sb) { authError.textContent = 'Облако недоступно: проверьте интернет и обновите страницу.'; return; }
    authError.textContent = '';
    authSubmit.disabled = true;
    const { data, error } = await sb.auth.signInWithPassword({ email: authEmail.value.trim(), password: authPassword.value });
    authSubmit.disabled = false;
    if (error) {
      authError.textContent = /invalid login/i.test(error.message) ? 'Неверный e-mail или пароль.' : 'Не удалось войти: ' + error.message;
      return;
    }
    session = data.session;
    authPassword.value = '';
    hideAuth();
    updateAuthUi();
    syncNow();
  });

  authSkip.addEventListener('click', () => { hideAuth(); updateAuthUi(); });

  syncChipEl.addEventListener('click', () => {
    if (!session) { if (sb) showAuth(); } else syncNow();
  });

  logoutBtn.addEventListener('click', async () => {
    if (!sb) return;
    await sb.auth.signOut();
    session = null;
    updateAuthUi();
  });

  function scheduleSync(delay) {
    if (!sb || !session) return;
    clearTimeout(syncTimer);
    setSyncStatus('☁ Сохраняю…', 'busy');
    syncTimer = setTimeout(syncNow, delay || 1500);
  }

  function syncNow() {
    clearTimeout(syncTimer);
    syncChain = syncChain.then(doSync).catch(err => {
      console.error('Синхронизация не удалась:', err);
      setSyncStatus('☁ Нет связи — повторю позже', 'err');
    });
    return syncChain;
  }

  async function doSync() {
    if (!sb || !session) return;
    setSyncStatus('☁ Синхронизация…', 'busy');
    const uid = session.user.id;

    const { data: rows, error } = await sb.from('tier_state').select('data').eq('user_id', uid).limit(1);
    if (error) throw error;
    const row = rows && rows[0];
    const cloud = row && row.data && Array.isArray(row.data.lists) && row.data.lists.length ? row.data : null;

    const cloudRev = cloud ? (cloud.rev || 0) : 0;
    const synced = app.syncedRev || 0;
    const dirty = (app.rev || 0) > synced;

    // someone (another device) saved something newer than what we last saw
    if (cloud && cloudRev > synced) {
      const keepLocal = dirty && !confirm(
        'В облаке есть более новая версия тир-листов, а на этом устройстве есть несохранённые изменения.\n\n' +
        'ОК — загрузить версию из облака (локальные изменения будут потеряны).\n' +
        'Отмена — оставить версию с этого устройства (облако будет перезаписано).');
      if (!keepLocal) await adoptCloud(cloud);
    }

    const needsPush = (app.rev || 0) > (app.syncedRev || 0) || hasPendingMedia() || (!cloud && isMeaningful(app));
    if (needsPush) await pushLocal(uid);

    if (uploadFailures > 0) setSyncStatus('☁ Не загружено фото: ' + uploadFailures, 'err');
    else setSyncStatus('☁ Синхронизировано ✓', 'ok');
  }

  // replace this device's data with the cloud version
  async function adoptCloud(cloud) {
    const merged = JSON.parse(JSON.stringify(cloud));

    // keep photos that exist only on this device (not uploaded yet)
    let reattached = false;
    app.lists.forEach(l => {
      const target = merged.lists.find(x => x.id === l.id);
      if (!target) return;
      l.images.filter(i => isLocalData(i.dataUrl)).forEach(i => {
        target.images.push({ ...i, tierId: target.tiers.some(t => t.id === i.tierId) ? i.tierId : null });
        reattached = true;
      });
    });
    if (isLocalData(app.wallpaper)) { merged.wallpaper = app.wallpaper; reattached = true; }

    if (app.activeId && merged.lists.some(l => l.id === app.activeId)) merged.activeId = app.activeId;
    merged.syncedRev = cloud.rev || 0;

    app = merged;
    state = getActiveList();
    if (reattached) touch();
    await persistLocal();
    applyWallpaper(app.wallpaper || null);
    render();
  }

  async function pushLocal(uid) {
    await uploadPendingMedia(uid);
    if (!app.rev) touch();

    const payload = JSON.parse(JSON.stringify(app));
    delete payload.syncedRev;
    // anything not uploaded yet stays on this device only
    payload.lists.forEach(l => { l.images = l.images.filter(i => !isLocalData(i.dataUrl)); });
    if (isLocalData(payload.wallpaper)) payload.wallpaper = null;

    const { error } = await sb.from('tier_state').upsert({ user_id: uid, data: payload, updated_at: new Date().toISOString() });
    if (error) throw error;

    app.syncedRev = payload.rev;
    await persistLocal();
  }

  async function uploadPendingMedia(uid) {
    uploadFailures = 0;
    const pending = [];
    app.lists.forEach(l => l.images.forEach(i => { if (isLocalData(i.dataUrl)) pending.push(i); }));
    const wallpaperPending = isLocalData(app.wallpaper);
    const total = pending.length + (wallpaperPending ? 1 : 0);
    if (!total) return;

    let done = 0;
    for (const img of pending) {
      setSyncStatus('☁ Загружаю фото ' + (++done) + '/' + total + '…', 'busy');
      try {
        img.dataUrl = await uploadDataUrl(uid, img.dataUrl, 1200);
        touch();
        await persistLocal(); // remember progress even if the page is closed mid-way
      } catch (e) {
        console.warn('Не удалось загрузить фото:', e);
        uploadFailures++;
      }
    }
    if (wallpaperPending) {
      setSyncStatus('☁ Загружаю обои…', 'busy');
      try {
        app.wallpaper = await uploadDataUrl(uid, app.wallpaper, 1920);
        touch();
        await persistLocal();
        applyWallpaper(app.wallpaper);
      } catch (e) {
        console.warn('Не удалось загрузить обои:', e);
        uploadFailures++;
      }
    }
  }

  async function uploadDataUrl(uid, dataUrl, maxDim) {
    let blob = await (await fetch(dataUrl)).blob();
    blob = await downscaleToBlob(blob, maxDim, 0.88);
    const ext = blob.type === 'image/webp' ? 'webp' : blob.type === 'image/jpeg' ? 'jpg' : 'png';
    const path = uid + '/' + genId() + '.' + ext;
    const { error } = await sb.storage.from(BUCKET).upload(path, blob, {
      contentType: blob.type || 'image/png',
      cacheControl: '31536000',
      upsert: false,
    });
    if (error) throw error;
    return sb.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
  }

  // ---------- init ----------

  (async function init() {
    app = await loadApp();
    state = getActiveList();
    // data from before cloud sync existed: mark it as "changed on this device"
    // so it gets uploaded on the first login instead of being overwritten
    if (typeof app.rev !== 'number') app.rev = isMeaningful(app) ? Date.now() : 0;
    if (typeof app.syncedRev !== 'number') app.syncedRev = 0;
    await persistLocal(); // (not saveState: that would count as a user change)
    applyWallpaper(app.wallpaper || null);
    render();
    initCloud();
  })();
})();
