'use strict';
Omr.setTemplate(/*TEMPLATE*/null);
const $ = (s, r = document) => r.querySelector(s), L5 = [...'ABCDE'];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const newKey = name => ({ name, ans: Array(50).fill(''), mode: Array(50).fill('all'), check: [], img: null });
const blankState = () => ({ v: 1, title: '', pts: 1, active: 0, keys: [newKey('A')], roster: null, log: [], nextId: 1 });
let S = blankState(), sheets = [], tab = 'scan', busy = null, rvType = 'all', msg = null;

/* ---------- saving (this computer only) ---------- */
let db = null;
const openDb = () => new Promise(res => {
  try {
    const r = indexedDB.open('scantron-grader', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('meta'); r.result.createObjectStore('sheets', { keyPath: 'id' }); };
    r.onsuccess = () => res(r.result); r.onerror = () => res(null);
  } catch { res(null); }
});
const saveNote = t => $('#saved').textContent = t;
function tx(fn) {
  if (!db) { saveNote('Autosave is off in this browser. Use Save to file.'); return; }
  const t = db.transaction(['meta', 'sheets'], 'readwrite');
  fn(t.objectStore('meta'), t.objectStore('sheets'));
  t.oncomplete = () => saveNote('Saved on this computer');
  t.onabort = t.onerror = () => saveNote('Autosave failed. Use Save to file.');
}
const saveMeta = () => tx(m => m.put(S, 'state'));
const saveSheet = s => tx((m, st) => { st.put(s); m.put(S, 'state'); });
const saveAll = () => tx((m, st) => { st.clear(); sheets.forEach(s => st.put(s)); m.put(S, 'state'); });
const wait = r => new Promise((a, b) => { r.onsuccess = () => a(r.result); r.onerror = () => b(r.error); });

/* ---------- grading ---------- */
const marksOf = (s, q) => s.edits[q] ?? s.rows[q].marks;
const keyOf = s => S.keys[s.key] || S.keys[0];
const graded = (k, q) => k.mode[q] === 'free' || !!k.ans[q];
const hasKey = k => k.ans.some(Boolean);
function correct(k, q, m) {
  if (k.mode[q] === 'free') return true;
  if (k.mode[q] === 'any') return !!m && [...m].every(c => k.ans[q].includes(c));
  return m === k.ans[q];
}
function pending(s, q) {
  const f = s.rows[q].flag, k = keyOf(s);
  if (!f || s.ok[q] || (hasKey(k) && !graded(k, q)) || k.mode[q] === 'free') return false;
  return !(f === 'multi' && k.ans[q].length > 1); // two clear marks are expected on a multi-answer question
}
function score(s) {
  const k = keyOf(s); let right = 0, of = 0;
  for (let q = 0; q < 50; q++) if (graded(k, q)) { of++; if (correct(k, q, marksOf(s, q))) right++; }
  return { right, of, pts: right * S.pts, max: of * S.pts, pct: of ? 100 * right / of : 0 };
}
const todo = () => { const o = []; for (const s of sheets) for (let q = 0; q < 50; q++) if (pending(s, q)) o.push({ s, q, f: s.rows[q].flag }); return o; };
const named = s => s.name || s.noName;
const dupes = () => { const m = new Map(); sheets.forEach(s => { if (s.name) { const k = s.rid ?? s.name.toLowerCase(); m.set(k, [...(m.get(k) || []), s]); } }); return new Set([...m.values()].filter(a => a.length > 1).flat()); };
const num = x => +x.toFixed(2);

/* ---------- reading files ---------- */
const canvasOf = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
function grayOf(c) {
  const d = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data, g = new Uint8Array(c.width * c.height);
  for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8;
  return g;
}
const LONG = 2400;
async function* pagesOf(file) {
  if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') {
    const doc = await pdfjsLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false, isOffscreenCanvasSupported: false, disableFontFace: true }).promise;
    try {
      for (let i = 1; i <= doc.numPages; i++) {
        try {
          const page = await doc.getPage(i), v1 = page.getViewport({ scale: 1 }), vp = page.getViewport({ scale: LONG / Math.max(v1.width, v1.height) });
          const c = canvasOf(Math.round(vp.width), Math.round(vp.height)), x = c.getContext('2d', { willReadFrequently: true });
          x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
          await page.render({ canvasContext: x, viewport: vp }).promise;
          let bw = false;
          try {
            const ops = await page.getOperatorList(), O = pdfjsLib.OPS;
            ops.fnArray.forEach((f, n) => {
              if (f === O.paintImageMaskXObject) bw = true;
              if (f === O.paintImageXObject) { const id = ops.argsArray[n][0], st = id.startsWith('g_') ? page.commonObjs : page.objs; if (st.has(id) && st.get(id)?.kind === 1) bw = true; }
            });
          } catch { /* only used for a warning */ }
          page.cleanup();
          yield { canvas: c, page: i, of: doc.numPages, bw };
        } catch (e) { yield { error: 'This page could not be opened (' + e.message + ').', page: i, of: doc.numPages }; }
      }
    } finally { doc.destroy(); }
  } else {
    let b; try { b = await createImageBitmap(file); } catch { throw new Error('Not a file type this can open. Use PDF, JPG or PNG.'); }
    const k = Math.min(1, 3000 / Math.max(b.width, b.height)), c = canvasOf(Math.round(b.width * k), Math.round(b.height * k)), x = c.getContext('2d', { willReadFrequently: true });
    x.imageSmoothingQuality = 'high'; x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(b, 0, 0, c.width, c.height); b.close();
    let bw = false;
    if (k === 1) { const g = grayOf(c); let mid = 0; for (let i = 0; i < g.length; i += 7) if (g[i] > 30 && g[i] < 225) mid++; bw = mid / (g.length / 7) < 0.0005; }
    yield { canvas: c, page: 1, of: 1, bw };
  }
}
const rectUrl = r => { const c = canvasOf(r.w, r.h), x = c.getContext('2d'), d = x.createImageData(r.w, r.h); for (let i = 0; i < r.data.length; i++) { d.data[i * 4] = d.data[i * 4 + 1] = d.data[i * 4 + 2] = r.data[i]; d.data[i * 4 + 3] = 255; } x.putImageData(d, 0, 0); return c.toDataURL('image/jpeg', 0.75); };
const thumb = c => { const k = 420 / Math.max(c.width, c.height), t = canvasOf(c.width * k, c.height * k); t.getContext('2d').drawImage(c, 0, 0, t.width, t.height); return t.toDataURL('image/jpeg', 0.6); };
const breathe = () => new Promise(r => setTimeout(r));

function toKey(k, r) { k.ans = r.rows.map(x => x.marks); k.mode = Array(50).fill('all'); k.check = r.rows.map((x, i) => x.flag === 'erasure' || x.flag === 'faint' ? i : -1).filter(i => i >= 0); k.img = rectUrl(r.rect); }
function addSheet(r, file, page, ord) {
  const s = { id: S.nextId++, file, page, ord, key: S.active, rows: r.rows, edits: {}, ok: {}, name: '', rid: null, noName: false, img: rectUrl(r.rect) };
  sheets.push(s); return s;
}
async function readFiles(files, asKey) {
  if (busy) return;
  files = [...files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  busy = { text: 'Opening files', done: 0, of: 0, stop: false }; const ver = S.active;
  const rep = { pages: 0, sheets: 0, notes: [], bw: false, low: false }; let keyDone = false;
  const skip = (o, file, page, why) => { S.log.push({ file, page, why, ...o }); };
  render();
  for (const f of files) {
    try {
      for await (const p of pagesOf(f)) {
        if (busy.stop) break;
        const tagv = `${f.name}|${f.size}|${f.lastModified}|${p.page}`;
        busy.text = `${f.name}: page ${p.page} of ${p.of}`; busy.done = p.page; busy.of = p.of; tick(); await breathe();
        rep.pages++;
        if (p.error) { skip({}, f.name, p.page, p.error); continue; }
        if (!asKey && sheets.some(s => s.src === tagv)) { rep.notes.push(`${f.name} page ${p.page} was already added, so it was skipped.`); continue; }
        const g = grayOf(p.canvas), found = Omr.analyze(g, p.canvas.width, p.canvas.height), good = found.filter(r => !r.rejected);
        if (p.bw) rep.bw = true;
        if (good.some(r => r.pitch < 22)) rep.low = true;
        if (found.some(r => r.rejected) || !good.length) skip({ img: thumb(p.canvas) }, f.name, p.page, 'No readable 882-E answer side was found on this page.');
        good.forEach((r, ord) => {
          const k = S.keys[ver], ans = r.rows.map(x => x.marks).join();
          if (asKey) { if (!keyDone) { toKey(k, r); keyDone = true; rep.key = true; } return; }
          if (r.keyMark && !hasKey(k)) { toKey(k, r); rep.notes.push(`${f.name} page ${p.page} has its KEY box filled in, so it became the answer key.`); return; }
          if (r.keyMark && ans === k.ans.join()) { rep.notes.push(`${f.name} page ${p.page} is another copy of the key, so it was not graded.`); return; }
          if (r.rows.every(x => x.flag === 'blank')) { skip({ keep: { rows: r.rows, img: rectUrl(r.rect), ord, key: ver, src: tagv } }, f.name, p.page, 'Every question is blank. This is probably the back of a sheet.'); return; }
          if (r.keyMark) rep.notes.push(`${f.name} page ${p.page} has its KEY box filled in but does not match the key. It was graded as a student. Check it.`);
          const s = addSheet(r, f.name, p.page, ord); s.key = ver; s.src = tagv; rep.sheets++;
        });
        p.canvas.width = 0;
      }
    } catch (e) { rep.notes.push(`${f.name}: ${e.message}`); rep.bad = true; }
    if (busy.stop) break;
  }
  const stopped = busy.stop; busy = null;
  let t;
  if (asKey) t = rep.key ? `Key read. Check it against your sheet below${S.keys[ver].check.length ? `, starting with the highlighted question${S.keys[ver].check.length > 1 ? 's' : ''}` : ''}.` : 'No key could be read from that file. ' + (rep.notes[0] || 'Make sure the whole sheet is in the picture.');
  else t = `${stopped ? 'Stopped. ' : ''}Read ${rep.sheets} answer sheet${rep.sheets === 1 ? '' : 's'} from ${rep.pages} page${rep.pages === 1 ? '' : 's'}.`;
  const notes = asKey ? [] : rep.notes;
  if (rep.bw) notes.push('These scans are pure black and white, which can erase light pencil marks. Rescan in grayscale at 200 to 300 dpi if you can.');
  if (rep.low) notes.push('These scans are low resolution. 200 to 300 dpi reads more reliably.');
  msg = { t, notes, w: notes.length > 0 || rep.bad || (asKey && !rep.key) };
  saveAll(); render();
}
function tick() { const p = $('#prog'); if (p) { p.max = busy.of; p.value = busy.done; $('#progt').textContent = busy.text; } }

/* ---------- pictures ---------- */
const R = Omr.RECT, px = u => (u - R.u0) * R.s, py = v => (v - R.v0) * R.s;
const loadImg = src => new Promise(r => { const i = new Image(); i.onload = () => r(i); i.onerror = () => r(null); i.src = src; });
async function drawRow(c, s, q) {
  const im = await loadImg(s.img); if (!im) return; const x0 = px(1.2), y0 = py(q + 1 - 1.6), w = px(12.7) - x0, h = 3.2 * R.s;
  c.width = w * 2; c.height = h * 2; const x = c.getContext('2d'); x.drawImage(im, x0, y0, w, h, 0, 0, c.width, c.height);
  x.fillStyle = 'rgba(243,246,244,.62)'; const a = 1.05 * R.s * 2, b = 2.15 * R.s * 2; x.fillRect(0, 0, c.width, a); x.fillRect(0, b, c.width, c.height - b);
}
async function drawName(c, s) {
  const im = await loadImg(s.img); if (!im) return; const x0 = 380, y0 = 668, w = 140, h = 455, k = 2;
  c.width = h * k; c.height = w * k; const x = c.getContext('2d'); x.translate(0, c.height); x.rotate(-Math.PI / 2); x.drawImage(im, x0, y0, w, h, 0, 0, w * k, h * k);
}
async function drawSheet(c, s) {
  const im = await loadImg(s.img); if (!im) return; c.width = R.w * R.s; c.height = R.h * R.s; const x = c.getContext('2d'), k = keyOf(s); x.drawImage(im, 0, 0);
  if (!hasKey(k)) return; x.lineWidth = 3;
  for (let q = 0; q < 50; q++) if (graded(k, q)) {
    const m = marksOf(s, q), ok = correct(k, q, m);
    for (let i = 0; i < 5; i++) {
      const on = m.includes(L5[i]), kk = k.ans[q].includes(L5[i]); if (!on && !(kk && !ok)) continue;
      x.strokeStyle = on ? ok || kk ? '#1d7a52' : '#c0392b' : '#1d7a52'; x.setLineDash(on ? [] : [5, 4]); x.strokeRect(px(Omr.COL_U[i]) - 20, py(q + 1) - 10, 40, 20);
    }
  }
}

/* ---------- screens ---------- */
const TABS = [['scan', 'Scan'], ['key', 'Key'], ['review', 'Check marks'], ['names', 'Names'], ['results', 'Results']];
function render() {
  const n = { scan: sheets.length, key: S.keys.filter(hasKey).length ? '✓' : '', review: todo().length, names: sheets.filter(s => !named(s)).length + dupes().size, results: '' };
  $('#nav').innerHTML = TABS.map(([id, t]) => `<button data-tab="${id}" class="${tab === id ? 'on' : ''}">${t}${n[id] ? `<span class="n ${id === 'review' || id === 'names' ? 'w' : ''}">${n[id]}</span>` : ''}</button>`).join('');
  if ($('#title') !== document.activeElement) $('#title').value = S.title;
  $('#main').innerHTML = (msg ? `<div class="msg ${msg.w ? 'w' : ''}" role="status">${esc(msg.t)}${msg.notes?.length ? '<ul style="margin:6px 0 0;padding-left:20px">' + msg.notes.slice(0, 12).map(x => `<li>${esc(x)}</li>`).join('') + (msg.notes.length > 12 ? `<li>and ${msg.notes.length - 12} more</li>` : '') + '</ul>' : ''}</div>` : '')
    + (busy ? `<div class="card"><div class="row"><span id="progt" style="flex:1">${esc(busy.text)}</span><button data-act="stop">Stop</button></div><progress id="prog" max="1" value="0"></progress></div>` : '') + SCREENS[tab]();
  AFTER[tab]?.();
}
const verPick = (attr, v) => `<select ${attr} aria-label="Version">${S.keys.map((k, i) => `<option value="${i}" ${i === v ? 'selected' : ''}>Version ${esc(k.name)}</option>`).join('')}</select>`;
const SCREENS = {
  scan: () => `<div class="drop" id="drop"><h2>Drop scanned answer sheets here</h2><p class="mute">PDF, JPG or PNG. One long PDF is fine, and so are two sheets side by side or upside-down pages.<br>Scan in grayscale at 200 to 300 dpi. Nothing leaves this computer.</p>
    <div class="row" style="justify-content:center">${S.keys.length > 1 ? 'These sheets are ' + verPick('data-active', S.active) : ''}<button class="p" data-act="pick" ${busy ? 'disabled' : ''}>Choose files</button></div></div>
    ${sheets.length ? `<p style="margin-top:14px">${sheets.length} sheet${sheets.length > 1 ? 's' : ''} loaded. ${hasKey(S.keys[0]) ? '' : '<b>There is no key yet.</b> Add it on the Key tab. '}Compare this count with your paper stack.</p>` : `<p class="mute" style="margin-top:14px">You can put the key sheet in the same stack. If its KEY box is filled in, it is recognized automatically.</p>`}
    ${S.log.length ? `<div class="card" style="margin-top:16px"><div class="row"><h2 style="flex:1">Pages not graded (${S.log.length})</h2><button data-act="clearlog">Clear list</button></div>${S.log.map((l, i) => `<div class="row" style="border-top:1px solid var(--line);padding:10px 0">${l.img || l.keep ? `<img src="${l.img || l.keep.img}" alt="Page" style="height:110px;border:1px solid var(--line)">` : ''}<div style="flex:1"><b>${esc(l.file)}, page ${l.page}</b><br>${esc(l.why)}</div>${l.keep ? `<button data-keep="${i}">Grade it anyway</button>` : ''}</div>`).join('')}</div>` : ''}`,
  key: () => {
    const k = S.keys[S.active];
    return `<div class="card"><div class="row"><h2>Answer key</h2>${S.keys.length > 1 ? verPick('data-active', S.active) : ''}<span style="flex:1"></span><button class="p" data-act="pickkey" ${busy ? 'disabled' : ''}>Read key from a scan or photo</button><button data-act="addver">Add version</button>${S.keys.length > 1 ? '<button data-act="delver">Remove version</button>' : ''}</div>
    <p class="mute">Click letters to change the key. Questions left empty are not graded. When a question has more than one answer, students must mark all of them and nothing else, with no partial credit, unless you change its rule.</p>
    <div class="row"><label>Points per question <input type="number" id="pts" min="0" step="any" value="${S.pts}" style="width:80px"></label><span id="keysum" class="mute"></span></div></div>
    <div class="${k.img ? 'two' : ''}"><div class="card"><div class="keygrid" id="kg">${k.ans.map((_, q) => kq(k, q)).join('')}</div></div>${k.img ? `<div class="card"><img class="sheet" src="${k.img}" alt="Scanned key"></div>` : ''}</div>`;
  },
  review: () => {
    const all = todo(), by = { erasure: [], faint: [], multi: [], blank: [] }; all.forEach(x => by[x.f].push(x));
    if (rvType !== 'all' && !by[rvType].length) rvType = 'all';
    const list = rvType === 'all' ? [...by.erasure, ...by.faint, ...by.multi, ...by.blank] : by[rvType], show = list.slice(0, 25);
    if (!all.length) return `<div class="card"><h2>Nothing to check</h2><p class="mute">${sheets.length ? 'Every unclear mark has been settled.' : 'Unclear marks will show up here after you scan.'}</p></div>`;
    return `<h2>${all.length} unclear mark${all.length > 1 ? 's' : ''} to check</h2><p class="mute">Press <kbd>A</kbd> to <kbd>E</kbd> to change the reading and <kbd>Enter</kbd> to accept it and move on.</p>
    <div class="row" style="margin-bottom:12px">${[['all', 'All', all], ...Object.entries(by).map(([t, a]) => [t, FL[t][0], a])].filter(x => x[2].length).map(([t, l, a]) => `<button data-rv="${t}" class="${rvType === t ? 'p' : ''}">${l} (${a.length})</button>`).join('')}<span style="flex:1"></span>${rvType !== 'all' ? `<button data-act="acceptall">Accept all ${list.length} as read</button>` : ''}</div>
    ${show.map(({ s, q, f }) => `<div class="card rv" tabindex="0" data-s="${s.id}" data-q="${q}"><canvas></canvas><div><div class="row"><b>Question ${q + 1}</b><span class="tag w">${FL[f][0]}</span><span class="mute">${esc(who(s))}</span></div><p class="mute">${FL[f][1]}</p><div class="row">${bub(marksOf(s, q))}<button class="p" data-act="ok">Accept</button><button data-sheet="${s.id}">See sheet</button></div></div></div>`).join('')}${list.length > 25 ? `<p class="mute">${list.length - 25} more after these.</p>` : ''}`;
  },
  names: () => {
    const d = dupes(), need = sheets.filter(s => !named(s)), show = [...d, ...need.slice(0, 15)];
    return `<div class="card"><div class="row"><h2 style="flex:1">Match sheets to students</h2><button data-act="roster">${S.roster ? 'Replace roster' : 'Load roster (CSV)'}</button>${S.roster ? '<button data-act="noroster">Remove roster</button>' : ''}</div>
    <p class="mute">${S.roster ? `${S.roster.list.length} students loaded. Type a few letters of any part of the name, then press Enter.` : 'Load the gradebook file you export from Canvas to get name suggestions and a file you can import back. A plain list of names works too. You can also just type names.'}</p>
    ${S.roster && sheets.length ? missing() : ''}</div>
    ${!sheets.length ? '' : show.length ? `<p><b>${need.length}</b> of ${sheets.length} sheets still need a name.${d.size ? ` <span class="tag x">${d.size} sheets share a student</span>` : ''}</p>` + show.map(s => nameCard(s, d.has(s))).join('') : '<div class="card"><b>Every sheet has been matched.</b> To change one, open it from Results.</div>'}`;
  },
  results: () => {
    if (!sheets.length) return '<div class="card"><h2>No results yet</h2><p class="mute">Scan some answer sheets first.</p></div>';
    if (!S.keys.some(hasKey)) return '<div class="card"><h2>No key yet</h2><p class="mute">Add the answer key on the Key tab and scores will appear here.</p></div>';
    const rows = sheets.map(s => ({ s, r: score(s) })), p = rows.map(x => x.r.pct).sort((a, b) => a - b), n = p.length, mean = p.reduce((a, b) => a + b) / n;
    const sd = n > 1 ? Math.sqrt(p.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : 0, med = (p[(n - 1) >> 1] + p[n >> 1]) / 2;
    const h = Array(10).fill(0); p.forEach(x => h[Math.min(9, Math.floor(x / 10))]++); const hm = Math.max(...h), d = dupes(), open = todo(), un = new Map(); open.forEach(x => un.set(x.s, (un.get(x.s) || 0) + 1));
    const nn = sheets.filter(s => s.noName).length, un2 = sheets.filter(s => !named(s)).length, nokey = sheets.filter(s => !hasKey(keyOf(s))).length;
    rows.sort((a, b) => (a.s.name || '\uffff').localeCompare(b.s.name || '\uffff') || a.s.id - b.s.id);
    const cols = S.roster?.cols || [];
    return `${nokey ? `<div class="msg x">${nokey} sheet${nokey > 1 ? 's use' : ' uses'} a version with no key, so the score shows 0.</div>` : ''}${open.length || un2 || d.size ? `<div class="msg w">Scores are not final: ${[open.length && `${open.length} unclear marks`, un2 && `${un2} sheets without a match`, d.size && `${d.size} sheets sharing a student`].filter(Boolean).join(', ')}.</div>` : ''}
    <div class="card"><div class="stats"><div><b>${n}</b>sheets</div><div><b>${mean.toFixed(1)}%</b>average</div><div><b>${med.toFixed(1)}%</b>median</div><div><b>${sd.toFixed(1)}</b>std. deviation</div><div><b>${p[n - 1].toFixed(0)}%</b>high</div><div><b>${p[0].toFixed(0)}%</b>low</div>${nn ? `<div><b>${nn}</b>marked no name</div>` : ''}</div>
    <div class="hist" role="img" aria-label="Score distribution">${h.map((c, i) => `<div>${c || ''}<i style="height:${hm ? c / hm * 75 : 0}%"></i>${i * 10}${i === 9 ? '–100' : ''}</div>`).join('')}</div></div>
    <div class="card"><h2>Export</h2><div class="row" style="margin-top:8px"><button class="p" data-act="xscores">Scores (CSV)</button><button data-act="xresp">Every answer (CSV)</button><button data-act="xitems">Question analysis (CSV)</button>${S.roster?.canvas ? `<span style="flex-basis:100%"></span><button class="p" data-act="xcanvas">Canvas gradebook file</button> into <select id="ccol"><option value="">a new column named ${esc(S.title || 'Scantron')}</option>${cols.map((c, i) => `<option value="${i}" ${S.ccol === i ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>` : ''}</div></div>
    <div class="card"><h2>Students</h2><p class="mute">Click a row to see the sheet, change an answer or fix the name.</p><div class="tw"><table><tr><th>Name</th>${S.roster?.canvas ? '<th>Section</th>' : ''}${S.keys.length > 1 ? '<th>Version</th>' : ''}<th class="r">Correct</th><th class="r">Points</th><th class="r">Percent</th><th></th></tr>${rows.map(({ s, r }) => `<tr class="go" tabindex="0" data-sheet="${s.id}"><td>${esc(who(s))}</td>${S.roster?.canvas ? `<td>${esc(secOf(s))}</td>` : ''}${S.keys.length > 1 ? `<td>${esc(keyOf(s).name)}</td>` : ''}<td class="r">${r.right}/${r.of}</td><td class="r">${num(r.pts)}</td><td class="r">${r.pct.toFixed(1)}</td><td>${s.noName ? '<span class="tag x">No name</span> ' : ''}${d.has(s) ? '<span class="tag x">Duplicate</span> ' : ''}${un.get(s) ? `<span class="tag w">${un.get(s)} to check</span>` : ''}</td></tr>`).join('')}</table></div></div>
    ${S.keys.map((k, i) => hasKey(k) ? itemTable(k, i) : '').join('')}`;
  }
};
const FL = { erasure: ['Possible erasure', 'There is a second, lighter mark on this row.'], faint: ['Faint mark', 'The mark is much lighter than the others on this sheet.'], multi: ['Two or more marks', 'More than one bubble is filled in.'], blank: ['Blank', 'No mark was found.'] };
const bub = m => L5.map(c => `<button class="b ${m.includes(c) ? 'on' : ''}" data-b="${c}" aria-pressed="${m.includes(c)}">${c}</button>`).join('');
const who = s => s.name || (s.noName ? `No name (${s.file} p.${s.page})` : `${s.file} p.${s.page}${s.ord ? ' #' + (s.ord + 1) : ''}`);
const stu = s => s.rid != null && S.roster ? S.roster.list[s.rid] : null, secOf = s => stu(s)?.section || '';
const kq = (k, q) => `<div class="kq ${k.check.includes(q) ? 'chk' : ''}" data-kq="${q}"><span>${q + 1}</span>${bub(k.ans[q])}${k.ans[q].length > 1 || k.mode[q] !== 'all' ? `<select aria-label="Rule for question ${q + 1}">${[['all', 'Must mark all'], ['any', 'Any one counts'], ['free', 'Everyone gets it']].map(([v, t]) => `<option value="${v}" ${k.mode[q] === v ? 'selected' : ''}>${t}</option>`).join('')}</select>` : ''}</div>`;
function missing() {
  const have = new Set(sheets.map(s => s.rid).filter(x => x != null)), m = S.roster.list.filter((_, i) => !have.has(i));
  return `<details><summary>${m.length} student${m.length === 1 ? '' : 's'} on the roster without a sheet</summary><p>${m.map(x => esc(x.name)).join('; ')}</p></details>`;
}
const nameCard = (s, d) => `<div class="card nm" data-s="${s.id}"><canvas></canvas><div>${d ? `<p><span class="tag x">Same student on another sheet</span></p>` : ''}<div class="ac"><input placeholder="Student name" aria-label="Student name" autocomplete="off" value="${esc(s.name)}"><ul hidden></ul></div><div class="row" style="margin-top:9px"><button data-act="noname">No name on sheet</button><button data-sheet="${s.id}">See sheet</button><span class="mute">${esc(s.file)} p.${s.page}</span></div></div></div>`;
function items(ki) {
  const k = S.keys[ki], ss = sheets.filter(s => keyOf(s) === k), tot = ss.map(s => score(s).right);
  return k.ans.map((a, q) => {
    if (!graded(k, q)) return null; const c = { A: 0, B: 0, C: 0, D: 0, E: 0, blank: 0 };
    const ok = ss.map(s => { const m = marksOf(s, q); if (!m) c.blank++; for (const x of m) c[x]++; return correct(k, q, m) ? 1 : 0; });
    // Discrimination: correlation of this question with the rest of the exam.
    const rest = tot.map((t, i) => t - ok[i]), n = ss.length, mo = ok.reduce((x, y) => x + y, 0) / n, mr = rest.reduce((x, y) => x + y, 0) / n;
    let sxy = 0, sx = 0, sy = 0; ok.forEach((o, i) => { sxy += (o - mo) * (rest[i] - mr); sx += (o - mo) ** 2; sy += (rest[i] - mr) ** 2; });
    return { q: q + 1, key: k.mode[q] === 'free' ? 'all credited' : a, n, pct: 100 * mo, c, disc: n >= 10 && sx && sy ? sxy / Math.sqrt(sx * sy) : null };
  }).filter(Boolean);
}
function itemTable(k, i) {
  const it = items(i); if (!it.length || !it[0].n) return '';
  return `<div class="card"><h2>Questions${S.keys.length > 1 ? ', version ' + esc(k.name) : ''}</h2><p class="mute">Discrimination runs from -1 to 1. Near zero or negative means strong students did no better on the question, which can point to a wrong key or a confusing question.</p><div class="tw"><table><tr><th>#</th><th>Key</th><th class="r">% correct</th><th class="r">Discrimination</th>${L5.map(c => `<th class="r">${c}</th>`).join('')}<th class="r">Blank</th></tr>${it.map(x => `<tr><td>${x.q}</td><td>${x.key}</td><td class="r">${x.pct < 40 ? `<span class="tag x">${x.pct.toFixed(0)}</span>` : x.pct.toFixed(0)}</td><td class="r">${x.disc == null ? '' : x.disc < 0.1 ? `<span class="tag w">${x.disc.toFixed(2)}</span>` : x.disc.toFixed(2)}</td>${L5.map(c => `<td class="r" ${x.key.includes(c) && x.key.length < 6 ? 'style="font-weight:700;color:var(--green)"' : ''}>${x.c[c]}</td>`).join('')}<td class="r">${x.c.blank}</td></tr>`).join('')}</table></div></div>`;
}
const keySum = () => { const k = S.keys[S.active], n = k.ans.filter((_, q) => graded(k, q)).length, e = $('#keysum'); if (e) e.textContent = `${n} questions graded, ${num(n * S.pts)} points total`; };
const byId = id => sheets.find(s => s.id === +id);
const AFTER = {
  key: keySum,
  scan() { const d = $('#drop'); d.ondragover = e => { e.preventDefault(); d.classList.add('over'); }; d.ondragleave = () => d.classList.remove('over'); d.ondrop = e => { e.preventDefault(); e.stopPropagation(); d.classList.remove('over'); msg = null; readFiles(e.dataTransfer.files, false); }; },
  review() { document.querySelectorAll('.rv').forEach(e => drawRow($('canvas', e), byId(e.dataset.s), +e.dataset.q)); if (!$('#dlg').open) $('.rv')?.focus({ preventScroll: true }); },
  names() { document.querySelectorAll('.nm').forEach(e => { drawName($('canvas', e), byId(e.dataset.s)); wireName(e, byId(e.dataset.s), () => { render(); $('.nm input')?.focus(); }); }); }
};

/* ---------- names ---------- */
const fold = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
function wireName(el, s, done) {
  const inp = $('.ac input', el), ul = $('.ac ul', el); let hits = [], at = 0;
  const draw = () => { ul.hidden = !hits.length; ul.innerHTML = hits.map((h, i) => `<li class="${i === at ? 'on' : ''}" data-i="${i}">${esc(h.x.name)} <span class="mute">${esc(h.x.section || '')}${h.used ? ' (already matched)' : ''}</span></li>`).join(''); };
  const set = (name, rid) => { s.name = name; s.rid = rid; s.noName = false; saveSheet(s); done(); };
  const find = () => {
    const w = fold(inp.value).split(/[\s,]+/).filter(Boolean), used = new Set(sheets.filter(o => o !== s).map(o => o.rid));
    hits = S.roster && w.length ? S.roster.list.map((x, i) => ({ x, i, used: used.has(i) })).filter(h => { const p = fold(h.x.name).split(/[\s,\-']+/); return w.every(t => p.some(y => y.startsWith(t)) || fold(h.x.name).includes(t) && t.length > 3); }).sort((a, b) => a.used - b.used).slice(0, 8) : [];
    at = 0; draw();
  };
  inp.oninput = find;
  inp.onkeydown = e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { if (hits.length) { e.preventDefault(); at = (at + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length; draw(); } }
    else if (e.key === 'Escape' && hits.length) { e.preventDefault(); e.stopPropagation(); hits = []; draw(); }
    else if (e.key === 'Enter') { e.preventDefault(); if (hits.length) set(hits[at].x.name, hits[at].i); else if (inp.value.trim()) set(inp.value.trim(), null); }
  };
  ul.onmousedown = e => { const li = e.target.closest('li'); if (li) { e.preventDefault(); const h = hits[+li.dataset.i]; set(h.x.name, h.i); } };
}
function parseCsv(t) {
  t = t.replace(/^\ufeff/, ''); const sep = t.split('\n')[0].includes('\t') ? '\t' : ',', out = [[]]; let f = '', q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"' && !f) q = true; else if (c === sep) { out.at(-1).push(f); f = ''; } else if (c === '\n') { out.at(-1).push(f.replace(/\r$/, '')); f = ''; out.push([]); } else f += c;
  }
  out.at(-1).push(f.replace(/\r$/, '')); return out.filter(r => r.some(x => x.trim()));
}
function readRoster(text) {
  const rows = parseCsv(text); if (!rows.length) throw new Error('That file is empty.');
  const h = rows[0].map(x => x.trim()), col = re => h.findIndex(x => re.test(x));
  if (h[0] === 'Student' && h.includes('ID')) {
    const meta = ['Student', 'ID', 'SIS User ID', 'SIS Login ID', 'Integration ID', 'Root Account', 'Section'], ix = n => h.indexOf(n);
    const pp = rows.find(r => /^\s*Points Possible/.test(r[0])) || [], cols = h.map((name, i) => ({ name, i, pts: pp[i] || '' })).filter(c => !meta.includes(c.name) && /\(\d+\)$/.test(c.name)).map(({ name, pts }) => ({ name, pts }));
    const list = rows.slice(1).filter(r => (r[ix('ID')] || '').trim() && !/^Student, Test$/.test(r[0].trim())).map(r => ({ name: r[0].trim(), section: r[ix('Section')] || '', meta: Object.fromEntries(meta.filter(m => ix(m) >= 0).map(m => [m, r[ix(m)] || ''])) }));
    return { canvas: true, metaCols: meta.filter(m => ix(m) >= 0), cols, list };
  }
  const last = col(/^(last|family|sur).*name|^last$/i), first = col(/^(first|given).*name|^first$/i), full = col(/^(student|full)?\s*name$|^student$/i), sec = col(/section/i);
  const pick = last >= 0 && first >= 0 ? r => `${r[last] || ''}, ${r[first] || ''}` : full >= 0 ? r => r[full] || '' : null;
  const list = pick ? rows.slice(1).map(r => ({ name: pick(r).trim(), section: sec >= 0 ? r[sec] : '' })) : rows.map(r => ({ name: r.map(x => x.trim()).filter(Boolean).slice(0, 2).join(', '), section: '' }));
  return { canvas: false, cols: [], list: list.filter(x => x.name.replace(/[, ]/g, '')) };
}

/* ---------- one sheet ---------- */
function openSheet(s) {
  const d = $('#dlg'), k = keyOf(s), r = score(s);
  d.innerHTML = `<div class="dl"><div class="row"><h2 style="flex:1">${esc(who(s))}: ${hasKey(k) ? `${r.right} of ${r.of} (${r.pct.toFixed(1)}%)` : 'no key yet'}</h2><button data-act="delsheet">Remove sheet</button><button class="p" data-act="close">Done</button></div>
  <div class="row nmr" style="margin:10px 0"><div class="ac"><input placeholder="Student name" aria-label="Student name" autocomplete="off" value="${esc(s.name)}"><ul hidden></ul></div><span class="mute">Press Enter to save the name</span>${S.keys.length > 1 ? verPick('data-sver', s.key) : ''}</div>
  <div class="two"><div class="ans">${s.rows.map((_, q) => `<div class="kq ${pending(s, q) ? 'chk' : graded(k, q) && !correct(k, q, marksOf(s, q)) ? 'bad' : ''}" data-aq="${q}"><span>${q + 1}</span>${bub(marksOf(s, q))}</div>`).join('')}</div><canvas class="sheet"></canvas></div>
  <p class="mute">Pink rows are wrong and yellow rows still need checking. On the picture, solid green is right, red is wrong, and dashed green is the keyed answer.</p></div>`;
  d.dataset.s = s.id; drawSheet($('canvas', d), s); wireName($('.nmr', d), s, () => { openSheet(s); render(); }); if (!d.open) d.showModal();
}
const toggle = (m, c) => [...new Set(m.includes(c) ? [...m].filter(x => x !== c) : [...m, c])].sort().join('');

/* ---------- exports ---------- */
const csv = rows => '\ufeff' + rows.map(r => r.map(x => /[",\r\n]/.test(x = String(x ?? '')) ? '"' + x.replace(/"/g, '""') + '"' : x).join(',')).join('\r\n');
function download(name, text, type = 'text/csv') { const a = document.createElement('a'), u = URL.createObjectURL(new Blob([text], { type })); a.href = u; a.download = ((S.title || 'Scantron') + ' ' + name).replace(/[\\/:*?"<>|]/g, '-'); a.click(); setTimeout(() => URL.revokeObjectURL(u), 20000); }
const idOf = s => stu(s)?.meta?.['SIS Login ID'] || '';
const sorted = () => sheets.slice().sort((a, b) => (a.name || '\uffff').localeCompare(b.name || '\uffff') || a.id - b.id);
const note = s => [s.noName && 'no name on sheet', !named(s) && 'not matched', dupes().has(s) && 'duplicate student', [...Array(50).keys()].some(q => pending(s, q)) && 'unclear marks not checked'].filter(Boolean).join('; ');
const X = {
  xscores: () => download('scores.csv', csv([['Name', 'Login ID', 'Section', 'Version', 'Correct', 'Questions', 'Points', 'Points possible', 'Percent', 'Note', 'File', 'Page'], ...sorted().map(s => { const r = score(s); return [s.name, idOf(s), secOf(s), keyOf(s).name, r.right, r.of, num(r.pts), num(r.max), r.pct.toFixed(1), note(s), s.file, s.page]; })])),
  xresp: () => download('answers.csv', csv([['Name', 'Version', ...Array.from({ length: 50 }, (_, i) => 'Q' + (i + 1))], ...S.keys.filter(hasKey).map(k => ['KEY', k.name, ...k.ans]), ...sorted().map(s => [who(s), keyOf(s).name, ...s.rows.map((_, q) => marksOf(s, q))])])),
  xitems: () => download('questions.csv', csv([['Version', 'Question', 'Key', 'Sheets', 'Percent correct', 'Discrimination', ...L5, 'Blank'], ...S.keys.flatMap((k, i) => hasKey(k) ? items(i).map(x => [k.name, x.q, x.key, x.n, x.n ? x.pct.toFixed(1) : '', x.disc?.toFixed(3) ?? '', ...L5.map(c => x.c[c]), x.c.blank]) : [])])),
  xcanvas() {
    const d = dupes(), left = sheets.filter(s => !stu(s) || d.has(s)), good = sheets.filter(s => stu(s) && !d.has(s) && hasKey(keyOf(s))), c = S.roster.cols[$('#ccol').value], mc = S.roster.metaCols;
    const max = Math.max(0, ...S.keys.filter(hasKey).map(k => k.ans.filter((_, q) => graded(k, q)).length * S.pts));
    if (!good.length) { msg = { t: 'No sheets are matched to roster students yet, so there is nothing to put in a Canvas file.', w: true }; return render(); }
    download('canvas.csv', csv([[...mc, c ? c.name : S.title || 'Scantron'], ['    Points Possible', ...mc.slice(1).map(() => ''), c?.pts || num(max)], ...good.map(s => [...mc.map(m => stu(s).meta[m]), num(score(s).pts)])]));
    msg = { t: `Canvas file made with ${good.length} students.`, w: !!left.length || !!todo().length, notes: [left.length && `${left.length} left out for having no roster match or sharing a student.`, todo().length && `${todo().length} unclear marks have not been checked yet.`, c?.pts && +c.pts !== max && `This exam is out of ${num(max)} points here, but the Canvas column is out of ${c.pts}.`].filter(Boolean) }; render(); scrollTo(0, 0);
  }
};

/* ---------- actions ---------- */
function pickFile(accept, multiple, fn) { const i = $('#pick'); i.accept = accept; i.multiple = multiple; i.value = ''; i.onchange = () => i.files.length && fn(i.files); i.click(); }
const IMGS = '.pdf,.jpg,.jpeg,.png,.webp,.bmp,image/*,application/pdf';
function accept(s, q) { s.ok[q] = true; }
function nextCard() { const y = scrollY; render(); scrollTo(0, Math.min(y, document.body.scrollHeight)); $('.rv')?.scrollIntoView({ block: 'nearest' }); }
const ACT = {
  pick: () => pickFile(IMGS, true, f => { msg = null; readFiles(f, false); }), pickkey: () => pickFile(IMGS, false, f => { msg = null; readFiles(f, true); }), stop: () => { if (busy) busy.stop = true; },
  clearlog() { S.log = []; saveMeta(); render(); },
  addver() { let n = 0; while (S.keys.some(k => k.name === 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[n])) n++; S.keys.push(newKey('ABCDEFGHIJKLMNOPQRSTUVWXYZ'[n] || S.keys.length + 1)); S.active = S.keys.length - 1; msg = { t: `Version ${S.keys[S.active].name} added. Pick the version on the Scan tab before you load each stack.` }; saveMeta(); render(); },
  delver() { const i = S.active, n = sheets.filter(s => s.key === i).length; if (n) { msg = { t: `${n} sheets use this version. Move them to another version first.`, w: true }; return render(); } if (hasKey(S.keys[i]) && !confirm('Remove this version and its key?')) return; S.keys.splice(i, 1); sheets.forEach(s => { if (s.key > i) s.key--; }); S.log.forEach(l => { if (l.keep?.key >= i && l.keep.key > 0) l.keep.key--; }); S.active = 0; saveAll(); render(); },
  acceptall() { todo().filter(x => x.f === rvType).forEach(x => accept(x.s, x.q)); saveAll(); render(); },
  ok(e) { const c = e.closest('.rv'), s = byId(c.dataset.s); accept(s, +c.dataset.q); saveSheet(s); nextCard(); },
  noname(e) { const s = byId(e.closest('.nm').dataset.s); s.noName = true; s.name = ''; s.rid = null; saveSheet(s); render(); $('.nm input')?.focus(); },
  roster: () => pickFile('.csv,.txt,.tsv', false, async f => {
    try {
      const r = readRoster(await f[0].text()); if (!r.list.length) throw new Error('No student names were found in that file.');
      S.roster = r; S.ccol = undefined; const ix = new Map(r.list.map((x, i) => [fold(x.name), i])); sheets.forEach(s => { s.rid = s.name && ix.has(fold(s.name)) ? ix.get(fold(s.name)) : null; });
      msg = { t: `Roster loaded: ${r.list.length} students${r.canvas ? ' from a Canvas gradebook file' : ''}.` }; saveAll();
    } catch (e) { msg = { t: e.message, w: true }; } render();
  }),
  noroster() { S.roster = null; sheets.forEach(s => s.rid = null); saveAll(); render(); },
  close: () => $('#dlg').close(),
  delsheet() { const s = byId($('#dlg').dataset.s); if (!confirm('Remove this sheet from the exam?')) return; sheets = sheets.filter(x => x !== s); tx((m, st) => { st.delete(s.id); }); $('#dlg').close(); render(); }, ...X
};
document.addEventListener('click', e => {
  const t = e.target.closest('button,tr.go'); if (!t || t.disabled) return; const D = t.dataset;
  if (D.tab) { tab = D.tab; msg = null; render(); }
  else if (D.act) ACT[D.act](t);
  else if (D.rv) { rvType = D.rv; render(); }
  else if (D.sheet) openSheet(byId(D.sheet));
  else if (D.keep) { const l = S.log.splice(+D.keep, 1)[0]; sheets.push({ id: S.nextId++, file: l.file, page: l.page, edits: {}, ok: {}, name: '', rid: null, noName: false, ...l.keep }); saveAll(); render(); }
  else if (D.b) {
    const kd = t.closest('[data-kq]'), a = t.closest('[data-aq]'), r = t.closest('.rv');
    if (kd) { const k = S.keys[S.active], q = +kd.dataset.kq; k.ans[q] = toggle(k.ans[q], D.b); k.check = k.check.filter(x => x !== q); kd.outerHTML = kq(k, q); $(`[data-kq="${q}"] [data-b="${D.b}"]`).focus(); keySum(); saveMeta(); }
    else if (a) { const s = byId($('#dlg').dataset.s), q = +a.dataset.aq, y = $('#dlg').scrollTop; s.edits[q] = toggle(marksOf(s, q), D.b); accept(s, q); saveSheet(s); openSheet(s); $('#dlg').scrollTop = y; $(`[data-aq="${q}"] [data-b="${D.b}"]`).focus(); }
    else if (r) setCard(r, D.b);
  }
});
function setCard(r, c) { const s = byId(r.dataset.s), q = +r.dataset.q; s.edits[q] = toggle(marksOf(s, q), c); saveSheet(s); r.querySelectorAll('.b').forEach(b => { const on = s.edits[q].includes(b.dataset.b); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }); }
document.addEventListener('keydown', e => {
  if (e.ctrlKey || e.metaKey || e.altKey || $('#dlg').open) return;
  const r = e.target.closest?.('.rv');
  if (r) { const c = e.key.toUpperCase(); if (L5.includes(c)) { e.preventDefault(); setCard(r, c); } else if (e.key === 'Enter' && (e.target === r || e.target.dataset.b)) { e.preventDefault(); ACT.ok(r); } }
  else if (e.key === 'Enter' && e.target.matches?.('tr.go')) openSheet(byId(e.target.dataset.sheet));
});
document.addEventListener('change', e => {
  const t = e.target, kd = t.closest('[data-kq]');
  if (kd) { const q = +kd.dataset.kq, k = S.keys[S.active]; k.mode[q] = t.value; kd.outerHTML = kq(k, q); keySum(); saveMeta(); }
  else if (t.matches('[data-active]')) { S.active = +t.value; saveMeta(); render(); }
  else if (t.matches('[data-sver]')) { const s = byId($('#dlg').dataset.s); s.key = +t.value; saveSheet(s); openSheet(s); }
  else if (t.id === 'pts') { const v = parseFloat(t.value); if (v >= 0) { S.pts = v; saveMeta(); keySum(); } else t.value = S.pts; }
  else if (t.id === 'ccol') { S.ccol = t.value === '' ? undefined : +t.value; saveMeta(); }
});
$('#title').oninput = e => { S.title = e.target.value; saveMeta(); }; $('#title').onchange = () => { if (tab === 'results') render(); };
$('#dlg').addEventListener('close', render);
$('#save').onclick = () => download('session.json', JSON.stringify({ app: 'scantron-grader', S, sheets }), 'application/json');
$('#open').onclick = () => { if (!busy) pickFile('.json', false, async f => {
  try { const d = JSON.parse(await f[0].text()); if (d.app !== 'scantron-grader' || !d.S?.keys || !Array.isArray(d.sheets)) throw 0; if (sheets.length && !confirm('Replace the exam that is open now with this file?')) return; S = d.S; sheets = d.sheets; msg = { t: `Opened ${S.title || 'exam'} with ${sheets.length} sheets.` }; saveAll(); }
  catch { msg = { t: 'That is not a file saved by this grader.', w: true }; } render(); }); };
$('#fresh').onclick = () => { if (busy) return; if ((sheets.length || S.keys.some(hasKey)) && !confirm('Start a new exam? This clears the current one from this computer. Use Save to file first if you want to keep it.')) return; const r = S.roster; S = blankState(); S.roster = r; sheets = []; msg = r ? { t: 'New exam started. Your roster was kept.' } : null; tab = 'scan'; saveAll(); render(); };
addEventListener('dragover', e => e.preventDefault()); addEventListener('drop', e => e.preventDefault());
addEventListener('beforeunload', e => { if (busy) e.preventDefault(); });
(async () => {
  db = await openDb();
  if (db) { const t = db.transaction(['meta', 'sheets']), a = wait(t.objectStore('meta').get('state')), b = wait(t.objectStore('sheets').getAll()); const st = await a, sh = await b; if (st) { S = st; sheets = sh; } }
  else saveNote('Autosave is off in this browser. Use Save to file.');
  render(); document.body.dataset.ready = 1;
})();
