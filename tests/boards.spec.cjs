const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Private boards: storage, text cleaning, layering, bounds, pins and folders.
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
async function open({ boards, rooms = {}, init, viewport = { width: 1280, height: 800 } } = {}) {
  const context = await browser.newContext({ viewport, acceptDownloads: true });
  await context.addInitScript(({ key, boards, rooms }) => {
    window.__firebaseSeed = { directory: {}, rooms };
    if (boards && !localStorage.getItem('seeded')) { localStorage.setItem(key, JSON.stringify(boards)); localStorage.setItem('seeded', '1'); }
  }, { key: KEY, boards, rooms });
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
    page.on('pageerror', e => errors.push(e.message));
    page.on('dialog', d => { dialogs.push(d.message()); d.accept(); });
    await page.goto(url);
    await ready(page);
    return page;
  };
  return { context, page: await newPage(), newPage, errors, dialogs };
}
const ready = page => page.waitForFunction(() => Store.mode !== 'loading' && !document.getElementById('stage').inert);
const settled = page => page.waitForFunction(() => !Store.running && !Store.next);
const reload = async page => { await settled(page); await page.reload(); await ready(page); };
const layout = page => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('.board-group')].map(g =>
  [g.querySelector('.folder-name')?.textContent || g.querySelector('.board-group-head')?.textContent || 'all', [...g.querySelectorAll('.board-tab-name')].map(n => n.textContent)])));
const menu = async (page, focusKey, item) => {
  await page.locator(`[data-focus="${focusKey}"]`).click();
  await page.locator('#board-menu').getByRole('menuitem', { name: item, exact: true }).click();
};
const nameIt = async (page, name) => {
  await page.locator('#modal-overlay.open').waitFor();
  await page.locator('#modal-input').fill(name); await page.locator('#modal-confirm').click();
};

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
    await page.evaluate(() => { Store.write = realWrite; });
    await page.getByRole('button', { name: 'Try again' }).click();
    await page.locator('#notice').waitFor({ state: 'hidden' });
    await reload(page);
    assert.equal(await page.locator('.text-content').textContent(), 'keep me');
  },

  async 'without IndexedDB the app falls back, but never shows old boards as current'() {
    const broken = () => { if (localStorage.getItem('break-idb')) indexedDB.open = () => { throw new Error('blocked'); }; };
    const fresh = await open({ boards: [board('a', 'Kept')], init: 'localStorage.setItem("break-idb","1");(' + broken + ')()' });
    assert.equal(await fresh.page.evaluate(() => Store.mode), 'local');
    await fresh.page.evaluate(() => { folders.push({ id: 'f', name: 'Folder' }); moveBoard('a', 'f'); });
    await reload(fresh.page);
    assert.deepEqual(await layout(fresh.page), { Folder: ['Kept'], Unfiled: [] });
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
    const { page, newPage } = await open({ boards: [board('a', 'Shared'), board('b', 'Other')] });
    await settled(page);
    const second = await newPage();
    await second.evaluate(() => { addBoard(); boards.find(b => b.id === activeBoardId).name = 'From tab two'; saveToStorage(); });
    await settled(second);
    await page.bringToFront();
    await page.waitForFunction(() => boards.length === 3);
    await page.evaluate(() => togglePin('a')); await settled(page);
    await second.close(); await reload(page);
    assert.deepEqual(await layout(page), { Pinned: ['Shared'], Unfiled: ['Other', 'From tab two'] });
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
      window.html2canvas = async (stage, o) => { window.__pdf = [o.width, o.height]; return document.createElement('canvas'); };
      window.jspdf = { jsPDF: class { addImage() {} save() {} } };
    });
    await page.locator('#export-pdf-btn').click();
    await page.waitForFunction(() => window.__pdf);
    assert.deepEqual(await page.evaluate(() => __pdf), [620, 370], '500 x 250 of items plus 60 on each side');
  },

  async 'pins and folders: menus, search, saving and export'() {
    const { page, errors, dialogs } = await open({ boards: ['Icarus', 'Vanitas', 'Hands', 'Ağıt', 'Ruins'].map((n, i) => board('b' + i, n)) });
    assert.deepEqual(await layout(page), { all: ['Icarus', 'Vanitas', 'Hands', 'Ağıt', 'Ruins'] }, 'no headings until there is something to organise');
    await page.locator('#add-folder-btn').click(); await nameIt(page, 'Year 9');
    await menu(page, 'more:b1', 'Year 9');
    await menu(page, 'more:b3', 'New folder…'); await nameIt(page, 'Gesture');
    await page.locator('.board-tab[data-id="b1"]').hover();
    await page.locator('[data-focus="pin:b1"]').click();
    await page.locator('.board-tab[data-id="b4"]').hover();
    await page.locator('[data-focus="pin:b4"]').click();
    const organised = { Pinned: ['Ruins', 'Vanitas'], 'Year 9': [], Gesture: ['Ağıt'], Unfiled: ['Icarus', 'Hands'] };
    assert.deepEqual(await layout(page), organised);
    assert.equal(await page.locator('.board-tab[data-id="b1"] .board-tab-place').textContent(), 'Year 9', 'a pinned board says which folder it is from');
    await menu(page, 'more:b4', 'Move down');
    await menu(page, 'more:b0', 'Move down');
    await reload(page);
    assert.deepEqual(await layout(page), { ...organised, Pinned: ['Vanitas', 'Ruins'], Unfiled: ['Hands', 'Icarus'] });
    await page.locator('.board-tab[data-id="b1"]').hover();
    await page.locator('[data-focus="pin:b1"]').click();
    assert.deepEqual((await layout(page))['Year 9'], ['Vanitas'], 'unpinning puts it back in its folder');

    await page.locator('.folder-toggle', { hasText: 'Year 9' }).click();
    assert.deepEqual((await layout(page))['Year 9'], []);
    await page.locator('#boards-search').fill('agit');
    assert.deepEqual(await layout(page), { Gesture: ['Ağıt'] }, 'search ignores accents');
    await page.locator('#boards-search').fill('year');
    assert.deepEqual(await layout(page), { 'Year 9': ['Vanitas'] }, 'search finds folders, collapsed ones too');
    await page.locator('#boards-search').fill('zzz');
    assert.match(await page.locator('#boards-list').textContent(), /No boards match/);
    await page.locator('#boards-search').press('Escape');

    const folder = await page.evaluate(() => folders[0].id);
    await page.locator(`[data-folder="${folder}"]`).hover();
    await menu(page, 'more:' + folder, 'New board here');
    assert.deepEqual((await layout(page))['Year 9'], ['Vanitas', 'Board 6']);
    assert.equal(await page.locator('#board-title').textContent(), 'Board 6');

    for (const button of ['#export-workspace-btn', '#export-board-btn']) {
      const download = page.waitForEvent('download');
      await page.locator(button).click();
      const data = JSON.parse(fs.readFileSync(await (await download).path(), 'utf8'));
      for (const b of data.boards || [data]) assert.deepEqual(Object.keys(b), ['id', 'name', 'bg', 'panX', 'panY', 'items'], 'exported boards have only the shared fields');
    }

    await page.locator(`[data-folder="${folder}"]`).hover();
    await menu(page, 'more:' + folder, 'Delete folder');
    assert.match(dialogs.at(-1), /Its 2 boards move to Unfiled/);
    assert.deepEqual((await layout(page)).Unfiled.sort(), ['Board 6', 'Hands', 'Icarus', 'Vanitas']);
    assert.equal(await page.evaluate(() => boards.length), 6, 'no board was deleted with the folder');
    await reload(page);
    assert.equal(await page.evaluate(() => boards.length), 6);
    assert.deepEqual(errors, []);
  },

  async 'dragging files and reorders boards'() {
    const { page, errors } = await open({ boards: ['A', 'B', 'C', 'D'].map(n => board(n, n)) });
    await page.evaluate(() => { folders.push({ id: 'f1', name: 'One' }, { id: 'f2', name: 'Two' }); togglePin('D'); });
    const drop = (from, to, y) => page.locator(from).dragTo(page.locator(to), { targetPosition: { x: 60, y } });
    const row = id => `.board-tab[data-id="${id}"]`;
    await drop(row('A'), '[data-folder="f1"]', 15);
    await drop(row('B'), row('A'), 4);
    assert.deepEqual(await layout(page), { Pinned: ['D'], One: ['B', 'A'], Two: [], Unfiled: ['C'] });
    await drop(row('C'), row('D'), 28);
    await drop(row('A'), '[data-where="unfiled"]', 15);
    assert.deepEqual(await layout(page), { Pinned: ['D', 'C'], One: ['B'], Two: [], Unfiled: ['A'] });
    await drop('[data-folder="f2"]', '[data-folder="f1"]', 5);
    assert.deepEqual(await page.evaluate(() => folders.map(f => f.name)), ['Two', 'One']);
    await drop(row('A'), '#canvas', 200);
    assert.equal(await page.evaluate(() => canvas.classList.contains('drag-over')), false, 'a board dragged over the canvas is not a file drop');
    await reload(page);
    assert.deepEqual(await layout(page), { Pinned: ['D', 'C'], Two: [], One: ['B'], Unfiled: ['A'] });
    assert.deepEqual(errors, []);
  },

  async 'keyboard: menus open, move and close without touching the canvas'() {
    const { page } = await open({ boards: [board('a', 'A', [img('one', 10, 10, 1)]), board('b', 'B')] });
    await page.evaluate(() => selectNode(nodeById('one')));
    await page.locator('#boards-search').focus();
    await page.keyboard.press('Tab'); // A
    assert.equal(await page.evaluate(() => document.activeElement.dataset.focus), 'board:a');
    await page.keyboard.press('Delete');
    assert.equal(await page.evaluate(() => nodes.length), 1, 'Delete in the panel does not remove the selected image');
    await page.keyboard.press('Tab'); await page.keyboard.press('Space');
    assert.equal(await page.evaluate(() => boards[0].pinned), true, 'Space presses the pin');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.focus), 'pin:a', 'focus survives the redraw');
    await page.keyboard.press('Tab'); await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Unpin');
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Rename');
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.focus), 'more:a');
  },

  async 'joining a room mid-save leaves private boards, pins and folders intact'() {
    const { page, errors } = await open({ boards: [board('a', 'Mine', [img('one', 10, 10, 1)]), board('b', 'Also mine')], rooms: { ROOMAA: { meta: { name: 'Class', libraryVersion: 1 }, boards: { r1: { name: 'Room one', order: 1 }, r2: { name: 'Room two', order: 2 } } } } });
    await page.evaluate(async () => {
      folders.push({ id: 'f', name: 'F' }); moveBoard('b', 'f'); togglePin('a');
      const write = Store.write;
      Store.write = async function (snap) { await new Promise(r => setTimeout(r, 150)); return write.call(this, snap); };
      saveToStorage(); boards[1].name = 'Renamed'; saveToStorage();
      await Live.join('ROOMAA');
    });
    await page.waitForFunction(() => boards.length === 2 && activeBoardId === 'r1');
    assert.deepEqual(await layout(page), { all: ['Room one', 'Room two'] });
    assert.equal(await page.locator('#add-folder-btn').isHidden(), true);
    assert.equal(await page.locator('.pin-btn').count(), 0);
    await page.locator('.board-tab[data-id="r2"]').click();
    assert.equal(await page.locator('#board-title').textContent(), 'Room two');
    await settled(page);
    await page.evaluate(() => Live.leave());
    const mine = { Pinned: ['Mine'], F: ['Renamed'], Unfiled: [] };
    assert.deepEqual(await layout(page), mine);
    await reload(page);
    assert.deepEqual(await layout(page), mine);
    assert.equal(await page.evaluate(() => boards.find(b => b.id === 'a').items.length), 1);
    assert.deepEqual(errors, []);
  },

  async 'many boards never squeeze the canvas; small screens open the panel on demand'() {
    const many = Array.from({ length: 60 }, (_, i) => board('b' + i, 'A board with quite a long name ' + i));
    const { page } = await open({ boards: many });
    assert.ok(await page.evaluate(() => document.getElementById('board-bar').offsetHeight) < 50);
    assert.ok(await page.evaluate(() => canvas.clientHeight) > 650);
    await page.locator('#library-btn').click();
    assert.equal(await page.evaluate(() => getComputedStyle(boardsPanel).visibility), 'hidden');
    await page.locator('#library-close').click();
    const phone = await open({ boards: many, viewport: { width: 390, height: 844 } });
    assert.equal(await phone.page.locator('#boards-panel').isVisible(), false);
    await phone.page.locator('#boards-btn').click();
    assert.equal(await phone.page.locator('#rooms-panel').isVisible(), false, 'one panel at a time');
    await phone.page.locator('.board-tab-name').nth(3).click();
    assert.equal(await phone.page.locator('#boards-panel').isVisible(), false, 'closes after choosing');
    assert.equal(await phone.page.evaluate(() => activeBoardId), 'b3');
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
