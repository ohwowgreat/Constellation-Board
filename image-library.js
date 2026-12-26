// The catalog lives within each room's existing read/write boundary. Full-size
// images stay on board items; this index contains only thumbnails and metadata.
const ImageCatalog = {
  cache: new Map(), migrations: new Map(),
  safeSource(src) { return typeof src === 'string' && /^(data:image\/[a-z0-9.+-]+[;,]|https?:\/\/)/i.test(src); },
  async hash(src) {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(src));
    return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
  },
  async image(src) {
    return new Promise((resolve, reject) => {
      const img = new Image(), timer = setTimeout(() => { img.src = ''; reject(new Error('Image loading timed out.')); }, 10000);
      if (/^https?:/i.test(src)) img.crossOrigin = 'anonymous';
      img.onload = () => { clearTimeout(timer); resolve(img); };
      img.onerror = () => { clearTimeout(timer); reject(new Error('Image could not be loaded.')); };
      img.src = src;
    });
  },
  async record(item) {
    if (!item || item.type !== 'image' || !this.safeSource(item.src)) return null;
    let pending = this.cache.get(item.src);
    if (!pending) {
      pending = (async () => {
        const hash = await this.hash(item.src);
        let width = 0, height = 0, thumbnail = '';
        try {
          const img = await this.image(item.src);
          width = img.naturalWidth; height = img.naturalHeight;
          const scale = Math.min(1, 320 / Math.max(width, height));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(width * scale)); canvas.height = Math.max(1, Math.round(height * scale));
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#1a1a1a'; ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          thumbnail = canvas.toDataURL('image/jpeg', .72);
        } catch (_) { /* A broken or non-CORS image still gets a searchable entry. */ }
        return { hash, width, height, thumbnail };
      })();
      this.cache.set(item.src, pending);
      if (this.cache.size > 150) this.cache.delete(this.cache.keys().next().value);
      pending.catch(() => this.cache.delete(item.src));
    }
    return { ...await pending, label: String(item.label || 'Untitled image').slice(0, 300) };
  },
  async indexBoards(itemsByBoard) {
    const indexed = {}, jobs = [];
    Object.entries(itemsByBoard || {}).forEach(([boardId, items]) => {
      Object.entries(items || {}).forEach(([itemId, item]) => {
        if (item && item.type === 'image') jobs.push({ boardId, itemId, item });
      });
    });
    await this.pool(jobs, async ({ boardId, itemId, item }) => {
      const record = await this.record(item);
      if (record) (indexed[boardId] ||= {})[itemId] = record;
    });
    return indexed;
  },
  async pool(jobs, work, concurrency = 4) {
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, async () => {
      while (next < jobs.length) await work(jobs[next++]);
    }));
  },
  ensureRoom(ref) {
    const key = ref.toString();
    if (this.migrations.has(key)) return this.migrations.get(key);
    const pending = this.migrate(ref).finally(() => this.migrations.delete(key));
    this.migrations.set(key, pending);
    return pending;
  },
  async migrate(ref) {
    // Reading the marker first avoids fetching pixels from already indexed rooms.
    if ((await ref.child('meta/libraryVersion').once('value')).val() === 1) return;
    // A one-time read does not keep RTDB's local cache alive. Without an active
    // listener, the first transaction callback can see null and abort locally,
    // even though the room exists. Pin the snapshot only during this backfill.
    const keepSnapshot = () => {};
    ref.on('value', keepSnapshot, () => {});
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const room = (await ref.once('value')).val();
        if (!room || room.meta?.libraryVersion === 1) return;
        const signature = JSON.stringify(room.items || {});
        const indexed = await this.indexBoards(room.items);
        // Preserve concurrent edits and never resurrect a removed image.
        const result = await ref.transaction(current => {
          if (!current || current.meta?.libraryVersion === 1 || JSON.stringify(current.items || {}) !== signature) return;
          return { ...current, imageLibrary: indexed, meta: { ...(current.meta || {}), libraryVersion: 1 } };
        }, undefined, false);
        if (result.committed) return;
      }
      if ((await ref.child('meta/libraryVersion').once('value')).val() !== 1) throw new Error('This board is changing. Refresh to finish loading its images.');
    } finally {
      ref.off('value', keepSnapshot);
    }
  }
};

const Library = {
  open: false, busy: false, rooms: new Map(), entries: new Map(), selected: new Set(),
  directoryRef: null, directoryCallback: null, directoryError: '', directoryLoading: false,
  generation: 0, renderTimer: null, previewToken: 0, createdRoom: null, fitTarget: null,
  $(id) { return document.getElementById(id); },
  init() {
    this.$('library-btn').addEventListener('click', () => this.setOpen(!this.open));
    this.$('library-close').addEventListener('click', () => this.setOpen(false));
    this.$('library-search').addEventListener('input', () => this.render());
    this.$('library-room').addEventListener('change', () => { this.$('library-board').value = ''; this.render(); });
    this.$('library-board').addEventListener('change', () => this.render());
    this.$('library-refresh').addEventListener('click', () => { this.stop(); this.watch(); });
    this.$('library-clear').addEventListener('click', () => { this.selected.clear(); this.note(''); this.render(); });
    this.$('library-create').addEventListener('click', () => {
      this.$('library-master-error').textContent = '';
      this.$('library-master-help').textContent = `${this.count(this.selected.size)} will be copied into it.`;
      this.syncMaster();
      this.$('library-master').showModal();
      this.$('library-master-name').focus();
    });
    this.$('library-master-shared').addEventListener('change', () => this.syncMaster());
    this.$('library-master-form').addEventListener('submit', e => { e.preventDefault(); this.createMaster(); });
    this.$('library-master-cancel').addEventListener('click', () => this.$('library-master').close());
    this.$('library-master').addEventListener('cancel', e => { if (this.busy) e.preventDefault(); });
    this.$('library-add').addEventListener('click', () => this.openAdd());
    this.$('library-add-search').addEventListener('input', () => this.renderAdd());
    this.$('library-add-cancel').addEventListener('click', () => this.$('library-add-dialog').close());
    this.$('library-add-dialog').addEventListener('cancel', e => { if (this.busy) e.preventDefault(); });
    this.$('library-preview-close').addEventListener('click', () => this.$('library-preview').close());
    this.$('library-preview').addEventListener('close', () => {
      this.previewToken++; this.$('library-preview-image').removeAttribute('src');
    });
    this.$('library-gallery').addEventListener('change', e => {
      const hash = e.target.dataset.select;
      if (!hash) return;
      if (e.target.checked) this.selected.add(hash); else this.selected.delete(hash);
      e.target.closest('.library-image').classList.toggle('selected', e.target.checked);
      this.note('');
      this.renderSelection();
    });
    this.$('library-gallery').addEventListener('click', e => {
      const hash = e.target.closest('[data-preview]')?.dataset.preview;
      if (hash) this.preview(hash);
    });
    // Dragging a picture onto a board in the list adds it there; dragging a selected one brings the whole selection.
    this.$('library-gallery').addEventListener('dragstart', e => {
      const hash = e.target.closest('.library-image')?.dataset.hash;
      if (!hash || this.busy) { e.preventDefault(); return; }
      listDrag = { images: this.selected.has(hash) ? [...this.selected] : [hash] };
      e.dataTransfer.effectAllowed = 'copy'; e.dataTransfer.setData('text/plain', this.count(listDrag.images.length));
      const pic = e.target.closest('.library-image').querySelector('img');
      if (pic.naturalWidth) e.dataTransfer.setDragImage(pic, 20, pic.clientHeight - 20);
    });
    this.$('library-gallery').addEventListener('dragend', finishDrag);
    // The small library under Images: one press puts a picture on the open board.
    this.$('lib-search').addEventListener('input', () => this.renderQuick());
    this.$('lib-all').addEventListener('click', () => { closePops(); this.setOpen(true); });
    this.$('lib-grid').addEventListener('click', e => { const hash = e.target.closest('button')?.dataset.quick; if (hash) this.quickAdd(hash); });
  },
  setOpen(open) {
    if (this.busy || open === this.open) return;
    this.open = open; closePops();
    if (open) this.opener = document.activeElement;
    this.$('image-library').hidden = !open;
    this.$('library-btn').setAttribute('aria-expanded', String(open));
    document.getElementById('canvas').inert = open;
    document.getElementById('toolbar').hidden = open;
    document.body.classList.toggle('library', open);
    syncPanel(); renderTabs();
    if (open) {
      this.note(''); this.watch(); this.render();
      if (matchMedia('(hover: hover)').matches) this.$('library-search').focus(); // on an iPad the keyboard would cover the pictures
    } else {
      this.stop(); fitRoom();
      (this.opener?.offsetParent && this.opener !== document.body ? this.opener : this.$('more-btn')).focus();
    }
  },
  openQuick() { this.$('lib-search').value = ''; this.watch(); this.renderQuick(); },
  renderQuick() {
    if (this.$('lib-pop').hidden) return;
    const query = searchKey(this.$('lib-search').value.trim()), focused = document.activeElement?.dataset.quick;
    const found = [...this.entries.values()].filter(entry => /^data:image\/jpeg[;,]/i.test(entry.thumbnail || '') && (!query || entry.sources.some(source => [source.label, source.room, source.board].some(value => searchKey(value).includes(query)))))
      .sort((a, b) => a.label.localeCompare(b.label) || a.hash.localeCompare(b.hash));
    this.$('lib-grid').replaceChildren(...found.slice(0, 60).map(entry => {
      const btn = make('button'), img = make('img'); btn.dataset.quick = entry.hash; btn.title = entry.label; btn.setAttribute('aria-label', 'Add ' + entry.label);
      img.alt = ''; img.loading = 'lazy'; img.src = entry.thumbnail; btn.append(img); return btn;
    }));
    this.$('lib-msg').textContent = this.directoryError || (found.length > 60 ? `The first 60 of ${found.length} images. Search to find others.` : found.length ? '' : !this.settled() ? 'Loading the images…' : query ? 'No images match.' : 'Images on shared boards appear here.');
    if (focused) this.$('lib-grid').querySelector(`[data-quick="${focused}"]`)?.focus();
  },
  async quickAdd(hash) {
    const to = openKey() + '/' + activeBoardId, entry = this.entries.get(hash);
    closePops(); toast('Adding the image…');
    try {
      const [image] = await this.collect([hash]);
      if (to !== openKey() + '/' + activeBoardId) return; // another board was opened meanwhile
      const w = Math.min(240, 200 / image.ratio);
      makeImageNode(image.src, null, { label: image.label, flipped: image.flipped, w, h: w * image.ratio });
      if (!liveMode) { captureBoard(activeBoardId); saveToStorage(); }
      toast(`${entry.label} added`);
    } catch(error) { toast(friendlyError(error)); }
  },
  // While images are copied, nothing else can be opened.
  setBusy(busy) {
    this.busy = busy;
    ['board-bar', 'boards-panel'].forEach(id => { this.$(id).inert = busy; });
    ['library-close', 'library-master-cancel', 'library-master-submit', 'library-add-cancel', 'library-add-search'].forEach(id => { this.$(id).disabled = busy; });
    this.renderSelection();
  },
  count(n) { return `${n} image${n === 1 ? '' : 's'}`; },
  note(text, open) {
    this.$('library-note').replaceChildren(text);
    if (!open) return;
    const btn = make('button', '', 'Open board'); btn.addEventListener('click', open);
    this.$('library-note').append(btn);
  },
  usable(hashes) { return hashes.length > 0 && hashes.every(hash => this.entries.has(hash)); },
  watch() {
    if (this.directoryRef || !Live.available()) return;
    Live.init();
    this.directoryLoading = true; this.directoryError = '';
    const generation = ++this.generation;
    this.directoryRef = Live.db.ref('directory');
    this.directoryCallback = snapshot => {
      if (generation !== this.generation) return;
      this.directoryLoading = false; this.directoryError = '';
      const present = new Set();
      snapshot.forEach(child => {
        if (!/^[A-Z0-9]{4,12}$/.test(child.key)) return;
        const info = child.val() || {}; present.add(child.key);
        const state = this.rooms.get(child.key);
        if (state) Object.assign(state, { name: info.name || 'Untitled board', names: info.names || '' });
        else this.watchRoom(child.key, info.name || 'Untitled board', info.names || '', generation);
      });
      this.rooms.forEach((state, code) => { if (!present.has(code)) { this.detachRoom(state); this.rooms.delete(code); } });
      this.rebuild();
    };
    this.directoryRef.on('value', this.directoryCallback, error => {
      if (generation !== this.generation) return;
      this.directoryLoading = false; this.directoryError = friendlyError(error); this.render(); this.renderQuick();
    });
  },
  async watchRoom(code, name, names, generation) {
    const ref = Live.db.ref('rooms/' + code);
    const state = { code, name, names, ref, boards: {}, index: {}, ready: false, error: '', listeners: [] };
    this.rooms.set(code, state);
    try {
      await ImageCatalog.ensureRoom(ref);
      if (generation !== this.generation || this.rooms.get(code) !== state) return;
      let boardsLoaded = false, indexLoaded = false;
      const watch = (path, assign) => {
        const childRef = ref.child(path);
        const callback = snapshot => {
          if (generation !== this.generation) return;
          assign(snapshot.val() || {});
          state.ready = boardsLoaded && indexLoaded && !state.error; this.rebuild();
        };
        state.listeners.push({ ref: childRef, callback });
        childRef.on('value', callback, error => {
          if (generation !== this.generation) return;
          state.error = friendlyError(error); state.ready = false; this.rebuild();
        });
      };
      watch('boards', value => { state.boards = value; boardsLoaded = true; });
      watch('imageLibrary', value => { state.index = value; indexLoaded = true; });
    } catch(error) {
      if (generation !== this.generation) return;
      state.error = friendlyError(error); this.rebuild();
    }
  },
  detachRoom(state) { state.listeners.forEach(({ ref, callback }) => ref.off('value', callback)); },
  stop() {
    this.generation++; clearTimeout(this.renderTimer);
    if (this.directoryRef) this.directoryRef.off('value', this.directoryCallback);
    this.directoryRef = null; this.directoryCallback = null;
    this.rooms.forEach(state => this.detachRoom(state)); this.rooms.clear();
  },
  rebuild() {
    const entries = new Map();
    this.rooms.forEach(state => {
      if (!state.ready) return;
      Object.entries(state.index).forEach(([boardId, items]) => {
        if (!state.boards[boardId]) return;
        Object.entries(items || {}).forEach(([itemId, record]) => {
          if (!record || !/^[a-f0-9]{64}$/.test(record.hash)) return;
          let entry = entries.get(record.hash);
          if (!entry) { entry = { ...record, label: String(record.label || '').trim() || 'Untitled image', sources: [] }; entries.set(record.hash, entry); }
          entry.sources.push({ code: state.code, room: this.roomName(state), boardId, board: state.boards[boardId].name || 'Board', pages: Object.keys(state.boards).length, itemId, label: record.label || 'Untitled image' });
        });
      });
    });
    this.entries = entries;
    // Loading is incremental: wait for every room before pruning a selection.
    if (this.complete()) this.selected.forEach(hash => { if (!entries.has(hash)) this.selected.delete(hash); });
    clearTimeout(this.renderTimer); this.renderTimer = setTimeout(() => { this.render(); this.renderQuick(); }, 60);
  },
  // Many boards share a name, so the people on it are always part of it.
  roomName(room) { return room.names && room.names !== room.name ? `${room.name} (${room.names})` : room.name; },
  complete() { return !this.directoryLoading && !this.directoryError && [...this.rooms.values()].every(room => room.ready); },
  settled() { return !this.directoryLoading && !this.directoryError && [...this.rooms.values()].every(room => room.ready || room.error); },
  optionList(select, options, placeholder) {
    const previous = select.value;
    select.replaceChildren(new Option(placeholder, ''), ...options.map(([value, label]) => new Option(label, value)));
    if (options.some(([value]) => value === previous)) select.value = previous;
  },
  render() {
    if (!this.open) return;
    const focused = document.activeElement?.dataset;
    const focusHash = focused?.select || focused?.preview, focusType = focused?.select ? 'select' : 'preview';
    const roomSelect = this.$('library-room'), boardSelect = this.$('library-board');
    this.optionList(roomSelect, [...this.rooms.values()].sort((a, b) => a.name.localeCompare(b.name)).map(room => [room.code, this.roomName(room) + (room.names ? '' : ', ' + room.code)]), 'All shared boards');
    const boardOptions = [];
    this.rooms.forEach(room => {
      if (roomSelect.value && roomSelect.value !== room.code) return;
      Object.entries(room.boards).forEach(([id, board]) => boardOptions.push([room.code + '/' + id, roomSelect.value ? board.name || 'Board' : this.roomName(room) + ' / ' + (board.name || 'Board')]));
    });
    this.optionList(boardSelect, boardOptions, 'All pages');
    const search = this.$('library-search').value.trim().toLocaleLowerCase();
    const visible = [...this.entries.values()].filter(entry => entry.sources.some(source =>
      (!roomSelect.value || source.code === roomSelect.value) &&
      (!boardSelect.value || source.code + '/' + source.boardId === boardSelect.value) &&
      (!search || [source.label, source.room, source.board].some(value => value.toLocaleLowerCase().includes(search)))
    ));
    visible.sort((a, b) => a.label.localeCompare(b.label) || a.hash.localeCompare(b.hash));
    const pending = [...this.rooms.values()].filter(room => !room.ready && !room.error).length;
    const failures = [...this.rooms.values()].filter(room => room.error);
    const status = this.$('library-status');
    if (!Live.configured()) status.textContent = 'Set up sharing under Join with a code to use the image library.';
    else if (!Live.available()) status.textContent = 'Live sharing could not load. Check your connection and reload the page.';
    else if (this.directoryError) status.textContent = this.directoryError + ' Use Refresh to try again.';
    else if (this.directoryLoading) status.textContent = 'Loading shared boards…';
    else {
      status.textContent = `${visible.length} of ${this.entries.size} images · ${this.rooms.size} shared board${this.rooms.size === 1 ? '' : 's'}`;
      if (pending) status.textContent += `. Loading ${pending} more…`;
      if (failures.length) status.textContent += `. Could not load: ${failures.map(room => room.name).join(', ')}. Use Refresh to try again.`;
    }
    this.$('library-gallery').setAttribute('aria-busy', String(this.directoryLoading || pending > 0));
    const grid = document.createElement('div'); grid.className = 'library-grid';
    visible.forEach(entry => grid.appendChild(this.card(entry)));
    if (!visible.length) {
      const empty = document.createElement('div'); empty.className = 'library-empty';
      const title = document.createElement('h3'), copy = document.createElement('p');
      title.textContent = pending || this.directoryLoading ? 'Gathering images…' : failures.length || this.directoryError ? 'Images could not load' : this.entries.size ? 'No matching images' : 'No shared images yet';
      copy.textContent = pending ? 'Older boards may take a moment to load the first time.' : failures.length || this.directoryError ? 'Use Refresh to try again. Your images remain on their boards.' : this.entries.size ? 'Try another board, page, or search.' : 'Add images to a shared board. They will appear here while they remain on it.';
      empty.append(title, copy); grid.appendChild(empty);
    }
    this.$('library-gallery').replaceChildren(grid); this.renderSelection();
    if (focusHash) this.$('library-gallery').querySelector(`[data-${focusType}="${focusHash}"]`)?.focus();
  },
  card(entry) {
    const article = document.createElement('article'); article.className = 'library-image' + (this.selected.has(entry.hash) ? ' selected' : '');
    article.dataset.hash = entry.hash; article.draggable = true;
    const preview = document.createElement('button'); preview.className = 'library-thumb'; preview.dataset.preview = entry.hash;
    preview.setAttribute('aria-label', 'Preview ' + entry.label);
    const img = document.createElement('img'); img.alt = ''; img.loading = 'lazy';
    if (/^data:image\/jpeg[;,]/i.test(entry.thumbnail || '')) img.src = entry.thumbnail; else preview.classList.add('broken');
    img.addEventListener('error', () => preview.classList.add('broken'));
    const unavailable = document.createElement('span'); unavailable.className = 'library-unavailable'; unavailable.textContent = 'Preview unavailable';
    preview.append(img, unavailable);
    const title = document.createElement('div'); title.className = 'library-image-title';
    const label = document.createElement('label'), check = document.createElement('input'), name = document.createElement('span');
    check.type = 'checkbox'; check.dataset.select = entry.hash; check.checked = this.selected.has(entry.hash); name.textContent = entry.label;
    label.append(check, name); title.appendChild(label);
    const sources = document.createElement('p'); sources.className = 'library-sources'; sources.textContent = 'On ' + this.sourceNames(entry).join(', ');
    article.append(preview, title, sources); return article;
  },
  sourceNames(entry) { return [...new Set(entry.sources.map(source => source.pages > 1 ? source.room + ' / ' + source.board : source.room))]; },
  renderSelection() {
    this.$('library-selected').textContent = `${this.selected.size} selected`;
    this.$('library-clear').disabled = !this.selected.size || this.busy;
    const usable = this.usable([...this.selected]);
    this.$('library-add').disabled = this.busy || !usable;
    this.$('library-create').disabled = this.busy || !(usable || this.createdRoom);
  },
  async resolve(entry) {
    if (!entry) throw new Error('This image is no longer on a shared board. Refresh the library.');
    for (const source of entry.sources) {
      const item = (await Live.db.ref(`rooms/${source.code}/items/${source.boardId}/${source.itemId}`).once('value')).val();
      if (item?.type === 'image' && ImageCatalog.safeSource(item.src) && await ImageCatalog.hash(item.src) === entry.hash) return item;
    }
    throw new Error('A selected image was removed from its board. Refresh the library and update your selection.');
  },
  async preview(hash) {
    const entry = this.entries.get(hash); if (!entry) return;
    const token = ++this.previewToken, image = this.$('library-preview-image'), status = this.$('library-preview-status');
    this.$('library-preview-title').textContent = entry.label;
    this.$('library-preview-sources').textContent = 'On ' + this.sourceNames(entry).join(', ');
    image.hidden = true; image.removeAttribute('src'); status.textContent = 'Loading image…';
    this.$('library-preview').showModal();
    try {
      const item = await this.resolve(entry);
      if (token !== this.previewToken) return;
      image.onload = () => { if (token === this.previewToken) { status.textContent = ''; image.hidden = false; } };
      image.onerror = () => { if (token === this.previewToken) status.textContent = 'This image could not load. Close the preview and try again.'; };
      image.alt = entry.label; image.src = item.src;
    } catch(error) { if (token === this.previewToken) status.textContent = error.message; }
  },
  // The full images behind some catalog entries, ready to be placed on a board.
  async collect(hashes) {
    const entries = hashes.map(hash => this.entries.get(hash)), images = new Array(hashes.length);
    await ImageCatalog.pool(entries.map((entry, i) => ({ entry, i })), async ({ entry, i }) => {
      const item = await this.resolve(entry);
      images[i] = { src: item.src, label: String(item.label || '').trim(), flipped: !!item.flipped,
        ratio: entry.width > 0 && entry.height > 0 ? entry.height / entry.width : (item.h || 180) / (item.w || 240) };
    });
    return images;
  },
  // New items in a grid under what is already on the board.
  arrange(images, existing) {
    const there = existing.filter(i => i && Number.isFinite(i.x) && Number.isFinite(i.y)), columns = Math.min(5, Math.ceil(Math.sqrt(images.length)));
    const left = there.length ? Math.min(...there.map(i => i.x)) : 50, top = there.length ? Math.max(...there.map(i => i.y + (i.h || 40))) + 80 : 50;
    const z = Math.max(0, ...there.map(i => i.z || 0));
    return images.map(({ src, label, flipped, ratio }, i) => {
      const w = Math.min(240, 200 / ratio), h = w * ratio;
      return { id: uid(), type: 'image', src, label, flipped, x: left + (i % columns) * 280 + (240 - w) / 2, y: top + Math.floor(i / columns) * 260, w, h, z: z + i + 1 };
    });
  },

  // ── adding to a board that exists ──
  // `to` is { key: entry key, page: id of a page of a shared board, if one was chosen }.
  async addTo(to, hashes) {
    if (this.busy) return;
    const entry = entries().find(e => e.key === to.key);
    if (!entry) throw new Error('This board is no longer in the list.');
    if (!this.usable(hashes)) throw new Error('Some of these images are no longer available. Refresh the library.');
    this.setBusy(true); this.note(`Adding ${this.count(hashes.length)}…`);
    try {
      const images = await this.collect(hashes);
      const page = entry.code ? await this.addShared(entry.code, to.page, images) : this.addPrivate(entry.board.id, images);
      hashes.forEach(hash => this.selected.delete(hash));
      this.setBusy(false); this.render();
      this.note(`${this.count(hashes.length)} added to ${entry.name}. `, () => this.openAt(entry, page));
    } catch(error) { this.note(''); throw error; }
    finally { if (this.busy) this.setBusy(false); }
  },
  addPrivate(id, images) {
    const here = !liveMode && activeBoardId === id;
    if (here) captureBoard(id);
    const board = privateBoards().find(b => b.id === id);
    if (!board) throw new Error('This board has been deleted.');
    const added = this.arrange(images, board.items || []);
    board.items = [...(board.items || []), ...added];
    if (here) { added.forEach(restoreItem); updateCount(); }
    saveToStorage();
  },
  // Written straight to the board, without joining it. Only the places of its images are read, never the images.
  async addShared(code, page, images) {
    Live.init();
    const room = Live.db.ref('rooms/' + code), read = async path => (await room.child(path).once('value')).val();
    await ImageCatalog.ensureRoom(room);
    const pages = await read('boards') || {};
    if (!page) page = liveMode && Live.code === code ? activeBoardId : Object.keys(pages).sort((a, b) => (pages[a].order || 0) - (pages[b].order || 0))[0];
    if (!pages[page]) throw new Error('This board is no longer there.');
    const ids = Object.keys(await read('imageLibrary/' + page) || {}), existing = new Array(ids.length);
    await ImageCatalog.pool(ids.map((id, i) => ({ id, i })), async ({ id, i }) => {
      const [x, y, h, z] = await Promise.all(['x', 'y', 'h', 'z'].map(k => read(`items/${page}/${id}/${k}`)));
      existing[i] = { x, y, h, z };
    }, 8);
    const open = liveMode && Live.code === code && activeBoardId === page; // on screen, its text boxes are known too
    const added = Object.fromEntries(this.arrange(images, open ? serializeNodes() : existing).map(item => [item.id, item]));
    const index = (await ImageCatalog.indexBoards({ [page]: added }))[page] || {}, updates = {};
    Object.keys(added).forEach(id => { updates[`items/${page}/${id}`] = added[id]; updates[`imageLibrary/${page}/${id}`] = index[id] || null; });
    await room.update(updates);
    if (Shared.list.some(s => s.code === code)) Live.writeDirectory(code, { updatedAt: Live.now() });
    return page;
  },
  async openAt(entry, page) {
    if (page && liveMode && Live.code === entry.code) { this.setOpen(false); switchBoard(page); showWhole(); return; }
    if (!page) { openEntry(entry.key); return; }
    if (Live.pushTimers.size) await Live.settled();
    try { await Live.join(entry.code, page); } catch(error) { this.note(friendlyError(error)); }
  },
  async dropOn(to, hashes) {
    try { await this.addTo(to, hashes); } catch(error) { this.note(friendlyError(error)); }
  },
  openAdd() {
    this.$('library-add-title').textContent = `Add ${this.count(this.selected.size)} to a board`;
    this.$('library-add-search').value = ''; this.$('library-add-status').textContent = '';
    this.renderAdd(); this.$('library-add-dialog').showModal(); this.$('library-add-list').scrollTop = 0;
  },
  // Every board in the order of the list beside it. The pages of a shared board are offered one by one.
  renderAdd() {
    const all = entries(), query = searchKey(this.$('library-add-search').value.trim());
    const groups = [['Pinned', 'pinned'], ...folders.map(f => [f.name, f.id]), ['My boards', 'mine'], ['Shared', 'shared']];
    const shown = groups.map(([title, where]) => {
      const rows = shownIn(where, all).filter(e => !query || [title, e.name, e.names, e.code].some(v => v && searchKey(v).includes(query))).flatMap(e => {
        const pages = Object.entries((e.code && this.rooms.get(e.code)?.boards) || {}).sort((a, b) => (a[1].order || 0) - (b[1].order || 0));
        return pages.length > 1 ? pages.map(([page, p]) => this.addRow(e, title, page, p.name || 'Board')) : [this.addRow(e, title)];
      });
      if (!rows.length) return null;
      const folder = folders.find(f => f.id === where), el = make('section'), head = make('h3');
      if (folder) el.className = 'is-folder';
      head.append(icon({ pinned: 'pin', mine: 'lock', shared: 'people' }[where] || 'folder'), title); el.append(head, ...rows); return el;
    }).filter(Boolean);
    this.$('library-add-list').replaceChildren(...(shown.length ? shown : [make('p', '', 'No boards match.')]));
  },
  addRow(entry, group, page, pageName) {
    const btn = make('button'), text = make('span'), name = make('span', 'row-name', pageName ? entry.name + ' / ' + pageName : entry.name);
    const people = entry.names && entry.names !== entry.name; // as in the list: who made it leads, and a name that repeats its folder is only read aloud
    if (people) text.append(make('span', 'row-lead', entry.names + ' '));
    name.classList.add(!people ? 'row-lead' : !pageName && sameTitle(entry.name, group) ? 'sr' : 'row-sub');
    text.append(name);
    btn.append(text); if (entry.code) btn.append(make('span', 'library-add-kind', 'Shared'));
    btn.addEventListener('click', async () => {
      if (this.busy) return;
      const status = this.$('library-add-status'); status.textContent = 'Adding…'; this.$('library-add-list').inert = true;
      try { await this.addTo({ key: entry.key, page }, [...this.selected]); this.$('library-add-dialog').close(); }
      catch(error) { status.textContent = friendlyError(error); }
      finally { this.$('library-add-list').inert = false; }
    });
    return btn;
  },

  // ── a new board from the selection ──
  syncMaster() {
    const box = this.$('library-master-shared');
    if (!Live.available()) box.checked = false;
    box.disabled = !Live.available() || !!this.createdRoom;
    this.$('library-master-people').hidden = !box.checked;
    this.$('library-master-submit').textContent = this.createdRoom ? 'Open saved board' : 'Create board';
  },
  async createMaster() {
    if (this.busy) return;
    const name = cleanName(this.$('library-master-name').value, 80), shared = this.$('library-master-shared').checked;
    if (!name) { this.$('library-master-error').textContent = 'Give the board a name.'; return; }
    if (!this.createdRoom && !this.usable([...this.selected])) {
      this.$('library-master-error').textContent = 'Some selected images are unavailable. Refresh the library or update your selection.'; return;
    }
    this.$('library-master-error').textContent = ''; this.setBusy(true);
    this.$('library-master-submit').textContent = 'Creating board…';
    const done = () => { this.selected.clear(); this.$('library-master').close(); this.setBusy(false); this.setOpen(false); };
    try {
      if (!this.createdRoom) {
        const board = defaultBoard(name);
        board.items = this.arrange(await this.collect([...this.selected]), []);
        if (!shared) {
          if (Live.pushTimers.size) await Live.settled();
          privateBoards().push(board); closedSections.delete('mine');
          done(); openPrivate(board.id); renderTabs(); saveToStorage();
          return;
        }
        const code = await Live.create(board, { name, names: cleanName(this.$('library-master-names').value, 120) }, false);
        this.createdRoom = { code, boardId: board.id, count: board.items.length };
      }
      this.fitTarget = this.createdRoom;
      await Live.join(this.createdRoom.code, this.createdRoom.boardId);
      this.createdRoom = null; done();
      this.fitCreatedBoard();
    } catch(error) {
      this.$('library-master-error').textContent = this.createdRoom
        ? `Your board was saved (${this.createdRoom.code}), but could not open. Try again to open it. ${friendlyError(error)}`
        : friendlyError(error);
    } finally {
      if (this.busy) this.setBusy(false);
      this.syncMaster();
    }
  },
  fitCreatedBoard() {
    if (this.fitTarget && liveMode && Live.code === this.fitTarget.code && activeBoardId === this.fitTarget.boardId && nodes.length >= this.fitTarget.count) {
      this.fitTarget = null; requestAnimationFrame(zoomToFit);
    }
  }
};
