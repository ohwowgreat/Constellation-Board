const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Private and shared boards: storage, text cleaning, layering, bounds, pins and folders, opening and sharing,
// the front page, full screen, fingers. Most cases start with a board open and the list beside it; `contents: true` stays on the front page.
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

// Two shared boards: one full of distinct pictures, one with two pages to add them to.
const picture = (color, w, h) => 'data:image/svg+xml;base64,' + Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="${color}"/></svg>`).toString('base64');
const library = () => ({
  directory: { ROOMFR: { name: 'Source', names: '', updatedAt: 2 }, ROOMTO: { name: 'Target', names: 'Mira', updatedAt: 1 } },
  rooms: {
    ROOMFR: { meta: { name: 'Source' }, boards: { f: { name: 'Source', bg: '#ffffff', order: 1 } }, items: { f: Object.fromEntries([['Red', 'red', 400, 200], ['Green', 'green', 200, 300], ['Blue', 'blue', 300, 300]].map(([n, c, w, h]) => [n, { ...img(n, 0, 0, 1), src: picture(c, w, h) }])) } },
    ROOMTO: { meta: { name: 'Target', libraryVersion: 1 }, boards: { t1: { name: 'First', bg: '#ffffff', order: 1 }, t2: { name: 'Second', bg: '#ffffff', order: 2 } }, items: { t1: { p: { ...img('p', 0, 0, 1), src: 'data:image/gif;base64,AA' } }, t2: { q: { ...img('q', 0, 0, 1), src: 'data:image/gif;base64,AA' } } },
      imageLibrary: { t1: { p: { hash: 'x', label: 'p' } }, t2: { q: { hash: 'x', label: 'q' } } } }
  }
});

let browser;
async function open({ boards, rooms = {}, directory = {}, url, init, contents = false, touch = false, units = false, viewport = { width: 1280, height: 800 } } = {}) {
  const context = await browser.newContext({ viewport, acceptDownloads: true, hasTouch: touch });
  await context.addInitScript(({ key, boards, rooms, directory, units }) => {
    window.__firebaseSeed = { directory, rooms };
    if (boards && !localStorage.getItem('seeded')) { localStorage.setItem(key, JSON.stringify(boards)); localStorage.setItem('seeded', '1'); if (!units) localStorage.setItem('constellation_workspace_meta', JSON.stringify({ units: ['Food and Ethics', 'Narrative, Myth, and Allegory', 'Images, Mediation, and Modernity'] })); } // as if the unit folders had been deleted
  }, { key: KEY, boards, rooms, directory, units });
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
// The open board with the list beside it, at 100%, from the corner.
const beside = page => page.evaluate(() => { if (view === 'home') setView('board'); setBoardsOpen(true); zoom = 1; setPan(0, 0); });
const unshare = page => page.evaluate(() => { Live.leave(); });
const row = (page, key) => page.locator(`#boards-list [data-key="${key}"] .board-tab-name`);
const action = async (page, button) => { await page.locator('#more-btn').click(); await page.locator(button).click(); };
const database = page => page.evaluate(() => __firebaseData());
const text = page => page.evaluate(() => { // everything a person can read, tooltips and placeholders included
  const attrs = [...document.querySelectorAll('[title],[placeholder],[aria-label]')].map(e => [e.title, e.placeholder, e.getAttribute('aria-label')].join(' '));
  const body = document.body.cloneNode(true); body.querySelectorAll('script,style').forEach(e => e.remove());
  return body.textContent + ' ' + attrs.join(' ');
});
const menu = async (page, focusKey, item) => {
  await page.locator(`[data-focus="${focusKey}"]`).click();
  await page.locator('#board-menu button').and(page.getByText(item, { exact: true }).locator('xpath=ancestor-or-self::button')).click();
};
const nameIt = async (page, name) => {
  const field = page.locator('.name-field input, #modal-overlay.open #modal-input'); // folders are named in the list
  await field.fill(name); await field.press('Enter');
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
    const over = id => page.locator(`.board-tab[data-id="${id}"]`).hover();
    await over('b1'); await menu(page, 'more:b:b1', 'Pin to the top');
    await over('b4'); await menu(page, 'more:b:b4', 'Pin to the top');
    const organised = { Pinned: ['Ruins', 'Vanitas'], 'Year 9': [], Gesture: ['Ağıt'], 'My boards': ['Icarus', 'Hands'], Shared: [] };
    assert.deepEqual(await layout(page), organised);
    assert.equal(await page.locator('.board-tab[data-id="b1"] .board-tab-place').textContent(), 'Year 9', 'a pinned board says which folder it is from');
    await menu(page, 'more:b:b4', 'Move down');
    await menu(page, 'more:b:b0', 'Move down');
    await reload(page);
    assert.deepEqual(await layout(page), { ...organised, Pinned: ['Vanitas', 'Ruins'], 'My boards': ['Hands', 'Icarus'] });
    await menu(page, 'more:b:b1', 'Gesture');
    assert.deepEqual([(await layout(page)).Pinned, await page.locator('.board-tab[data-id="b1"] .board-tab-place').textContent()], [['Vanitas', 'Ruins'], 'Gesture'], 'a pinned board stays pinned when its folder changes');
    await menu(page, 'more:b:b1', 'Year 9'); await over('b1'); await menu(page, 'more:b:b1', 'Unpin');
    assert.deepEqual((await layout(page))['Year 9'], ['Vanitas'], 'unpinning puts it back in its folder');
    // The folder under the name of the open board, and naming that is given up.
    await page.locator('.board-tab[data-id="b0"] .board-tab-name').click();
    await page.locator('#board-place').click(); await page.locator('#board-menu').getByRole('menuitemradio', { name: 'Gesture' }).click();
    assert.deepEqual([(await layout(page)).Gesture, await page.locator('#board-place span').textContent()], [['Ağıt', 'Icarus'], 'Gesture']);
    await page.locator('#board-place').click(); assert.equal(await page.locator('#board-menu [aria-checked="true"]').textContent(), 'Gesture');
    await page.locator('#board-menu').getByRole('menuitemradio', { name: 'No folder' }).click();
    assert.deepEqual((await layout(page))['My boards'], ['Hands', 'Icarus']);
    await page.locator('#add-folder-btn').click(); await page.locator('.name-field input').fill('No'); await page.keyboard.press('Escape');
    const gesture = await page.evaluate(() => folders[1].id);
    await page.locator(`[data-folder="${gesture}"]`).hover(); await menu(page, 'more:' + gesture, 'Rename');
    await page.locator('.name-field input').fill('Gesture and pose'); await page.getByRole('button', { name: 'Save', exact: true }).click();
    assert.deepEqual(await page.evaluate(() => folders.map(f => f.name)), ['Year 9', 'Gesture and pose']);
    await page.evaluate(() => { folders[1].name = 'Gesture'; renderTabs(); });

    await page.locator('.folder-toggle', { hasText: 'Year 9' }).click();
    assert.deepEqual((await layout(page))['Year 9'], []);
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
    await menu(page, 'more:' + folder, 'Delete folder, keep its boards');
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
    await page.keyboard.press('Tab'); await page.keyboard.press('Enter'); await page.keyboard.press('Space');
    assert.equal(await page.evaluate(() => boards[0].pinned), true, 'Space pins from the menu');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.focus), 'more:b:a', 'focus survives the redraw');
    await page.keyboard.press('Enter');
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
    await page.locator('#share-btn').click(); await page.locator('#share-leave').click();
    await page.waitForFunction(() => !liveMode && nodes.length === 1);
    assert.equal(await page.evaluate(() => location.search), '', 'leaving goes back to the private board');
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
    assert.deepEqual([await page.locator('#board-title').textContent(), await page.locator('#board-about').textContent()], ['Ayşe, Bora', 'Ruins and memory / Plate one'], 'the people first, then the board and its page');
    assert.deepEqual(await page.locator('.board-tab.page .row-name').allTextContents(), ['Plate one', 'Plate two'], 'its tabs are listed as pages');
    await page.locator('[data-page="r2"] .board-tab-name').click();
    await page.waitForFunction(() => activeBoardId === 'r2' && nodes.length === 2);
    await page.locator('[data-code="ROOMBB"] .board-tab-name').click();
    await page.waitForFunction(() => Live.code === 'ROOMBB' && nodes.length === 1);
    assert.equal(await page.locator('.board-tab.page').count(), 0, 'a single page is simply the board');
    // A board from before the directory existed: reachable by code, then listed.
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
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('.board-tab.shared')].every(row => [...row.querySelectorAll('.row-lead, .row-sub')].every(line => line.scrollWidth <= line.clientWidth + 1 && line.getBoundingClientRect().bottom <= row.getBoundingClientRect().bottom))), true, 'names wrap, and nothing is cut off');
    await page.locator('[data-code="ROOMBB"]').hover();
    await menu(page, 'more:s:ROOMBB', 'Pin to the top');
    await page.locator('[data-code="ROOMAA"]').hover(); await menu(page, 'more:s:ROOMAA', 'New folder…'); await nameIt(page, 'Year 9');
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
    await menu(page, 'more:s:ROOMAA', 'Pin to the top');
    await page.locator('[data-focus="more:s:ROOMBB"]').click();
    const peer = await newPage(base + '/?board=ROOMBB');
    await peer.evaluate(() => Live.setInfo({ name: 'Grief', names: 'Ece' }));
    await page.waitForFunction(() => Shared.find('ROOMBB').name === 'Grief'); await page.waitForTimeout(200);
    assert.equal(await page.locator('#board-menu').isVisible(), true, 'a change by someone else does not close the menu');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('[data-key="s:ROOMBB"] .row-name').textContent === 'Grief');
    assert.equal((await database(peer)).rooms.ROOMBB.boards.g.name, 'Grief', 'a lone page follows the board name');
    assert.equal(await page.locator('[data-key="s:ROOMBB"] .row-online').textContent(), '1 here');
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
    await page.locator('#add-board-btn').click();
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
    assert.deepEqual([await page.locator('#board-title').textContent(), await page.locator('#board-about').textContent()], ['Ayşe', 'Icarus']);
    let lists = await layout(page);
    assert.deepEqual([lists['My boards'], lists.Shared.includes('Icarus')], [['Icarus'], true], 'the private copy stays');
    const code = await page.evaluate(() => Live.code);
    await menu(page, 'more:s:' + code, 'Add a page');
    await page.waitForFunction(() => document.querySelectorAll('.board-tab.page').length === 2);
    const second = await page.evaluate(() => activeBoardId);
    await menu(page, 'more-page:' + second, 'Rename page'); await nameIt(page, 'Sketches');
    await page.waitForFunction(() => document.getElementById('board-about').textContent === 'Icarus / Sketches');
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
    assert.equal(await page.evaluate(() => boardsPanel.inert), false);
    assert.deepEqual(errors, []);
  },

  async 'every screen has room for the board; a phone shows the list first'() {
    const many = Array.from({ length: 60 }, (_, i) => board('b' + i, 'A board with quite a long name ' + i, i === 3 ? [img('i', 4000, 4000, 1)] : []));
    const { page } = await open({ boards: many });
    assert.ok(await page.evaluate(() => canvas.clientHeight > 700 && canvas.clientWidth > 900));
    await page.locator('#library-btn').click();
    assert.ok(await page.evaluate(() => document.getElementById('image-library').offsetWidth) > 900, 'nor the library');
    await page.locator('#library-close').click();
    for (const size of [{ width: 1440, height: 900 }, { width: 1121, height: 800 }, { width: 1024, height: 768 }, { width: 901, height: 700 }, { width: 820, height: 1180 }, { width: 700, height: 900 }]) {
      await page.setViewportSize(size); await page.waitForTimeout(60);
      const seen = await page.evaluate(() => { const box = q => document.querySelector(q).getBoundingClientRect(), list = box('#boards-panel'), board = box('#canvas'), bar = box('#board-bar');
        const out = [...document.querySelectorAll('#board-bar > *, #toolbar button, #boards-foot button, #boards-top > *')].filter(b => b.offsetParent).filter(b => { const r = b.getBoundingClientRect(), p = b.closest('#board-bar, #boards-panel').getBoundingClientRect(); return r.left < p.left - 1 || r.right > p.right + 1; }).map(b => b.id || b.className);
        const mid = box('.bar-mid'), tools = box('#toolbar');
        return { beside: Math.round(list.right) <= Math.round(board.left), under: Math.round(list.top) >= Math.round(board.bottom), share: board.width * board.height / innerWidth / innerHeight, out, clash: mid.right > tools.left + 1, wide: document.documentElement.scrollWidth > innerWidth }; });
      assert.deepEqual([seen.beside, seen.under, seen.out, seen.clash, seen.wide], [size.width > 900, size.width <= 900, [], false, false], JSON.stringify(size));
      assert.ok(seen.share > 0.4, JSON.stringify([size, seen.share]));
    }
    const phone = await open({ boards: many, ...LEGACY(), contents: true, viewport: { width: 390, height: 844 } });
    assert.deepEqual(await phone.page.evaluate(() => [view, getComputedStyle(document.getElementById('main')).visibility]), ['find', 'hidden']);
    await phone.page.locator('[data-key="b:b3"] .board-tab-name').click();
    assert.deepEqual(await phone.page.evaluate(() => [view, activeBoardId, boardsPanel.offsetWidth, nodes[0].getBoundingClientRect().left > 0, nodes[0].getBoundingClientRect().right < innerWidth]), ['board', 'b3', 0, true, true], 'one tap opens a board, with everything in sight');
    await phone.page.locator('#boards-btn').click();
    await phone.page.locator('[data-key="s:ROOMAA"] .board-tab-name').click();
    await phone.page.waitForFunction(() => view === 'board' && Live.code === 'ROOMAA' && nodes.length === 1);
    // An edit made just before going back still reaches the others.
    await phone.page.evaluate(() => { const el = nodeById('p'); el.querySelector('.img-label').textContent = 'Last words'; notifyNodeChanged(el); document.getElementById('boards-btn').click(); });
    await phone.page.waitForFunction(() => view === 'find' && !liveMode);
    const after = await database(phone.page);
    assert.equal(after.rooms.ROOMAA.items.r1.p.label, 'Last words');
    assert.equal(Object.keys(after.rooms.ROOMAA.presence || {}).length, 0, 'the list leaves the shared board');
    assert.equal(await phone.page.locator('.board-tab.active').getAttribute('data-key'), 's:ROOMAA', 'and stays where it was');
    assert.equal(await phone.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'nothing hangs over the side');
    await phone.page.setViewportSize({ width: 1280, height: 800 });
    await phone.page.waitForFunction(() => view === 'home' && getComputedStyle(document.getElementById('main')).visibility === 'visible' && document.querySelectorAll('#home .card').length > 3);
    assert.deepEqual([...phone.errors], []);
  },

  async 'a click opens a board with everything in sight, and looking changes nothing'() {
    const many = [board('a', 'One', [img('i', 5, 5, 1), { id: 't', type: 'text', html: '<b>Notes</b> here', x: 300, y: 5, w: 200, h: 40, z: 2 }]), board('b', 'Two', [img('far', 4000, 4000, 1)]), board('c', 'Empty')];
    const { page, errors } = await open({ boards: many, ...LEGACY(), contents: true });
    assert.deepEqual(await page.evaluate(() => [view, sideOpen, activeBoardId]), ['home', true, 'a'], 'starts on the front page');
    assert.equal(await page.locator('.board-tab.active').count(), 0, 'where no board looks open');
    await page.locator('[data-key="b:b"] .board-tab-name').click();
    assert.deepEqual(await page.evaluate(() => [view, activeBoardId, fitted]), ['board', 'b', true]);
    assert.equal(await page.evaluate(() => { const c = canvas.getBoundingClientRect(), r = nodes[0].getBoundingClientRect(); return r.left > c.left && r.right < c.right && r.top > c.top && r.bottom < c.bottom; }), true);
    await page.evaluate(() => { setZoom(1.3); setPan(12, 34); }); await page.locator('[data-key="b:b"] .board-tab-name').click();
    assert.deepEqual(await page.evaluate(() => [zoom, panX, panY]), [1.3, 12, 34], 'choosing the open board keeps its view');
    assert.equal(await page.locator('#next-btn').isVisible(), false, 'the neighbours are only offered while the list is hidden');
    await page.locator('#boards-btn').click(); await page.locator('#next-btn').click();
    assert.equal(await page.locator('#board-title').textContent(), 'Empty');
    assert.equal(await page.locator('#next-btn').isVisible(), false);
    await page.locator('#prev-btn').click(); await page.locator('#prev-btn').click();
    assert.equal(await page.evaluate(() => activeBoardId), 'a');
    await settled(page); await page.reload(); await ready(page);
    assert.equal(await page.locator('#boards-panel').isVisible(), true, 'the front page always has the list');
    await listed(page); await page.locator('#home .card', { hasText: 'Two' }).first().click();
    assert.equal(await page.locator('#boards-panel').isVisible(), false, 'a hidden list stays hidden beside a board');
    await page.locator('#boards-btn').click(); await listed(page);
    const before = (await database(page)).rooms.ROOMAA;
    await page.locator('[data-key="s:ROOMAA"] .board-tab-name').click();
    await page.waitForFunction(() => Live.code === 'ROOMAA' && nodes.length === 1);
    await page.locator('#boards-btn').click(); await page.locator('#next-btn').click();
    await page.waitForFunction(() => activeBoardId === 'r2' && nodes.length === 2);
    await page.locator('#boards-btn').click(); await page.locator('[data-key="b:a"] .board-tab-name').click();
    const after = (await database(page)).rooms.ROOMAA;
    assert.deepEqual([after.items, after.boards, Object.keys(after.presence || {})], [before.items, before.boards, []]);
    await settled(page);
    assert.deepEqual(await page.evaluate(() => Store.read().then(s => s.boards.map(b => [b.id, b.items.map(i => [i.id, i.x, i.y, i.w, i.type === 'text' ? 0 : i.h])]))), many.map(b => [b.id, b.items.map(i => [i.id, i.x, i.y, i.w, i.id === 't' ? 0 : i.h])]), 'opening and closing boards moves nothing');
    assert.deepEqual(errors, []);
  },

  async 'full screen, the list and Escape; the view keeps its place when the board gets more room'() {
    const { page, errors } = await open({ boards: [board('a', 'A', [img('one', 0, 0, 1), img('two', 900, 500, 2)]), board('b', 'B')], contents: true });
    await row(page, 'b:a').click();
    const seen = () => page.evaluate(() => { const c = canvas.getBoundingClientRect(); return nodes.every(n => { const r = n.getBoundingClientRect(); return r.left >= c.left && r.right <= c.right && r.top >= c.top && r.bottom <= c.bottom; }); });
    const width = () => page.evaluate(() => canvas.clientWidth), narrow = await width();
    await page.locator('#boards-btn').click(); await page.waitForTimeout(50);
    assert.ok(await width() > narrow); assert.equal(await seen(), true, 'fits again without the list');
    await page.locator('#boards-btn').click(); await page.waitForTimeout(50);
    assert.equal(await width(), narrow); assert.equal(await seen(), true);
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
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('[data-color="#f5f0e8"]'), '::before').width), '30px', 'the colours can be seen');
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
    await row(page, 'b:a').click();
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

  async 'the image library keeps the list beside it, and leads back to the boards'() {
    const { page, errors } = await open({ boards: [board('a', 'Mine', [img('x', 0, 0, 1)]), board('b', 'Other')], ...library(), contents: true });
    const look = () => page.evaluate(() => { const box = q => { const r = document.querySelector(q).getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right), r.height > 0]; }; return { list: box('#boards-panel'), library: box('#image-library'), title: box('.app-title')[2], picked: document.querySelectorAll('.board-tab.active').length }; });
    await page.locator('#library-btn').click(); await page.waitForFunction(() => Library.complete() && Library.entries.size === 3);
    let at = await look();
    assert.ok(at.list[2] && at.title && at.library[0] >= at.list[1] - 1 && at.library[0] <= at.list[1], 'the list and the top bar stay, side by side with the library');
    assert.equal(at.picked, 0, 'no board looks open');
    await page.locator('[data-key="b:b"] .board-tab-name').click();
    assert.deepEqual(await page.evaluate(() => [Library.open, view, activeBoardId]), [false, 'board', 'b'], 'a board in the list opens straight from the library');
    await page.locator('[data-key="b:a"] .board-tab-name').click();
    const was = await page.evaluate(() => { setZoom(1.4); setPan(33, -21); return [zoom, panX, panY]; });
    await action(page, '#open-library-btn');
    assert.ok((await look()).list[2], 'also from an open board');
    await page.locator('#library-close').click();
    assert.deepEqual(await page.evaluate(() => [view, zoom, panX, panY]), ['board', ...was], 'closing goes back to the same view of the board');
    await action(page, '#open-library-btn');
    await page.locator('[data-key="s:ROOMTO"] .board-tab-name').click();
    await page.waitForFunction(() => Live.code === 'ROOMTO' && !Library.open);
    await action(page, '#open-library-btn'); await page.locator('#add-board-btn').click();
    assert.deepEqual(await page.evaluate(() => [Library.open, liveMode, view, nodes.length]), [false, false, 'board', 0], 'New board works from the library');
    assert.deepEqual(errors, []);
  },

  async 'library images can be added to any board, or start a new one'() {
    const { page, errors } = await open({ boards: [board('a', 'Mine', [img('x', 0, 0, 5)]), board('b', 'Other', [img('y', 40, 60, 2)])], ...library(), contents: true });
    const pick = async (...labels) => { for (const l of labels) await page.locator('.library-image', { hasText: l }).locator('input').check(); };
    const addTo = async name => { await page.locator('#library-add').click(); await page.locator('#library-add-list').getByRole('button', { name }).click(); await page.waitForFunction(() => !document.querySelector('dialog[open]')); };
    const source = async () => JSON.stringify((await database(page)).rooms.ROOMFR.items);
    await page.locator('#library-btn').click(); await page.waitForFunction(() => Library.complete() && Library.entries.size === 3);
    const before = await source();
    assert.equal(await page.locator('#library-add').isDisabled(), true, 'nothing is chosen yet');

    // the private board behind the library
    await pick('Red', 'Green'); await addTo('Mine');
    assert.match(await page.locator('#library-note').textContent(), /^2 images added to Mine/);
    assert.equal(await page.evaluate(() => Library.selected.size), 0);
    let mine = await page.evaluate(() => ({ items: boards[0].items, nodes: nodes.length, view }));
    assert.deepEqual([mine.items.length, mine.nodes, mine.view], [3, 3, 'home'], 'the canvas behind has them too');
    assert.ok(mine.items.slice(1).every(i => i.y >= 150 + 80 && i.z > 5 && i.src.startsWith('data:image/svg')), 'under what was there, on top, with the full picture');
    assert.ok(Math.abs(mine.items.find(i => i.label === 'Red').h / mine.items.find(i => i.label === 'Red').w - 0.5) < 0.001, 'in proportion');
    // a private board that is not open
    await pick('Blue'); await addTo('Other');
    assert.equal(await page.evaluate(() => boards[1].items.length), 2);

    // a page of a shared board, without joining it
    await pick('Red');
    await page.locator('#library-add').click();
    await page.locator('#library-add-search').fill('target');
    assert.deepEqual(await page.locator('#library-add-list .row-name').allTextContents(), ['Target / First', 'Target / Second'], 'pages are offered one by one');
    await page.evaluate(() => { window.__firebaseFailWrites = true; });
    await page.locator('#library-add-list button').nth(1).click();
    await page.waitForFunction(() => /interrupted/.test(document.getElementById('library-add-status').textContent));
    assert.equal(await page.evaluate(() => Library.selected.size), 1, 'a failure keeps the selection');
    await page.evaluate(() => { window.__firebaseFailWrites = false; });
    await page.locator('#library-add-list button').nth(1).click(); await page.waitForFunction(() => !document.querySelector('dialog[open]'));
    let to = (await database(page)).rooms.ROOMTO;
    const placed = Object.values(to.items.t2).find(i => i.label === 'Red');
    assert.ok(Object.keys(to.items.t2).length === 2 && placed.y >= 150 + 80 && to.imageLibrary.t2[placed.id].hash, 'written with its index record');
    assert.equal(Object.keys(to.items.t1).length, 1, 'the other page is untouched');
    assert.ok(!to.presence && !(await page.evaluate(() => liveMode)), 'nobody appears on the board');
    assert.equal(to.meta.name, 'Target');

    // dragging onto the list: the whole selection, or just the picture that was dragged
    const drag = async (label, key) => { await page.locator('.library-image', { hasText: label }).locator('.library-thumb').dragTo(page.locator(`[data-key="${key}"]`)); await page.waitForFunction(() => !Library.busy && !listDrag && !pendingDrop && /added/.test(document.getElementById('library-note').textContent)); };
    await pick('Red', 'Green'); await drag('Red', 'b:b');
    assert.equal(await page.evaluate(() => boards[1].items.length), 4);
    await pick('Green'); await drag('Blue', 's:ROOMTO');
    assert.deepEqual(await page.evaluate(() => [...Library.selected].length), 1, 'the rest stays chosen');
    assert.equal(Object.keys((await database(page)).rooms.ROOMTO.items.t1).length, 2, 'the first page, when none is given');
    assert.deepEqual(await page.evaluate(() => entries().map(e => e.key).sort()), ['b:a', 'b:b', 's:ROOMFR', 's:ROOMTO'], 'dragging pictures moves no boards');
    await page.locator('#library-note button').click();
    await page.waitForFunction(() => Live.code === 'ROOMTO' && activeBoardId === 't1' && nodes.length === 2 && !Library.open);

    // onto the shared board that is open behind the library
    await action(page, '#open-library-btn'); await page.waitForFunction(() => Library.complete());
    await pick('Red'); await addTo('Target / First');
    await page.waitForFunction(() => nodes.length === 4); // Green was still chosen
    assert.deepEqual(await page.evaluate(() => [Live.code, Library.open, Library.selected.size]), ['ROOMTO', true, 0]);

    // a new board: private when it is not shared
    const rooms = Object.keys((await database(page)).rooms).length;
    await pick('Blue', 'Red', 'Green');
    await page.locator('#library-create').click();
    await page.locator('#library-master-name').fill('Only mine'); await page.locator('#library-master-shared').uncheck();
    assert.equal(await page.locator('#library-master-names').isVisible(), false);
    await page.locator('#library-master-submit').click();
    await page.waitForFunction(() => !Library.open && !liveMode && view === 'board');
    assert.deepEqual(await page.evaluate(() => [boards.find(b => b.id === activeBoardId).name, nodes.length, Object.keys(__firebaseData().rooms).length]), ['Only mine', 3, rooms], 'nothing went online');
    assert.equal(await source(), before, 'the boards the images came from are unchanged');

    await settled(page); await page.reload(); await ready(page);
    assert.deepEqual(await page.evaluate(() => boards.map(b => [b.name, b.items.length])), [['Mine', 3], ['Other', 4], ['Only mine', 3]], 'saved');
    assert.deepEqual(errors, []);
  },

  async 'Images offers this device and the library, and one press adds a picture'() {
    const { page, errors } = await open({ boards: [board('a', 'Mine', [img('x', 0, 0, 5)])], ...library() });
    await page.locator('#upload-btn').click();
    await page.evaluate(async () => { Library.entries.size || await new Promise(r => setTimeout(r, 600)); Library.entries.forEach(e => { e.thumbnail = 'data:image/jpeg;base64,AA'; }); Library.renderQuick(); });
    assert.deepEqual(await page.locator('#lib-grid button').evaluateAll(all => all.map(b => b.getAttribute('aria-label'))), ['Add Blue', 'Add Green', 'Add Red']);
    await page.locator('#lib-search').fill('red');
    await page.locator('#lib-grid button').click();
    await page.waitForFunction(() => nodes.length === 2);
    assert.equal(await page.locator('#lib-pop').isVisible(), false);
    const added = await page.evaluate(() => { const i = boards[0].items.find(i => i.label === 'Red'); return [i.src.startsWith('data:image/svg'), Math.round(i.h / i.w * 100)]; });
    assert.deepEqual(added, [true, 50], 'the full picture, in proportion, saved with the board');
    await page.locator('#upload-btn').click();
    const chooser = page.waitForEvent('filechooser'); await page.locator('#device-btn').click(); await chooser;
    await page.locator('#upload-btn').click(); await page.locator('#lib-all').click();
    assert.equal(await page.evaluate(() => Library.open), true);
    assert.deepEqual(errors, []);
  },

  async 'the front page shows every board with its pictures, and reads only three for each'() {
    const thumb = c => 'data:image/svg+xml;base64,' + Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="3" height="2"><rect width="3" height="2" fill="${c}"/></svg>`).toString('base64');
    const directory = {}, rooms = {};
    for (let i = 0; i < 12; i++) {
      const code = 'ROOM' + String.fromCharCode(65 + i) + 'Q', name = i < 9 ? 'Food & Ethics' : 'Ruins ' + i;
      directory[code] = { name, names: 'Person ' + i, updatedAt: 5000 - i };
      rooms[code] = { meta: { name, libraryVersion: 1 }, boards: { p: { name, bg: '#ffffff', order: 1 } }, items: { p: { big: img('big', 0, 0, 1) } }, imageLibrary: { p: Object.fromEntries(['red', 'green', 'blue', 'pink', 'gray'].slice(0, i === 1 ? 0 : 5).map(c => [c, { hash: c, label: c, thumbnail: thumb(c) }])) } };
    }
    const start = { units: true, contents: true, boards: [board('a', 'Mine', [img('x', 0, 0, 1)]), board('b', 'Blank')], directory, rooms };
    const { context, page, newPage, errors } = await open(start);
    const groups = page => page.evaluate(() => [...document.querySelectorAll('.home-group')].map(g => [g.querySelector('h3').firstChild.textContent, [...g.querySelectorAll('.card')].filter(c => c.offsetParent).length, g.querySelectorAll('.card').length]));
    assert.deepEqual(await groups(page), [['Food and Ethics', 4, 9], ['My boards', 2, 2], ['Other shared boards', 3, 3]], 'one row for each folder, nothing opened yet');
    const cover = name => page.locator('#home .card', { hasText: name }).first().locator('.cover');
    await page.waitForFunction(() => document.querySelectorAll('.home-group .cover img').length >= 9);
    assert.deepEqual([await cover('Person 0').locator('img').count(), await cover('Person 1').locator('img').count(), await cover('Mine').locator('img').count()], [3, 0, 1]);
    const reads = page => page.evaluate(() => __firebaseReads.filter(p => p.startsWith('rooms/')));
    const first = await reads(page);
    assert.ok(first.length && first.every(p => /^rooms\/\w+\/(boards|imageLibrary\/p)$/.test(p)), 'never the boards themselves: ' + first);
    assert.equal(first.some(p => p.includes('ROOMHQ')), false, 'and nothing for boards that are not on screen');
    const saved = async () => { const data = await database(page); Object.values(data.rooms).forEach(r => { if (r.presence && !Object.keys(r.presence).length) delete r.presence; }); return data; }, before = await saved();
    await page.getByRole('button', { name: 'Show all 9' }).click();
    assert.deepEqual((await groups(page))[0], ['Food and Ethics', 9, 9]);
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Show fewer', 'the button keeps the focus');
    // The picture elements stay when the list is drawn again.
    await page.evaluate(() => { document.querySelector('.cover img').marked = 1; renderTabs(); }); assert.equal(await page.evaluate(() => document.querySelector('.cover img').marked), 1);
    await page.locator('#home .card', { hasText: 'Person 7' }).click();
    await page.waitForFunction(() => view === 'board' && Live.code === 'ROOMHQ' && nodes.length === 1);
    assert.equal(await page.locator('#home').isVisible(), false);
    // Back: the shared board is left, and it is the one opened last.
    await page.locator('#home-btn').click(); await page.waitForFunction(() => view === 'home' && !liveMode);
    assert.deepEqual((await groups(page))[0], ['Opened last', 1, 1]);
    assert.deepEqual(await saved(), before, 'looking and going back change nothing');
    // The library opens over the front page, and All boards closes it.
    await page.locator('#library-btn').click(); assert.equal(await page.locator('#home').isVisible(), false);
    await page.locator('#home-btn').click(); assert.deepEqual(await page.evaluate(() => [Library.open, view]), [false, 'home']);
    // A key press meant for a board does nothing here.
    await page.evaluate(() => { document.activeElement.blur(); selectNode(nodes[0]); }); await page.keyboard.press('Delete');
    assert.equal(await page.evaluate(() => nodes.length), 1);
    // Next visit: the pictures are kept in this browser. A changed board is read again.
    await settled(page); await page.evaluate(() => __firebaseUpdate({ 'directory/ROOMAQ/updatedAt': 9000 }));
    const again = await newPage(); await again.waitForFunction(() => document.querySelectorAll('.home-group .cover img').length >= 9);
    const second = await reads(again);
    assert.ok(second.some(p => p.includes('ROOMAQ')) && !second.some(p => p.includes('ROOMCQ')), 'only what changed: ' + second);
    // A link still goes straight to its board, and a new board opens at once.
    const link = await newPage(base + '/?room=ROOMCQ'); await link.waitForFunction(() => view === 'board' && Live.code === 'ROOMCQ' && nodes.length === 1);
    await again.locator('#add-board-btn').click(); assert.deepEqual(await again.evaluate(() => [view, boards.length]), ['board', 3]);
    assert.deepEqual(errors, []);
  },

  async 'boards with similar names are in the folder of their unit, for everyone'() {
    const names = { AA: ['Animals & Ethics', 'Ada'], BB: ['Food', 'Bo'], CC: ['Images, Mediation and Modernity', ''], DD: ['Food & Ethics (New)', 'Dee'], EE: ['Narrrative, Myth, and Allegory', 'Eve'], FF: ['narrative, myth, allegory', 'Fay'], GG: ['Board 1', ''], HH: ['Business ethics in the modern world', 'Hal'], II: ['The Flood', 'Ivy'], JJ: ['FOOD AND ETHICS', 'Jo'] };
    const directory = Object.fromEntries(Object.entries(names).map(([c, [name, names]], i) => ['ROOM' + c, { name, names, updatedAt: 1000 - i }]));
    const rooms = Object.fromEntries(Object.keys(directory).map(c => [c, { meta: { name: directory[c].name, libraryVersion: 1 }, boards: { p: { name: directory[c].name, bg: '#ffffff', order: 1 } } }]));
    const { page, errors } = await open({ units: true, boards: [board('a', 'Notes'), board('b', 'Myth and allegory')], directory, rooms });
    const FOOD = 'Food and Ethics', MYTH = 'Narrative, Myth, and Allegory', IMAGES = 'Images, Mediation, and Modernity';
    const where = () => page.evaluate(() => Object.fromEntries([...folders.map(f => [f.name, f.id]), ['mine', 'mine'], ['shared', 'shared']].map(([n, id]) => [n, shownIn(id).map(e => e.names || e.name)])));
    const start = { [FOOD]: ['Ada', 'Bo', 'Dee', 'Jo'], [MYTH]: ['Myth and allegory', 'Eve', 'Fay'], [IMAGES]: ['Images, Mediation and Modernity'], mine: ['Notes'], shared: ['Board 1', 'Hal', 'Ivy'] };
    assert.deepEqual(await where(), start);
    const before = JSON.stringify((await database(page)).directory), id = await page.evaluate(() => folders[0].id);
    const bar = page.locator(`[data-focus="folder:${id}"]`), rows = page.locator(`[data-where="${id}"] .board-tab`);
    assert.deepEqual([await bar.getAttribute('aria-expanded'), await bar.locator('.folder-count').textContent()], ['false', '4 boards']);
    await bar.click();
    assert.deepEqual(await rows.evaluateAll(all => all.map(r => [...r.querySelectorAll('.row-lead, .row-sub')].map(x => x.textContent).join(' | '))), ['Ada | Animals & Ethics', 'Bo | Food', 'Dee | Food & Ethics (New)', 'Jo'], 'only a name that adds something is repeated');
    // What someone chooses comes before the name.
    const out = key => page.locator(`[data-key="${key}"]`).hover();
    await out('s:ROOMAA'); await menu(page, 'more:s:ROOMAA', 'No folder');
    await out('s:ROOMBB'); await menu(page, 'more:s:ROOMBB', IMAGES);
    await out('s:ROOMDD'); await menu(page, 'more:s:ROOMDD', 'Pin to the top');
    const moved = { ...start, [FOOD]: ['Jo'], shared: ['Ada', 'Board 1', 'Hal', 'Ivy'] };
    const sorted = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, [...v].sort()]));
    moved[IMAGES] = ['Bo', 'Images, Mediation and Modernity'];
    assert.deepEqual(sorted(await where()), sorted(moved));
    assert.equal(await page.locator('[data-code="ROOMDD"] .board-tab-place').textContent(), FOOD);
    await reload(page); assert.deepEqual(sorted(await where()), sorted(moved), 'and is remembered');
    await menu(page, 'more:s:ROOMDD', 'Unpin'); assert.deepEqual((await where())[FOOD], ['Dee', 'Jo'], 'newest first again');
    // An order made by hand stays.
    await page.evaluate(id => moveEntry('s:ROOMDD', id, null, true), id); assert.deepEqual((await where())[FOOD], ['Jo', 'Dee']);
    // Opening or renaming a board opens its folder, and closing the folder is respected.
    const myth = await page.evaluate(() => folders[1].id), open2 = () => page.locator(`[data-focus="folder:${myth}"]`).getAttribute('aria-expanded');
    assert.equal(await open2(), 'false');
    await page.evaluate(() => Live.join('ROOMEE')); await page.waitForFunction(() => activeBoardId === 'p');
    assert.deepEqual([await open2(), await page.locator('#board-place span').textContent(), await page.locator('#board-about').textContent()], ['true', MYTH, '']);
    await page.locator(`[data-focus="folder:${myth}"]`).click(); assert.equal(await open2(), 'false');
    await unshare(page);
    // A deleted folder stays away and gives its boards back; the units of someone else are untouched.
    await page.locator(`[data-folder="${id}"]`).hover(); await menu(page, 'more:' + id, 'Delete folder, keep its boards');
    await reload(page);
    assert.deepEqual([await page.evaluate(() => folders.map(f => f.name)), (await where()).shared.includes('Jo')], [[MYTH, IMAGES], true]);
    await page.locator('#add-folder-btn').click(); await nameIt(page, 'Food & ethics');
    assert.deepEqual((await where())['Food & ethics'].sort(), ['Dee', 'Jo'], 'made again, it fills again');
    assert.equal(JSON.stringify((await database(page)).directory), before, 'nothing about folders is sent to the class');
    // Folders someone already made are used, not doubled.
    const old = await open({ units: true, boards: [board('a', 'A')], directory, rooms, init: () => { if (!localStorage.once) { localStorage.once = 1; localStorage.setItem('constellation_workspace_meta', JSON.stringify({ folders: [{ id: 'f1', name: 'Origins and Ancestral Memory' }, { id: 'f2', name: 'Food & Ethics' }], shared: [{ code: 'ROOMII', name: 'The Flood', names: 'Ivy', folderId: 'f1' }] })); } } });
    assert.deepEqual(await old.page.evaluate(() => folders.map(f => [f.name, shownIn(f.id).length])), [['Origins and Ancestral Memory', 1], ['Food & Ethics', 4], [MYTH, 2], [IMAGES, 1]]);
    assert.deepEqual([...errors, ...old.errors], []);
  },

  async 'boards with the same name are told apart by topic and person'() {
    const day = 86400000, now = Date.now(), dir = (name, names, d) => ({ name, names, updatedAt: now - d * day });
    const { page, errors } = await open({ boards: [board('a', 'Mine')], contents: true, directory: {
      AAAA22: dir('Food and Ethics', 'Priya', 1), BBBB22: dir('food & ethics', 'Hana & Ruth', 2), CCCC22: dir('Myth', 'Otto', 3), DDDD22: dir('Food and Ethics (New)', 'Milo', 40) } });
    const shared = () => page.evaluate(() => [...document.querySelectorAll('[data-where=shared] :is(.topic, .board-tab)')].map(el => el.matches('.topic') ? '# ' + el.querySelector('.folder-name').textContent : [...el.querySelectorAll('.row-lead, .row-sub')].map(x => x.textContent).join(' | ')));
    assert.deepEqual(await shared(), ['# Food and Ethics', 'Priya', 'Hana & Ruth', 'Milo | Food and Ethics (New)', '# Other boards', 'Otto | Myth']);
    assert.match(await page.locator('[data-key="s:BBBB22"] .board-tab-name').textContent(), /Hana & Ruth.*shared board.*food & ethics/, 'the full name is still read aloud');
    const topic = page.locator('.topic .folder-toggle').first();
    assert.equal(await topic.locator('.folder-count').textContent(), '3 boards');
    await topic.click(); const closed = ['# Food and Ethics', '# Other boards', 'Otto | Myth'];
    assert.deepEqual(await shared(), closed, 'a group closes like a folder');
    await settled(page); await page.reload(); await ready(page); await listed(page);
    assert.deepEqual(await shared(), closed, 'and stays closed');
    await page.locator('#boards-search').fill('priya'); assert.deepEqual(await shared(), ['Priya | Food and Ethics'], 'search looks inside closed groups');
    await page.locator('#boards-search').press('Escape'); await topic.click();
    await page.locator('.list-sort select').selectOption('newest');
    assert.deepEqual((await shared()).filter(x => x[0] === '#'), ['# Last 7 days', '# ' + new Date(now - 40 * day).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })]);
    await page.locator('.list-sort select').selectOption('person');
    assert.deepEqual((await shared()).map(x => x.split(' | ')[0]), ['Hana & Ruth', 'Milo', 'Otto', 'Priya']);
    await settled(page); await page.reload(); await ready(page); await listed(page);
    assert.equal(await page.locator('.list-sort select').inputValue(), 'person', 'the choice is remembered');
    await page.locator('#boards-search').fill('hana'); assert.deepEqual(await shared(), ['Hana & Ruth | food & ethics']);
    assert.deepEqual(errors, []);
  },

  async 'without a mouse: items are reached, moved, resized, edited and removed; dialogs keep the focus'() {
    const text = { id: 't', type: 'text', html: 'Hello', x: 300, y: 0, w: 200, h: 40, z: 2 };
    const { page, errors } = await open({ boards: [board('a', 'Mine', [img('One', 0, 0, 1), text, img('', 3000, 0, 3, { id: 'far' })])] });
    await page.evaluate(() => setBoardsOpen(false)); await settled(page);
    const item = id => page.evaluate(id => { const n = nodeById(id); return [n.offsetLeft, n.offsetTop, n.offsetWidth, n.style.zIndex]; }, id);
    assert.deepEqual(await page.evaluate(() => nodes.map(n => [n.getAttribute('aria-label'), n.querySelector('img')?.alt])), [['Image: One', 'One'], ['Text: Hello', null], ['Image: no caption yet', 'Image without a caption']].map(x => x[1] === null ? [x[0], undefined] : x));
    await page.locator('#more-btn').focus(); await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.id), 'One', 'Tab goes from the bar to the first item');
    await page.keyboard.press('Tab'); assert.equal(await page.evaluate(() => document.activeElement.dataset.id), 't');
    await page.keyboard.press('Tab');
    assert.ok(await page.evaluate(() => { const r = document.activeElement.getBoundingClientRect(), c = canvas.getBoundingClientRect(); return document.activeElement.dataset.id === 'far' && r.left >= c.left && r.right <= c.right && !canvas.scrollLeft; }), 'an item outside the view is brought into it');
    assert.deepEqual([(await item('One'))[3], (await item('far'))[3]], ['1', '3'], 'going through the items changes nothing');
    await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('ArrowRight'); await page.keyboard.press('Shift+ArrowDown'); await page.keyboard.press('+');
    assert.deepEqual((await item('One')).slice(0, 3), [10, 1, 220]);
    await page.keyboard.press('Enter'); await page.keyboard.type(' more');
    assert.equal(await page.evaluate(() => document.activeElement.className), 'cap-inp'); await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Image: One more', 'Escape goes back to the item');
    await page.waitForTimeout(500); await settled(page);
    assert.deepEqual(await page.evaluate(() => { const i = boards[0].items.find(i => i.id === 'One'); return [i.x, i.y, i.w, i.label]; }), [10, 1, 220, 'One more'], 'saved');
    await page.evaluate(() => nodeById('t').focus()); await page.keyboard.press('Enter'); await page.keyboard.press('Escape');
    const bold = page.locator('.canvas-node.selected .bold-btn'); await bold.focus(); await page.keyboard.press('Enter');
    assert.equal(await bold.getAttribute('aria-pressed'), 'true', 'bold works from the keyboard');
    await page.evaluate(() => nodeById('One').focus()); await page.keyboard.press('Delete');
    assert.deepEqual(await page.evaluate(() => [nodes.length, document.activeElement.dataset.id]), [2, 't'], 'the next item gets the focus');

    await page.locator('#more-btn').focus(); await page.keyboard.press('Enter'); await page.keyboard.press('Enter');
    await page.locator('#modal-overlay.open').waitFor(); await page.waitForTimeout(80);
    for (let i = 0; i < 5; i++) { await page.keyboard.press('Tab'); assert.ok(await page.evaluate(() => !!document.activeElement.closest('[role=dialog][aria-modal=true]')), 'focus stays in the dialog'); }
    await page.locator('#modal-input').press('Escape'); assert.equal(await page.locator('#modal-overlay.open').count(), 0);
    assert.deepEqual(errors, []);
  },

  async 'fingers: one drags an image or the board, two move and zoom it, and the list is under the board'() {
    const { context, page, errors } = await open({ boards: [board('a', 'A', [img('one', 100, 100, 1)]), board('b', 'B')], contents: true, touch: true, viewport: { width: 820, height: 1180 } });
    const cdp = await context.newCDPSession(page), points = list => list.map(([x, y], id) => ({ x, y, id }));
    const touch = async (type, list) => { await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points(list) }); await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))); };
    await row(page, 'b:a').tap();
    await page.locator('#boards-btn').tap(); await page.waitForTimeout(60); // the whole height for the board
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
    await page.locator('#boards-btn').tap(); await page.waitForTimeout(60);
    assert.ok(await page.evaluate(() => boardsPanel.getBoundingClientRect().top >= canvas.getBoundingClientRect().bottom && canvas.clientHeight > 450), 'the list comes back under the board');
    await page.locator('[data-key="b:b"] .board-tab-name').tap();
    assert.deepEqual([await page.evaluate(() => activeBoardId), await page.locator('#boards-panel').isVisible()], ['b', true]);
    await page.locator('[data-focus="more:b:b"]').tap(); await page.locator('#board-menu').getByRole('menuitem', { name: 'Pin to the top' }).tap();
    assert.deepEqual((await layout(page)).Pinned, ['B'], 'the menu of a board needs no hovering');
    const small = await page.evaluate(() => [...document.querySelectorAll('#board-bar button, #boards-panel button, #zoom button')].filter(b => b.offsetParent && (b.offsetHeight < 44 && !['board-title', 'board-place'].includes(b.id) || b.offsetWidth < 44)).map(b => b.id));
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
