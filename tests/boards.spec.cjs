const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Private and shared boards: storage, text cleaning, layering, bounds, pins and folders, opening and sharing,
// Contents, full screen, fingers. Most cases start with a board open and the list beside it; `contents: true` starts in Contents.
// Run: node tests/boards.spec.cjs   (serves the project itself; set TEST_BASE_URL to test another server,
// CHROMIUM_PATH if Chromium is not at /usr/bin/chromium, ONLY="part of a name" to run some cases)
// Each case has its own browser context, so they run side by side.
let base = process.env.TEST_BASE_URL;
const http = require('node:http');
const root = path.resolve(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const server = http.createServer((req, res) => {
  const name = new URL(req.url, 'http://localhost').pathname.slice(1) || 'index.html';
  if (!['index.html', 'firebase-config.js', 'image-library.js', 'image-library.css'].includes(name)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(name)] }); res.end(fs.readFileSync(path.join(root, name)));
});
const mock = fs.readFileSync(path.join(__dirname, 'firebase-mock.js'), 'utf8');
const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=';
const KEY = 'imagecanvas_boards_v1';
const img = (id, x, y, z, more) => ({ id, type: 'image', src: PIXEL, label: id, x, y, w: 200, h: 150, z, ...more });
const board = (id, name, items = [], more) => ({ id, name, bg: '#141414', panX: 0, panY: 0, items, ...more });

let browser;
async function open({ boards, rooms = {}, directory = {}, url, init, contents = false, touch = false, viewport = { width: 1280, height: 800 } } = {}) {
  const context = await browser.newContext({ viewport, acceptDownloads: true, hasTouch: touch });
  await context.addInitScript(({ key, boards, rooms, directory }) => {
    window.__firebaseSeed = { directory, rooms };
    if (boards && !localStorage.getItem('seeded')) { localStorage.setItem(key, JSON.stringify(boards)); localStorage.setItem('seeded', '1'); }
  }, { key: KEY, boards, rooms, directory });
  if (init) await context.addInitScript(init);
  await context.route('**/*', route => {
    const url = route.request().url();
    if (url.startsWith(base)) return route.continue();
    if (url.startsWith('https://www.gstatic.com/firebasejs/')) return route.fulfill({ contentType: 'application/javascript', body: url.includes('firebase-app-compat') ? mock : '' });
    if (url.startsWith('https://cdnjs.cloudflare.com/')) return route.fulfill({ contentType: 'application/javascript', body: '' });
    return route.abort();
  });
  const errors = [], dialogs = [];
  const newPage = async (url = base) => {
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror', e => errors.push(e.message));
    page.on('dialog', d => { dialogs.push(d.message()); d.accept(); });
    await page.goto(url);
    await ready(page); await listed(page); if (!contents) await beside(page);
    return page;
  };
  return { context, page: await newPage(url), newPage, errors, dialogs };
}
const ready = page => page.waitForFunction(() => Store.mode !== 'loading' && !document.getElementById('stage').inert);
const settled = page => page.waitForFunction(() => !Store.running && !Store.next);
const listed = async page => { await page.waitForFunction(() => Shared.state !== 'loading'); await page.waitForTimeout(100); }; // the shared list arrives after the page
const reload = async page => { await settled(page); await page.reload(); await ready(page); await listed(page); await beside(page); };
const layout = page => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('.board-group')].map(g =>
  [g.querySelector('.folder-name')?.textContent || g.querySelector('.board-group-head').textContent, [...g.querySelectorAll('.board-tab:not(.page) .row-name')].map(n => n.textContent)])));
// The open board with the list beside it, at 100% and wherever it was saved.
const beside = page => page.evaluate(() => { sideOpen = true; if (view === 'find') setView('board'); else setBoardsOpen(true); });
const action = async (page, button) => { await page.locator('#more-btn').click(); await page.locator(button).click(); };
const database = page => page.evaluate(() => __firebaseData());
const text = page => page.evaluate(() => { // everything a person can read, tooltips and placeholders included
  const attrs = [...document.querySelectorAll('[title],[placeholder],[aria-label]')].map(e => [e.title, e.placeholder, e.getAttribute('aria-label')].join(' '));
  const body = document.body.cloneNode(true); body.querySelectorAll('script,style').forEach(e => e.remove());
  return body.textContent + ' ' + attrs.join(' ');
});
const menu = async (page, focusKey, item) => {
  await page.locator(`[data-focus="${focusKey}"]`).click();
  await page.locator('#board-menu').getByRole('menuitem', { name: item, exact: true }).click();
};
const nameIt = async (page, name) => {
  await page.locator('#modal-overlay.open').waitFor();
  await page.locator('#modal-input').fill(name); await page.locator('#modal-confirm').click();
};

// Shared boards exactly as the version with "rooms" stored them.
const LEGACY = () => ({
  directory: { ROOMAA: { name: 'Ruins and memory', names: 'Ayşe, Bora', createdAt: 1, updatedAt: 2000 }, ROOMBB: { name: 'Gesture', names: 'Can', createdAt: 1, updatedAt: 1000 } },
  rooms: {
    ROOMAA: { meta: { name: 'Ruins and memory', names: 'Ayşe, Bora', createdAt: 1, libraryVersion: 1 }, boards: { r1: { name: 'Plate one', bg: '#141414', order: 1 }, r2: { name: 'Plate two', bg: '#ffffff', order: 2 } }, items: { r1: { p: img('p', 0, 0, 1) }, r2: { q: img('q', 0, 0, 1), s: img('s', 90, 90, 2) } } },
    ROOMBB: { meta: { name: 'Gesture', names: 'Can', createdAt: 1, libraryVersion: 1 }, boards: { g: { name: 'Gesture', bg: '#141414', order: 1 } }, items: { g: { h: img('h', 0, 0, 1) } } },
    OLD234: { meta: { createdAt: 1, libraryVersion: 1 }, boards: { o: { name: 'Board 1', bg: '#141414', order: 1 } }, items: { o: { t: img('t', 0, 0, 1) } } }
  }
});

const cases = {
  async 'old localStorage boards move to IndexedDB and stay there'() {
    const old = [board('a', 'First', [img('one', 10, 10, 1)], { bg: 'rgb(255, 255, 255)' }), { id: 'b', name: 'Scrolled', bg: '#f5f0e8', scrollX: 120, scrollY: 40, items: [img('two', 0, 0, 1)] }];
    const { page, errors } = await open({ boards: old });
    assert.equal(await page.evaluate(() => Store.mode), 'idb');
    assert.equal(await page.evaluate(() => canvas.classList.contains('light-bg')), true, 'a light board saved as rgb() is still treated as light');
    await page.evaluate(() => switchBoard('b'));
    assert.deepEqual(await page.evaluate(() => [panX, panY]), [-120, -40]);
    await settled(page);
    assert.deepEqual(await page.evaluate(key => JSON.parse(localStorage.getItem(key)), KEY), old, 'the old copy is left alone');
    await page.evaluate(key => localStorage.setItem(key, '[]'), KEY);
    await reload(page);
    assert.deepEqual(await page.evaluate(() => boards.map(b => b.name)), ['First', 'Scrolled']);
    assert.equal(await page.evaluate(() => activeBoardId), 'b', 'the last open board reopens');
    assert.equal(await page.evaluate(() => canvas.classList.contains('light-bg')), true);
    await page.evaluate(() => { captureBoard('b'); restoreBoard(boards[1]); });
    assert.equal(await page.evaluate(() => boards[1].bg), '#f5f0e8', 'backgrounds are stored as hex');
    assert.deepEqual(errors, []);
  },

  async 'boards far larger than localStorage survive a reload'() {
    const { page, errors } = await open();
    await page.evaluate(src => {
      const big = src + 'A'.repeat(400000);
      boards[0].items = []; captureBoard(activeBoardId);
      for (let b = 0; b < 3; b++) boards.push({ ...defaultBoard('Big ' + b), id: 'big' + b, items: Array.from({ length: 15 }, (_, i) => ({ id: b + '-' + i, type: 'image', src: big + b + i, label: '', x: 0, y: 0, w: 50, h: 50, z: i })) });
      saveToStorage();
    }, PIXEL);
    await reload(page);
    assert.deepEqual(await page.evaluate(() => boards.map(b => b.items.length)), [0, 15, 15, 15]);
    assert.ok(await page.evaluate(() => boards[3].items[14].src.length) > 400000);
    assert.equal(await page.locator('#notice').isHidden(), true);
    assert.deepEqual(errors, []);
  },

  async 'an edit made just before a reload is kept'() {
    const { page } = await open();
    await page.locator('#text-btn').click();
    await page.locator('.text-content').fill('last words');
    await page.waitForTimeout(700);
    await page.reload(); await ready(page);
    assert.equal(await page.locator('.text-content').textContent(), 'last words');
  },

  async 'a failed save is announced and can be retried'() {
    const { page } = await open();
    await page.evaluate(() => { window.realWrite = Store.write; Store.write = async () => { throw new DOMException('full', 'QuotaExceededError'); }; makeTextNode({ html: 'keep me' }); });
    await page.locator('#notice').waitFor();
    assert.match(await page.locator('#notice-text').textContent(), /run out of space.*Export your boards/);
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export All' }).first().click();
    assert.equal(JSON.parse(fs.readFileSync(await (await download).path(), 'utf8')).boards[0].items[0].html, 'keep me', 'export still works');
    await page.waitForTimeout(250); await settled(page); // saves already on their way fail too
    await page.evaluate(() => { clearTimeout(localSaveTimer); Store.write = realWrite; }); // else the next automatic save clears the notice before the click
    await page.getByRole('button', { name: 'Try again' }).click();
    await page.locator('#notice').waitFor({ state: 'hidden' });
    await reload(page);
    assert.equal(await page.locator('.text-content').textContent(), 'keep me');
  },

  async 'without IndexedDB the app falls back, but never shows old boards as current'() {
    const broken = () => { if (localStorage.getItem('break-idb')) indexedDB.open = () => { throw new Error('blocked'); }; };
    const fresh = await open({ boards: [board('a', 'Kept')], init: 'localStorage.setItem("break-idb","1");(' + broken + ')()' });
    assert.equal(await fresh.page.evaluate(() => Store.mode), 'local');
    await fresh.page.evaluate(() => { folders.push({ id: 'f', name: 'Folder' }); moveEntry('b:a', 'f'); });
    await reload(fresh.page);
    assert.deepEqual(await layout(fresh.page), { Folder: ['Kept'], 'My boards': [], Shared: [] });
    const moved = await open({ boards: [board('a', 'Old name')], init: '(' + broken + ')()' });
    await moved.page.evaluate(() => { boards[0].name = 'New name'; saveToStorage(); });
    await settled(moved.page);
    await moved.page.evaluate(() => localStorage.setItem('break-idb', '1'));
    await moved.page.reload(); await ready(moved.page);
    assert.equal(await moved.page.evaluate(() => Store.mode), 'blocked');
    assert.match(await moved.page.locator('#notice-text').textContent(), /could not be opened/);
    await moved.page.evaluate(() => { makeTextNode({ html: 'x' }); localStorage.removeItem('break-idb'); });
    await reload(moved.page);
    assert.deepEqual(await moved.page.evaluate(() => boards.map(b => [b.name, b.items.length])), [['New name', 0]], 'nothing was overwritten');
  },

  async 'a script that fails to load is explained and harms nothing'() {
    const { context, page } = await open({ boards: [board('a', 'Safe', [img('one', 10, 10, 1), img('two', 50, 50, 2)])] });
    await settled(page);
    const block = route => route.abort();
    await context.route('**/image-library.js*', block);
    await page.reload();
    await page.locator('#notice').waitFor();
    assert.match(await page.locator('#notice-text').textContent(), /did not load.*They are safe/);
    await page.evaluate(() => { window.dispatchEvent(new Event('pagehide')); });
    await context.unroute('**/image-library.js*', block);
    await page.getByRole('button', { name: 'Reload' }).click();
    await page.waitForFunction(() => typeof nodes !== 'undefined' && nodes.length === 2);
  },

  async 'two tabs share boards without overwriting each other'() {
    const { page, newPage } = await open({ boards: [board('a', 'Common'), board('b', 'Other')] });
    await settled(page);
    const second = await newPage();
    await second.evaluate(() => { addBoard(); boards.find(b => b.id === activeBoardId).name = 'From tab two'; saveToStorage(); });
    await settled(second);
    await page.bringToFront();
    await page.waitForFunction(() => boards.length === 3);
    await page.evaluate(() => togglePin('b:a')); await settled(page);
    await second.close(); await reload(page);
    assert.deepEqual(await layout(page), { Pinned: ['Common'], 'My boards': ['Other', 'From tab two'], Shared: [] });
  },

  async 'text keeps formatting and loses anything that can run'() {
    const { page, errors } = await open({ rooms: { ROOMXX: { meta: { name: 'X', libraryVersion: 1 }, boards: { r: { name: 'R', bg: 'url(https://evil.test/a)', order: 1 } }, items: { r: {
      bad: { type: 'text', html: 'Hi <img src=x onerror="window.__ran=1"><b onclick="window.__ran=1">bold</b>', x: '0;background:url(https://evil.test/b)', y: 5, w: 200, z: 1, bgColor: 'url(https://evil.test/c)', color: '#ffffff' } } } } } });
    const clean = html => page.evaluate(h => sanitizeHtml(h), html);
    for (const [dirty, expected] of [
      ['plain', 'plain'], ['a &amp; b<br>c', 'a &amp; b<br>c'], ['<div>one</div><div>two</div>', '<div>one</div><div>two</div>'],
      ['<span style="color: rgb(1, 2, 3); position: fixed">x</span>', '<span style="color: rgb(1, 2, 3);">x</span>'],
      ['<script>window.__ran=1</script>ok', 'ok'], ['<svg><script>window.__ran=1</script></svg>ok', 'ok'],
      ['<iframe srcdoc="<script>parent.__ran=1</script>"></iframe>ok', 'ok'], ['<math><mi><style><img src=x onerror=window.__ran=1></style></mi></math>ok', 'ok'],
      ['<section><i>kept</i></section>', '<i>kept</i>'], ['<a href="javascript:window.__ran=1">l</a>', '<a>l</a>'], ['<a href="https://a.test/">l</a>', '<a href="https://a.test/">l</a>'],
      ['<!-- c -->ok', 'ok']
    ]) { const out = await clean(dirty); assert.equal(out, expected); assert.equal(await clean(out), out, 'cleaning twice changes nothing'); }
    await page.evaluate(() => Live.join('ROOMXX'));
    await page.waitForFunction(() => nodes.length === 1);
    assert.equal(await page.locator('.text-content').innerHTML(), 'Hi <b>bold</b>');
    assert.equal(await page.evaluate(() => document.body.innerHTML.includes('evil.test') || canvas.outerHTML.includes('evil.test')), false);
    await page.evaluate(() => Live.leave());
    const file = { version: 1, boards: [{ name: 'In', items: [{ id: 'q', type: 'text', html: '<img src=x onerror="window.__ran=1">t' }, null, { type: 'other' }] }] };
    await page.locator('#import-input').setInputFiles({ name: 'w.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) });
    await page.waitForFunction(() => boards.length === 2);
    await page.waitForTimeout(300);
    assert.equal(await page.locator('.text-content').innerHTML(), 't');
    assert.equal(await page.evaluate(() => window.__ran), undefined);
    assert.deepEqual(errors, []);
  },

  async 'the clicked item comes to the front, also on boards stuck at the z-index cap'() {
    const MAX = 2147483647;
    const items = [img('low', 0, 0, 5), img('a', 100, 100, MAX), img('b', 200, 180, MAX), img('c', 260, 200, MAX)];
    const { page } = await open({ boards: [board('a', 'Stuck', items)], rooms: { ROOMZZ: { meta: { name: 'Z', libraryVersion: 1 }, boards: { r: { name: 'R', order: 1 } }, items: { r: Object.fromEntries(items.map(i => [i.id, i])) } } } });
    const order = () => page.evaluate(() => [...nodes].sort((a, b) => a.style.zIndex - b.style.zIndex).map(n => n.dataset.id));
    const front = () => page.evaluate(() => { const r = canvas.getBoundingClientRect(); return document.elementFromPoint(r.left + 280, r.top + 215).closest('.canvas-node').dataset.id; });
    assert.equal(await front(), 'c');
    await page.evaluate(() => selectNode(nodeById('a')));
    assert.equal(await front(), 'a');
    assert.deepEqual(await order(), ['low', 'b', 'c', 'a'], 'the others keep their order');
    await page.evaluate(() => selectNode(nodeById('b')));
    assert.equal(await front(), 'b');
    await page.evaluate(() => saveToStorage()); await reload(page);
    assert.deepEqual(await order(), ['low', 'c', 'a', 'b'], 'the order is saved');
    await page.evaluate(() => Live.join('ROOMZZ'));
    await page.waitForFunction(() => nodes.length === 4);
    await page.evaluate(() => selectNode(nodeById('a')));
    await page.waitForFunction(() => { const r = __firebaseData().rooms.ROOMZZ.items.r; return r.a.z === 4 && r.b.z < r.a.z && r.c.z < r.a.z; });
  },

  async 'Fit and PDF use only the space the items take up'() {
    const { page } = await open({ boards: [board('a', 'Far', [img('one', -5000, -4000, 1), img('two', -4700, -3900, 2)])] });
    await page.evaluate(() => zoomToFit());
    assert.ok(await page.evaluate(() => zoom) > 1, 'zooms in on a small group far up and left');
    assert.equal(await page.evaluate(() => { const c = canvas.getBoundingClientRect(); return nodes.every(n => { const r = n.getBoundingClientRect(); return r.left >= c.left && r.right <= c.right && r.top >= c.top && r.bottom <= c.bottom; }); }), true);
    await page.evaluate(() => {
      window.html2canvas = async (stage, o) => { window.__pdf = [o.width, o.height]; window.__pdfClass = stage.className; return document.createElement('canvas'); };
      window.jspdf = { jsPDF: class { addImage() {} save() {} } };
    });
    await action(page, '#export-pdf-btn');
    await page.waitForFunction(() => window.__pdf);
    assert.deepEqual(await page.evaluate(() => __pdf), [620, 370], '500 x 250 of items plus 60 on each side');
  },

  async 'pins and folders: menus, search, saving and export'() {
    const { page, errors, dialogs } = await open({ boards: ['Icarus', 'Vanitas', 'Hands', 'Ağıt', 'Ruins'].map((n, i) => board('b' + i, n)) });
    assert.deepEqual(await layout(page), { 'My boards': ['Icarus', 'Vanitas', 'Hands', 'Ağıt', 'Ruins'], Shared: [] });
    await page.locator('#add-folder-btn').click(); await nameIt(page, 'Year 9');
    await menu(page, 'more:b:b1', 'Year 9');
    await menu(page, 'more:b:b3', 'New folder…'); await nameIt(page, 'Gesture');
    await page.locator('.board-tab[data-id="b1"]').hover();
    await page.locator('[data-focus="pin:b:b1"]').click();
    await page.locator('.board-tab[data-id="b4"]').hover();
    await page.locator('[data-focus="pin:b:b4"]').click();
    const organised = { Pinned: ['Ruins', 'Vanitas'], 'Year 9': [], Gesture: ['Ağıt'], 'My boards': ['Icarus', 'Hands'], Shared: [] };
    assert.deepEqual(await layout(page), organised);
    assert.equal(await page.locator('.board-tab[data-id="b1"] .board-tab-place').textContent(), 'Year 9', 'a pinned board says which folder it is from');
    await menu(page, 'more:b:b4', 'Move down');
    await menu(page, 'more:b:b0', 'Move down');
    await reload(page);
    assert.deepEqual(await layout(page), { ...organised, Pinned: ['Vanitas', 'Ruins'], 'My boards': ['Hands', 'Icarus'] });
    await page.locator('.board-tab[data-id="b1"]').hover();
    await page.locator('[data-focus="pin:b:b1"]').click();
    assert.deepEqual((await layout(page))['Year 9'], ['Vanitas'], 'unpinning puts it back in its folder');

    await page.locator('.folder-toggle', { hasText: 'Year 9' }).click();
    assert.deepEqual((await layout(page))['Year 9'], []);
    await page.locator('#contents-btn').click();
    await page.locator('#boards-search').fill('agit');
    assert.deepEqual(await layout(page), { Gesture: ['Ağıt'] }, 'search ignores accents');
    await page.locator('#boards-search').fill('year');
    assert.deepEqual(await layout(page), { 'Year 9': ['Vanitas'] }, 'search finds folders, collapsed ones too');
    await page.locator('#boards-search').fill('zzz');
    assert.match(await page.locator('#boards-list').textContent(), /No boards match/);
    await page.locator('#boards-search').press('Escape');
    await beside(page);

    const folder = await page.evaluate(() => folders[0].id);
    await page.locator(`[data-folder="${folder}"]`).hover();
    await menu(page, 'more:' + folder, 'New board here');
    assert.deepEqual((await layout(page))['Year 9'], ['Vanitas', 'Board 6']);
    assert.equal(await page.locator('#board-title').textContent(), 'Board 6');

    for (const button of ['#export-workspace-btn', '#export-board-btn']) {
      const download = page.waitForEvent('download');
      await action(page, button);
      const data = JSON.parse(fs.readFileSync(await (await download).path(), 'utf8'));
      for (const b of data.boards || [data]) assert.deepEqual(Object.keys(b), ['id', 'name', 'bg', 'panX', 'panY', 'items'], 'exported boards have only the shared fields');
    }

    await page.locator(`[data-folder="${folder}"]`).hover();
    await menu(page, 'more:' + folder, 'Delete folder');
    assert.match(dialogs.at(-1), /The 2 boards inside will be kept/);
    assert.deepEqual((await layout(page))['My boards'].sort(), ['Board 6', 'Hands', 'Icarus', 'Vanitas']);
    assert.equal(await page.evaluate(() => boards.length), 6, 'no board was deleted with the folder');
    await reload(page);
    assert.equal(await page.evaluate(() => boards.length), 6);
    assert.deepEqual(errors, []);
  },

  async 'dragging files and reorders boards'() {
    const { page, errors } = await open({ boards: ['A', 'B', 'C', 'D'].map(n => board(n, n)) });
    await page.evaluate(() => { folders.push({ id: 'f1', name: 'One' }, { id: 'f2', name: 'Two' }); togglePin('b:D'); });
    const drop = async (from, to, y) => { await page.locator(from).dragTo(page.locator(to), { targetPosition: { x: 60, y } }); await page.waitForFunction(() => !listDrag && !pendingDrop); };
    const row = id => `.board-tab[data-id="${id}"]`;
    await drop(row('A'), '[data-folder="f1"]', 15);
    await drop(row('B'), row('A'), 4);
    assert.deepEqual(await layout(page), { Pinned: ['D'], One: ['B', 'A'], Two: [], 'My boards': ['C'], Shared: [] });
    await drop(row('C'), row('D'), 28);
    await drop(row('A'), '[data-where="mine"]', 15);
    assert.deepEqual(await layout(page), { Pinned: ['D', 'C'], One: ['B'], Two: [], 'My boards': ['A'], Shared: [] });
    await drop('[data-folder="f2"]', '[data-folder="f1"]', 5);
    assert.deepEqual(await page.evaluate(() => folders.map(f => f.name)), ['Two', 'One']);
    await drop(row('A'), '#canvas', 200);
    assert.equal(await page.evaluate(() => canvas.classList.contains('drag-over')), false, 'a board dragged over the canvas is not a file drop');
    await reload(page);
    assert.deepEqual(await layout(page), { Pinned: ['D', 'C'], Two: [], One: ['B'], 'My boards': ['A'], Shared: [] });
    assert.deepEqual(errors, []);
  },

  async 'keyboard: menus open, move and close without touching the canvas'() {
    const { page } = await open({ boards: [board('a', 'A', [img('one', 10, 10, 1)]), board('b', 'B')] });
    await page.evaluate(() => selectNode(nodeById('one')));
    await page.locator('[data-focus="folder:mine"]').focus();
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.focus), 'board:b:a');
    await page.keyboard.press('Delete');
    assert.equal(await page.evaluate(() => nodes.length), 1, 'Delete in the panel does not remove the selected image');
    await page.keyboard.press('Tab'); await page.keyboard.press('Space');
    assert.equal(await page.evaluate(() => boards[0].pinned), true, 'Space presses the pin');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.focus), 'pin:b:a', 'focus survives the redraw');
    await page.keyboard.press('Tab'); await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Unpin');
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Rename');
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.focus), 'more:b:a');
  },

  async 'opening a shared board mid-save leaves private boards, pins and folders intact'() {
    const { page, errors } = await open({ boards: [board('a', 'Mine', [img('one', 10, 10, 1)]), board('b', 'Also mine')], ...LEGACY() });
    await page.evaluate(async () => {
      folders.push({ id: 'f', name: 'F' }); moveEntry('b:b', 'f'); togglePin('b:a');
      const write = Store.write;
      Store.write = async function (snap) { await new Promise(r => setTimeout(r, 150)); return write.call(this, snap); };
      saveToStorage(); boards[1].name = 'Renamed'; saveToStorage();
      await Live.join('ROOMAA');
    });
    await page.waitForFunction(() => boards.length === 2 && activeBoardId === 'r1');
    await settled(page);
    const mine = { Pinned: ['Mine'], F: ['Renamed'], 'My boards': [], Shared: ['Ruins and memory', 'Gesture'] };
    assert.deepEqual(await layout(page), mine, 'the whole list stays in view');
    await page.locator('#contents-btn').click();
    assert.equal(await page.evaluate(() => liveMode), false, 'Contents leaves the shared board');
    assert.deepEqual(await layout(page), mine);
    await reload(page);
    assert.deepEqual(await layout(page), mine);
    assert.equal(await page.evaluate(() => boards.find(b => b.id === 'a').items.length), 1);
    assert.deepEqual(errors, []);
  },

  async 'boards shared before the change open unchanged, by old link, code and list'() {
    const seed = LEGACY();
    const { page, newPage, errors } = await open({ ...seed, url: base + '/?room=ROOMAA' });
    await page.waitForFunction(() => liveMode && Live.code === 'ROOMAA' && nodes.length === 1);
    assert.match(page.url(), /\?board=ROOMAA$/);
    assert.equal(await page.locator('#board-title').textContent(), 'Ruins and memory / Plate one');
    assert.deepEqual(await page.locator('.board-tab.page .row-name').allTextContents(), ['Plate one', 'Plate two'], 'its tabs are listed as pages');
    await page.locator('[data-page="r2"] .board-tab-name').click();
    await page.waitForFunction(() => activeBoardId === 'r2' && nodes.length === 2);
    await page.locator('[data-code="ROOMBB"] .board-tab-name').click();
    await page.waitForFunction(() => Live.code === 'ROOMBB' && nodes.length === 1);
    assert.equal(await page.locator('.board-tab.page').count(), 0, 'a single page is simply the board');
    // A board from before the directory existed: reachable by code, then listed.
    await page.locator('#contents-btn').click();
    await page.locator('#code-btn').click();
    await page.locator('#share-code').fill('old234'); await page.locator('#share-join').click();
    await page.waitForFunction(() => Live.code === 'OLD234' && Shared.list.some(s => s.code === 'OLD234'));
    const other = await newPage(base + '/?board=ROOMAA');
    await other.waitForFunction(() => Live.code === 'ROOMAA' && nodes.length === 1);
    await other.close();
    const after = await database(page);
    for (const code of ['ROOMAA', 'ROOMBB', 'OLD234']) {
      assert.deepEqual(after.rooms[code].boards, seed.rooms[code].boards, code + ' pages untouched');
      assert.deepEqual(after.rooms[code].items, seed.rooms[code].items, code + ' items untouched');
      assert.equal(after.rooms[code].meta.name, seed.rooms[code].meta.name);
    }
    assert.deepEqual(errors, []);
  },

  async 'shared boards can be pinned and filed next to private ones, privately'() {
    const { page, newPage, errors } = await open({ boards: [board('a', 'Mine'), board('b', 'Other')], ...LEGACY() });
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('.board-tab.shared')].every(row => row.querySelector('.row-name').offsetHeight < 32 && row.querySelector('.row-sub').getBoundingClientRect().bottom <= row.getBoundingClientRect().bottom)), true, 'both lines fit in the row');
    await page.locator('[data-code="ROOMBB"]').hover();
    await page.locator('[data-focus="pin:s:ROOMBB"]').click();
    await menu(page, 'more:s:ROOMAA', 'New folder…'); await nameIt(page, 'Year 9');
    await menu(page, 'more:b:a', 'Year 9');
    await page.locator('[data-key="b:a"]').dragTo(page.locator('[data-key="s:ROOMAA"]'), { targetPosition: { x: 60, y: 5 } });
    await page.waitForFunction(() => !listDrag && !pendingDrop);
    const organised = { Pinned: ['Gesture'], 'Year 9': ['Mine', 'Ruins and memory'], 'My boards': ['Other'], Shared: [] };
    assert.deepEqual(await layout(page), organised);
    await reload(page);
    await page.waitForFunction(() => Shared.state === 'ok');
    assert.deepEqual(await layout(page), organised);
    const data = await database(page);
    assert.deepEqual([data.directory, Object.keys(data.rooms)], [LEGACY().directory, Object.keys(LEGACY().rooms)], 'nothing about pins or folders is sent to the class');

    await page.locator('[data-key="b:b"]').dragTo(page.locator('[data-where="shared"] .board-group-head'));
    assert.deepEqual(await layout(page), organised, 'dragging a private board to Shared does not share it');
    // Pinning while the board is open, and someone else renaming it while a menu is open.
    await page.locator('[data-key="s:ROOMAA"] .board-tab-name').click();
    await page.waitForFunction(() => Live.code === 'ROOMAA' && nodes.length === 1);
    await menu(page, 'more:s:ROOMAA', 'Pin to top');
    await page.locator('[data-focus="more:s:ROOMBB"]').click();
    const peer = await newPage(base + '/?board=ROOMBB');
    await peer.evaluate(() => Live.setInfo({ name: 'Grief', names: 'Ece' }));
    await page.waitForFunction(() => Shared.find('ROOMBB').name === 'Grief'); await page.waitForTimeout(200);
    assert.equal(await page.locator('#board-menu').isVisible(), true, 'a change by someone else does not close the menu');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('[data-key="s:ROOMBB"] .row-name').textContent === 'Grief');
    assert.equal((await database(peer)).rooms.ROOMBB.boards.g.name, 'Grief', 'a lone page follows the board name');
    assert.equal(await page.locator('[data-key="s:ROOMBB"] .row-online').textContent(), '1');
    await peer.close(); await settled(page);
    await page.goto(base); await ready(page); await listed(page);
    assert.deepEqual((await layout(page)).Pinned.sort(), ['Grief', 'Ruins and memory']);
    await page.locator('#boards-search').fill('ayse');
    assert.deepEqual(await layout(page), { Pinned: ['Ruins and memory'] }, 'search finds people');
    assert.deepEqual(errors, []);
  },

  async 'private boards can be managed while a shared one is open'() {
    const { page, dialogs, errors } = await open({ boards: [board('a', 'One', [img('i', 5, 5, 1)]), board('b', 'Two'), board('c', 'Three')], ...LEGACY() });
    await page.locator('[data-key="s:ROOMAA"] .board-tab-name').click();
    await page.waitForFunction(() => Live.code === 'ROOMAA' && nodes.length === 1);
    await menu(page, 'more:b:b', 'Rename'); await nameIt(page, 'Second');
    await menu(page, 'more:b:c', 'Delete board');
    assert.match(dialogs.at(-1), /Delete "Three"/);
    await page.locator('[data-key="b:b"] .board-tab-name').click();
    assert.deepEqual(await page.evaluate(() => [liveMode, activeBoardId, location.search]), [false, 'b', ''], 'choosing a private board just switches to it');
    await page.locator('[data-key="s:ROOMAA"] .board-tab-name').click();
    await page.waitForFunction(() => Live.code === 'ROOMAA' && nodes.length === 1);
    await page.locator('#contents-btn').click(); await page.locator('#add-board-btn').click();
    assert.deepEqual(await page.evaluate(() => [liveMode, view]), [false, 'board'], 'a new board is private, and opens');
    await reload(page);
    assert.deepEqual((await layout(page))['My boards'], ['One', 'Second', 'Board 3']);
    assert.equal(await page.evaluate(() => boards.find(b => b.id === 'a').items.length), 1);
    assert.equal(Object.keys((await database(page)).rooms.ROOMAA.boards).length, 2, 'the shared board was not touched');
    assert.deepEqual(errors, []);
  },

  async 'sharing, starting, editing and paging boards, with no rooms in sight'() {
    const { page, errors } = await open({ boards: [board('a', 'Icarus', [img('i', 5, 5, 1)])], ...LEGACY() });
    const noRooms = async where => assert.doesNotMatch((await text(page)).replaceAll('Classroom', ''), /\brooms?\b/i, where);
    await noRooms('at the start');
    await page.locator('#share-btn').click(); await noRooms('share dialog');
    await page.locator('#share-create').click(); await noRooms('share form');
    assert.equal(await page.locator('#room-name-input').inputValue(), 'Icarus');
    await page.locator('#room-names-input').fill('Ayşe'); await page.locator('#room-confirm').click();
    await page.waitForFunction(() => liveMode && Live.info.name === 'Icarus' && nodes.length === 1);
    await noRooms('in a shared board');
    assert.equal(await page.locator('#board-title').textContent(), 'Icarus');
    let lists = await layout(page);
    assert.deepEqual([lists['My boards'], lists.Shared.includes('Icarus')], [['Icarus'], true], 'the private copy stays');
    const code = await page.evaluate(() => Live.code);
    await menu(page, 'more:s:' + code, 'Add a page');
    await page.waitForFunction(() => document.querySelectorAll('.board-tab.page').length === 2);
    const second = await page.evaluate(() => activeBoardId);
    await menu(page, 'more-page:' + second, 'Rename page'); await nameIt(page, 'Sketches');
    await page.waitForFunction(() => document.getElementById('board-title').textContent === 'Icarus / Sketches');
    await menu(page, 'more-page:' + second, 'Delete page');
    await page.waitForFunction(() => document.querySelectorAll('.board-tab.page').length === 0 && nodes.length === 1);
    await page.locator('#share-btn').click(); await noRooms('sharing details');
    await page.locator('#share-close').click();
    await page.locator('[data-focus="new-shared"]').click();
    await page.locator('#room-name-input').fill('Fresh start'); await page.locator('#room-confirm').click();
    await page.waitForFunction(() => Live.info.name === 'Fresh start' && nodes.length === 0);
    await menu(page, 'more:s:ROOMBB', 'Edit name and people');
    assert.deepEqual([await page.locator('#room-name-input').inputValue(), await page.locator('#room-names-input').inputValue()], ['Gesture', 'Can']);
    await page.locator('#room-names-input').fill('Can, Deniz'); await page.locator('#room-confirm').click();
    await page.waitForFunction(() => __firebaseData().directory.ROOMBB.names === 'Can, Deniz');
    assert.equal(await page.evaluate(() => Live.info.name), 'Fresh start', 'editing another board leaves the open one alone');
    await action(page, '#open-library-btn'); await page.waitForFunction(() => Library.complete()); await noRooms('library');
    assert.equal(await page.evaluate(() => boardsPanel.inert), true);
    assert.deepEqual(errors, []);
  },

  async 'many boards never squeeze the canvas; small screens open the panel on demand'() {
    const many = Array.from({ length: 60 }, (_, i) => board('b' + i, 'A board with quite a long name ' + i));
    const { page } = await open({ boards: many });
    assert.ok(await page.evaluate(() => document.getElementById('board-bar').offsetHeight) < 80);
    assert.ok(await page.evaluate(() => canvas.clientHeight) > 650);
    await action(page, '#open-library-btn');
    assert.equal(await page.evaluate(() => boardsPanel.inert), true);
    await page.locator('#library-close').click();
    const phone = await open({ boards: many, contents: true, viewport: { width: 390, height: 844 } });
    assert.equal(await phone.page.locator('#preview').isVisible(), false);
    await phone.page.locator('.board-tab-name').nth(3).click();
    assert.deepEqual(await phone.page.evaluate(() => [view, activeBoardId]), ['board', 'b3'], 'on a phone one tap opens a board');
    assert.equal(await phone.page.locator('#boards-panel').isVisible(), false);
    await phone.page.locator('#boards-btn').click();
    await phone.page.locator('.board-tab-name').nth(5).click();
    assert.equal(await phone.page.locator('#boards-panel').isVisible(), false, 'closes after choosing');
    assert.equal(await phone.page.evaluate(() => activeBoardId), 'b5');
    assert.equal(await phone.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'nothing hangs over the side');
  },

  async 'Contents: the first click shows a board, the second opens it, and nothing is changed by looking'() {
    const many = [board('a', 'One', [img('i', 5, 5, 1), { id: 't', type: 'text', html: '<b>Notes</b> here', x: 300, y: 5, w: 200, h: 40, z: 2 }]), board('b', 'Two', [img('far', 4000, 4000, 1)]), board('c', 'Empty')];
    const { page, errors } = await open({ boards: many, ...LEGACY(), contents: true });
    assert.equal(await page.evaluate(() => view), 'find');
    assert.equal(await page.locator('#preview-name').textContent(), 'One');
    assert.deepEqual(await page.locator('#preview-open span').evaluateAll(all => all.map(s => s.className + s.textContent)), ['image', 'textNotes here']);
    await page.locator('[data-key="b:c"] .board-tab-name').click();
    assert.equal(await page.locator('#preview-msg').textContent(), 'Nothing on this board yet.');
    const before = await database(page), reads = await page.evaluate(() => __firebaseReads.length);
    await page.locator('[data-key="s:ROOMAA"] .board-tab-name').click();
    await page.waitForFunction(() => document.getElementById('preview-name').textContent === 'Ruins and memory' && document.getElementById('preview-msg').textContent !== 'Loading…');
    assert.deepEqual(await page.evaluate(() => [liveMode, location.search]), [false, ''], 'looking at a shared board does not join it');
    assert.deepEqual(await database(page), before, 'and writes nothing');
    const read = await page.evaluate(n => __firebaseReads.slice(n), reads);
    assert.equal(read.some(p => /\/items\/[^/]+(\/[^/]+)?$|^rooms\/[^/]+$|src$/.test(p)), false, 'full images are not downloaded: ' + read);
    await page.locator('[data-key="b:b"] .board-tab-name').click();
    await page.locator('[data-key="b:b"] .board-tab-name').click();
    assert.deepEqual(await page.evaluate(() => [view, activeBoardId, fitted]), ['board', 'b', true]);
    assert.equal(await page.evaluate(() => { const c = canvas.getBoundingClientRect(), r = nodes[0].getBoundingClientRect(); return r.left > c.left && r.right < c.right && r.top > c.top && r.bottom < c.bottom; }), true, 'a board opens with everything in sight');
    await page.locator('#next-btn').click();
    assert.equal(await page.locator('#board-title').textContent(), 'Empty');
    assert.equal(await page.locator('#next-btn').isVisible(), false);
    await page.locator('#prev-btn').click(); await page.locator('#prev-btn').click();
    assert.equal(await page.evaluate(() => activeBoardId), 'a');
    await page.locator('#contents-btn').click();
    await page.locator('[data-key="s:ROOMAA"] .board-tab-name').click(); await page.locator('#preview-go').click();
    await page.waitForFunction(() => view === 'board' && Live.code === 'ROOMAA' && nodes.length === 1);
    await page.locator('#next-btn').click();
    await page.waitForFunction(() => activeBoardId === 'r2' && nodes.length === 2);
    // An edit made just before going back still reaches the others.
    await page.evaluate(() => { const el = nodeById('s'); el.querySelector('.img-label').textContent = 'Last words'; notifyNodeChanged(el); document.getElementById('contents-btn').click(); });
    await page.waitForFunction(() => view === 'find' && !liveMode);
    const after = await database(page);
    assert.equal(after.rooms.ROOMAA.items.r2.s.label, 'Last words');
    assert.equal(after.rooms.ROOMAA.presence && Object.keys(after.rooms.ROOMAA.presence).length || 0, 0);
    assert.equal(await page.locator('#preview-name').textContent(), 'Ruins and memory', 'Contents stays on the board just left');
    await settled(page);
    assert.deepEqual(await page.evaluate(() => Store.read().then(s => s.boards.map(b => [b.id, b.items.map(i => [i.id, i.x, i.y, i.w, i.type === 'text' ? 0 : i.h])]))), many.map(b => [b.id, b.items.map(i => [i.id, i.x, i.y, i.w, i.id === 't' ? 0 : i.h])]), 'opening and closing boards moves nothing');
    assert.deepEqual(errors, []);
  },

  async 'full screen, the list and Escape; the view keeps its place when the board gets more room'() {
    const { page, errors } = await open({ boards: [board('a', 'A', [img('one', 0, 0, 1), img('two', 900, 500, 2)]), board('b', 'B')], contents: true });
    await page.locator('#preview-go').click();
    const seen = () => page.evaluate(() => { const c = canvas.getBoundingClientRect(); return nodes.every(n => { const r = n.getBoundingClientRect(); return r.left >= c.left && r.right <= c.right && r.top >= c.top && r.bottom <= c.bottom; }); });
    const width = () => page.evaluate(() => canvas.clientWidth), narrowWidth = await width();
    await page.locator('#boards-btn').click(); await page.waitForTimeout(50);
    assert.ok(await width() < narrowWidth); assert.equal(await seen(), true, 'fits again beside the list');
    await page.locator('#full-btn').click(); await page.waitForTimeout(50);
    assert.deepEqual(await page.evaluate(() => [canvas.clientWidth, canvas.clientHeight]), [1280, 800], 'the board fills the window');
    for (const id of ['#board-bar', '#toolbar', '#boards-panel']) assert.equal(await page.locator(id).isVisible(), false);
    assert.equal(await seen(), true);
    await page.evaluate(() => { setZoom(2); });
    const middle = () => page.evaluate(() => { const v = viewRect(); return [Math.round(v.x + v.w / 2), Math.round(v.y + v.h / 2)]; }), was = await middle();
    await page.keyboard.press('Escape'); await page.waitForTimeout(50);
    assert.equal(await page.locator('#board-bar').isVisible(), true);
    assert.deepEqual(await middle(), was, 'a view someone chose keeps its middle');
    await page.evaluate(() => setPan(-9000, 0));
    await page.locator('#fit-back-btn').click();
    assert.equal(await seen(), true); await page.waitForTimeout(200);
    assert.equal(await page.locator('#fit-back-btn').isVisible(), false);
    await page.locator('#bg-btn').click();
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('[data-color="#f5f0e8"]'), '::before').width), '26px', 'the colours can be seen');
    await page.locator('[data-color="#f5f0e8"]').click();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#bg-pop').isVisible(), false);
    await reload(page);
    assert.equal(await page.evaluate(() => boards[0].bg), '#f5f0e8');
    assert.deepEqual(errors, []);
  },

  async 'mouse: moving, resizing, captions, text boxes and panning'() {
    const { page, errors } = await open({ boards: [board('a', 'A', [img('one', 100, 100, 1), { id: 't', type: 'text', html: 'Hello', x: 500, y: 100, w: 220, z: 2 }], { bg: '#ffffff' })] });
    const spot = sel => page.locator(sel).boundingBox(), at = id => page.evaluate(i => { const n = nodeById(i); return [n.offsetLeft, n.offsetTop, n.offsetWidth, n.offsetHeight]; }, id);
    const drag = async (x, y, dx, dy) => { await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + dx / 2, y + dy / 2); await page.mouse.move(x + dx, y + dy); await page.mouse.up(); };
    let b = await spot('.img-node');
    await drag(b.x + 50, b.y + 50, 60, 30);
    assert.deepEqual(await at('one'), [160, 130, 200, 150]);
    await page.mouse.click(b.x + 100, b.y + 80);
    assert.deepEqual(await at('one'), [160, 130, 200, 150], 'a click does not nudge');
    const h = await spot('.img-node .resize-handle.br');
    await drag(h.x + h.width / 2, h.y + h.height / 2, 40, 20);
    assert.deepEqual(await at('one'), [160, 130, 240, 170]);
    await page.locator('.cap-inp').fill('The Milkmaid'); await page.keyboard.press('Enter');
    assert.equal(await page.locator('.img-label').textContent(), 'The Milkmaid');
    await page.locator('.flip-btn').click();
    b = await spot('.text-content');
    await drag(b.x + 30, b.y + 15, 20, 90);
    assert.deepEqual((await at('t')).slice(0, 2), [520, 190], 'a text box moves by dragging it');
    assert.equal(await page.evaluate(() => document.activeElement === document.body), true);
    b = await spot('.text-content');
    await page.mouse.click(b.x + b.width - 20, b.y + 15); await page.keyboard.type(' you');
    assert.equal(await page.locator('.text-content').textContent(), 'Hello you');
    await page.keyboard.press('Backspace');
    assert.equal(await page.evaluate(() => nodes.length), 2, 'Backspace while typing keeps the box');
    const pan = await page.evaluate(() => [panX, panY]), c = await spot('#canvas');
    await drag(c.x + 60, c.y + c.height - 40, 70, -50);
    assert.deepEqual(await page.evaluate(() => [panX, panY]), [pan[0] + 70, pan[1] - 50]);
    await page.mouse.wheel(0, 40);
    assert.equal(await page.evaluate(() => panY), pan[1] - 90);
    await page.keyboard.down('Control'); await page.mouse.wheel(0, -100); await page.keyboard.up('Control');
    assert.ok(await page.evaluate(() => zoom) > 1.1);
    await reload(page); await page.evaluate(() => zoomToFit());
    assert.deepEqual(await page.evaluate(() => boards[0].items.map(i => [i.id, i.x, i.y, i.label || i.html, !!i.flipped])), [['one', 160, 130, 'The Milkmaid', true], ['t', 520, 190, 'Hello yo', false]]);
    await page.mouse.click(...await spot('.img-node').then(r => [r.x + 20, r.y + 20])); await page.locator('.img-node .del-btn').click();
    assert.equal(await page.evaluate(() => nodes.length), 1);
    assert.deepEqual(errors, []);
  },

  async 'the bar of a chosen image never covers a caption, a text or another image when there is room'() {
    const items = [[40, 60, 220, 260], [330, 30, 180, 220], [580, 60, 300, 210], [330, 330, 260, 190], [650, 340, 280, 170]].map(([x, y, w, h], i) => ({ ...img('n' + i, x, y, i + 1), w, h, label: 'Artist ' + i + ', A painting with a long title, 1660' }));
    const { page } = await open({ boards: [board('a', 'A', items, { bg: '#ffffff' })], contents: true });
    await page.locator('#preview-go').click();
    for (const size of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }, { width: 820, height: 1180 }]) {
      await page.setViewportSize(size); await page.waitForTimeout(80);
      const covered = await page.evaluate(() => nodes.flatMap(n => {
        selectNode(n); const b = n.querySelector('.action-bar').getBoundingClientRect(), c = canvas.getBoundingClientRect();
        const over = r => Math.min(b.right, r.right) - Math.max(b.left, r.left) > 1 && Math.min(b.bottom, r.bottom) - Math.max(b.top, r.top) > 1;
        const bad = nodes.filter(m => over(m.querySelector('.img-label').getBoundingClientRect())).map(m => 'caption ' + m.dataset.id);
        if (b.left < c.left || b.right > c.right || b.top < c.top || b.bottom > c.bottom) bad.push('off the page');
        return bad.map(x => n.dataset.id + ': ' + x);
      }));
      assert.deepEqual(covered, [], JSON.stringify(size));
    }
  },

  async 'fingers: one drags an image or the board, two move and zoom it, and the list slides over'() {
    const { context, page, errors } = await open({ boards: [board('a', 'A', [img('one', 100, 100, 1)]), board('b', 'B')], contents: true, touch: true, viewport: { width: 820, height: 1180 } });
    const cdp = await context.newCDPSession(page), points = list => list.map(([x, y], id) => ({ x, y, id }));
    const touch = async (type, list) => { await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points(list) }); await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))); };
    await page.locator('#preview-go').tap();
    await page.evaluate(() => { zoom = 1; setPan(0, 0); });
    const c = await page.locator('#canvas').boundingBox(), P = (x, y) => [c.x + x, c.y + y];
    const state = () => page.evaluate(() => [nodes[0].offsetLeft, nodes[0].offsetTop, Math.round(zoom * 100) / 100, Math.round(panX), Math.round(panY)]);
    await touch('touchStart', [P(150, 150)]); await touch('touchMove', [P(180, 170)]); await touch('touchMove', [P(250, 230)]); await touch('touchEnd', []);
    assert.deepEqual(await state(), [200, 180, 1, 0, 0], 'one finger drags the image');
    await touch('touchStart', [P(600, 700)]); await touch('touchMove', [P(620, 690)]); await touch('touchMove', [P(640, 660)]); await touch('touchEnd', []);
    assert.deepEqual(await state(), [200, 180, 1, 40, -40], 'one finger on the background moves the board');
    // Two fingers that land on the image: it stays where it is, the board zooms.
    await touch('touchStart', [P(270, 170)]); await touch('touchMove', [P(290, 190)]);
    await touch('touchStart', [P(290, 190), P(390, 190)]); await touch('touchMove', [P(240, 190), P(440, 190)]);
    const zoomed = await state();
    assert.deepEqual(zoomed.slice(0, 3), [200, 180, 2]);
    await touch('touchMove', [P(260, 230), P(460, 230)]);
    assert.deepEqual((await state()).slice(3), [zoomed[3] + 20, zoomed[4] + 40], 'and follows both fingers');
    await touch('touchEnd', []);
    assert.deepEqual(await page.evaluate(() => [touches.size, pinch, drag, panDrag]), [0, null, null, null]);
    assert.equal(await page.evaluate(() => visualViewport.scale), 1, 'the page itself does not zoom');
    await page.locator('#boards-btn').tap();
    assert.equal(await page.evaluate(() => canvas.clientWidth), c.width, 'the list slides over the board, which keeps its size');
    await page.touchscreen.tap(780, 600);
    assert.equal(await page.locator('#boards-panel').isVisible(), false, 'a tap beside the list closes it');
    await page.locator('#boards-btn').tap(); await page.locator('[data-key="b:b"] .board-tab-name').tap();
    assert.deepEqual([await page.evaluate(() => activeBoardId), await page.locator('#boards-panel').isVisible()], ['b', false]);
    const small = await page.evaluate(() => [...document.querySelectorAll('#board-bar button, #toolbar button')].filter(b => b.offsetParent && (b.offsetHeight < 44 && b.id !== 'board-title' || b.offsetWidth < 44)).map(b => b.id));
    assert.deepEqual(small, [], 'buttons are big enough for a finger');
    assert.deepEqual(errors, []);
  }
};

(async () => {
  if (!base) { await new Promise(r => server.listen(0, '127.0.0.1', r)); base = 'http://127.0.0.1:' + server.address().port; }
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
  try {
    const names = Object.keys(cases).filter(n => !process.env.ONLY || n.includes(process.env.ONLY));
    let next = 0;
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (next < names.length) {
        const name = names[next++];
        try { await cases[name](); console.log('PASS', name); }
        catch(error) { console.error('FAIL', name + '\n', error); process.exitCode = 1; }
      }
    }));
  } finally { await browser.close(); server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
