'use strict';
/* 蔵書管理 — データはこの端末のブラウザ（localStorage）に保存する */

const STORE_KEY = 'zousho.v1';
const SIZES = ['文庫', '新書', 'B6', 'A5', 'B5', 'A4', 'その他'];
const LIB_STATUS = ['あり', '貸出中', '予約中', 'なし', '未確認'];
const DEFAULT_GENRES = ['文学・小説', '法律・行政', '社会・政治', '歴史', '科学・技術', '実用・趣味', '漫画', 'その他'];

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const today = () => new Date().toISOString().slice(0, 10);
const yen = n => (n || n === 0) && n !== '' ? '¥' + Number(n).toLocaleString('ja-JP') : '';

/* ---------- 保存 ---------- */
let state = load();
function load() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY));
    if (s && Array.isArray(s.books)) return { books: s.books, genres: s.genres || DEFAULT_GENRES.slice(), libraries: s.libraries || [] };
  } catch (e) { /* 壊れていたら初期化 */ }
  return { books: [], genres: DEFAULT_GENRES.slice(), libraries: [] };
}
function save() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); }
  catch (e) { toast('保存できませんでした：' + e.message); }
}
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

/* ---------- ISBN ---------- */
function isbnNormalize(raw) {
  const s = String(raw || '').replace(/[^0-9Xx]/g, '').toUpperCase();
  if (s.length === 13 && isbn13Valid(s)) return s;
  if (s.length === 10 && isbn10Valid(s)) {
    const body = '978' + s.slice(0, 9);
    return body + isbn13Check(body);
  }
  return null;
}
function isbn13Check(d12) {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += +d12[i] * (i % 2 ? 3 : 1);
  return String((10 - (sum % 10)) % 10);
}
function isbn13Valid(s) { return /^97[89]\d{10}$/.test(s) && isbn13Check(s.slice(0, 12)) === s[12]; }
function isbn10Valid(s) {
  if (!/^\d{9}[\dX]$/.test(s)) return false;
  let sum = 0;
  for (let i = 0; i < 10; i++) sum += (s[i] === 'X' ? 10 : +s[i]) * (10 - i);
  return sum % 11 === 0;
}
const isbnPretty = s => s && s.length === 13 ? `${s.slice(0, 3)}-${s.slice(3)}` : (s || '');

/* ---------- 判型の推定（高さ cm から） ---------- */
function sizeFromHeight(cm) {
  if (!cm) return '';
  if (cm <= 16) return '文庫';
  if (cm < 18) return '新書';
  if (cm < 20) return 'B6';      // 四六判（18.8cm）も B6 として扱う
  if (cm < 23.5) return 'A5';
  if (cm < 28) return 'B5';
  if (cm < 32) return 'A4';
  return 'その他';
}

/* ---------- 書誌の取得 ---------- */
async function fetchJson(url, ms = 8000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try { const r = await fetch(url, { signal: ctl.signal }); if (!r.ok) throw new Error(r.status); return await r.json(); }
  finally { clearTimeout(t); }
}
async function fetchText(url, ms = 8000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try { const r = await fetch(url, { signal: ctl.signal }); if (!r.ok) throw new Error(r.status); return await r.text(); }
  finally { clearTimeout(t); }
}

async function fromOpenBD(isbn) {
  const arr = await fetchJson(`https://api.openbd.jp/v1/get?isbn=${isbn}`);
  const b = arr && arr[0];
  if (!b) return null;
  const s = b.summary || {};
  const dd = (b.onix && b.onix.DescriptiveDetail) || {};
  let height = null;
  const m = (dd.Measure || []).find(x => x.MeasureType === '01');
  if (m && m.Measurement) height = m.MeasureUnitCode === 'cm' ? +m.Measurement : +m.Measurement / 10;
  const priceArr = b.onix && b.onix.ProductSupply && b.onix.ProductSupply.SupplyDetail && b.onix.ProductSupply.SupplyDetail.Price;
  const price = priceArr && priceArr[0] && priceArr[0].PriceAmount;
  // volume が「む-5-29」のような文庫番号のときは書名に付けない
  const vol = s.volume && !/^[^\s]{1,3}[-－]\d/.test(s.volume) ? s.volume : '';
  return {
    title: [s.title, vol].filter(Boolean).join(' '),
    authors: cleanAuthors(s.author),
    publisher: s.publisher || '',
    pubdate: fmtDate(s.pubdate),
    price: price ? +price : null,
    cover: s.cover || '',
    height,
  };
}

// 「村上,春樹,1949-」→「村上春樹」
const cleanName = n => String(n || '').replace(/,?\s*\d{4}-(\d{4})?/g, '').replace(/[,，]\s*/g, '').trim();
function cleanAuthors(s) {
  const roles = { '著': '', '著者': '', '文': '', '作': '', '編': '編', '編集': '編', '編著': '編著', '訳': '訳', '翻訳': '訳', '監修': '監修', '絵': '絵', 'イラスト': '絵' };
  const out = String(s || '').split(/\s+/).filter(Boolean).map(tok => {
    const [name, role = ''] = tok.split('／');
    const r = role in roles ? roles[role] : role;
    return cleanName(name) + (r ? `（${r}）` : '');
  }).filter(Boolean);
  return [...new Set(out)].join('、');
}

async function fromNDL(isbn) {
  const xml = await fetchText(`https://ndlsearch.ndl.go.jp/api/opensearch?isbn=${isbn}&cnt=5`, 15000);
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const items = [...doc.getElementsByTagName('item')];
  if (!items.length) return null;
  const get = (el, name) => { const n = [...el.getElementsByTagName('*')].find(x => x.localName === name); return n ? n.textContent.trim() : ''; };
  const getAll = (el, name) => [...el.getElementsByTagName('*')].filter(x => x.localName === name).map(x => x.textContent.trim());
  // 「大きさ」が入っている書誌を優先
  const it = items.find(i => /cm/.test(getAll(i, 'extent').join(' '))) || items[0];
  const ext = getAll(it, 'extent').join(' ');
  const hm = ext.match(/(\d+(?:\.\d+)?)\s*cm/);
  const pm = get(it, 'price').replace(/[,，]/g, '').match(/\d+/);
  return {
    title: get(it, 'title'),
    authors: [...new Set(getAll(it, 'creator').map(cleanName).filter(Boolean))].join('、'),
    publisher: get(it, 'publisher'),
    pubdate: fmtDate(get(it, 'date') || get(it, 'issued')),
    price: pm ? +pm[0] : null,
    height: hm ? +hm[1] : null,
  };
}

async function fromGoogle(isbn) {
  const j = await fetchJson(`https://www.googleapis.com/books/v1/volumes?q=isbn:${isbn}`);
  const v = j.items && j.items[0] && j.items[0].volumeInfo;
  if (!v) return null;
  const img = v.imageLinks && (v.imageLinks.thumbnail || v.imageLinks.smallThumbnail);
  return {
    title: [v.title, v.subtitle].filter(Boolean).join(' '),
    authors: (v.authors || []).join(', '),
    publisher: v.publisher || '',
    pubdate: fmtDate(v.publishedDate),
    cover: img ? img.replace(/^http:/, 'https:') : '',
  };
}

function fmtDate(d) {
  if (!d) return '';
  const str = String(d).trim();
  const p2 = n => String(n).padStart(2, '0');
  let m = str.match(/^(\d{4})(\d{2})(\d{2})?$/);           // 20240510 / 202405
  if (!m) m = str.match(/(\d{4})\s*[-./年]\s*(\d{1,2})(?:\s*[-./月]\s*(\d{1,2}))?/);  // 2024-05-10 / 2024.5.1 / 2024年5月
  if (m && +m[2] >= 1 && +m[2] <= 12) return m[3] ? `${m[1]}-${p2(m[2])}-${p2(m[3])}` : `${m[1]}-${p2(m[2])}`;
  m = str.match(/\d{4}/);
  return m ? m[0] : str;
}
function isbn13to10(s) {
  if (!s || !s.startsWith('978')) return null;
  const b = s.slice(3, 12);
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += +b[i] * (10 - i);
  const c = (11 - (sum % 11)) % 11;
  return b + (c === 10 ? 'X' : String(c));
}

function imageExists(url, ms = 6000) {
  return new Promise(res => {
    const img = new Image();
    const t = setTimeout(() => res(false), ms);
    img.onload = () => { clearTimeout(t); res(img.naturalWidth > 1); };
    img.onerror = () => { clearTimeout(t); res(false); };
    img.src = url;
  });
}

async function lookup(isbn) {
  const [o, n, g] = await Promise.allSettled([fromOpenBD(isbn), fromNDL(isbn), fromGoogle(isbn)]);
  const ob = o.value || {}, nd = n.value || {}, gb = g.value || {};
  const pick = k => ob[k] || nd[k] || gb[k] || '';
  const height = ob.height || nd.height || null;
  const sources = [o.value && 'openBD', n.value && '国立国会図書館', g.value && 'Google Books'].filter(Boolean);
  let cover = ob.cover || '';
  if (!cover) {
    const ndlThumb = `https://ndlsearch.ndl.go.jp/thumbnail/${isbn}.jpg`;
    if (await imageExists(ndlThumb)) cover = ndlThumb;
  }
  if (!cover) cover = gb.cover || '';
  if (!cover && isbn13to10(isbn)) {
    const am = `https://images-na.ssl-images-amazon.com/images/P/${isbn13to10(isbn)}.09.LZZZZZZZ.jpg`;
    if (await imageExists(am)) cover = am;
  }
  return {
    found: sources.length > 0,
    sources,
    title: pick('title'),
    authors: pick('authors'),
    publisher: pick('publisher'),
    pubdate: pick('pubdate'),
    price: ob.price || nd.price || null,
    cover,
    height,
    size: sizeFromHeight(height),
  };
}

/* ---------- 一覧 ---------- */
let kind = 'owned';
const filt = { q: '', genre: '', tag: '', size: '', cond: '', lib: '', sort: 'added-desc' };

function libSummary(b) {
  const st = (b.libs || []).map(l => l.status);
  if (st.includes('あり')) return 'あり';
  if (st.includes('貸出中') || st.includes('予約中')) return '貸出中';
  if (st.length && st.every(s => s === 'なし')) return 'なし';
  return '未確認';
}

function filtered() {
  const q = filt.q.trim().toLowerCase();
  let list = state.books.filter(b => b.kind === kind);
  if (q) list = list.filter(b => [b.title, b.authors, b.publisher, b.isbn, b.memo, ...(b.tags || [])].join(' ').toLowerCase().includes(q));
  if (filt.genre) list = list.filter(b => (filt.genre === '__none' ? !b.genre : b.genre === filt.genre));
  if (filt.tag) list = list.filter(b => (b.tags || []).includes(filt.tag));
  if (filt.size) list = list.filter(b => (filt.size === '__none' ? !b.size : b.size === filt.size));
  if (kind === 'owned' && filt.cond) list = list.filter(b => (b.condition || 'new') === filt.cond);
  if (kind === 'wish' && filt.lib) list = list.filter(b => libSummary(b) === filt.lib);
  const cmp = {
    'added-desc': (a, b) => (b.added || '').localeCompare(a.added || ''),
    'added-asc': (a, b) => (a.added || '').localeCompare(b.added || ''),
    'title': (a, b) => (a.title || '').localeCompare(b.title || '', 'ja'),
    'author': (a, b) => (a.authors || '').localeCompare(b.authors || '', 'ja'),
    'pub-desc': (a, b) => (b.pubdate || '').localeCompare(a.pubdate || ''),
    'price-desc': (a, b) => (b.price || 0) - (a.price || 0),
  }[filt.sort];
  return list.sort(cmp);
}

function hue(s) { let h = 0; for (const c of String(s)) h = (h * 31 + c.codePointAt(0)) % 360; return h; }
function coverHtml(b) {
  const ph = `<div class="ph" style="background:hsl(${hue(b.title)} 35% 38%)">${esc((b.title || '').slice(0, 40))}</div>`;
  const img = b.cover ? `<img src="${esc(b.cover)}" alt="" loading="lazy" onerror="this.remove()">` : '';
  let badge = '';
  if (b.kind === 'owned' && b.condition === 'used') badge = '<span class="badge">古本</span>';
  if (b.kind === 'wish') {
    const ls = libSummary(b);
    if (ls === 'あり') badge = '<span class="badge lib">図書館あり</span>';
    else if (ls === '貸出中') badge = '<span class="badge lib">貸出中</span>';
  }
  return `<div class="cover">${ph}${img}${badge}</div>`;
}

function render() {
  document.body.classList.toggle('kind-owned', kind === 'owned');
  document.body.classList.toggle('kind-wish', kind === 'wish');
  $$('.tab').forEach(t => t.classList.toggle('active', t.dataset.kind === kind));
  renderFilterOptions();
  const list = filtered();
  $('#shelf').innerHTML = list.map(b => `
    <button class="book" data-id="${b.id}">
      ${coverHtml(b)}
      <span class="t">${esc(b.title)}</span>
      <span class="a">${esc(b.authors)}</span>
      <span class="p">${[b.size, yen(b.price)].filter(Boolean).map(esc).join('・')}</span>
    </button>`).join('');
  const all = state.books.filter(b => b.kind === kind);
  $('#empty').hidden = all.length > 0;
  const total = list.reduce((s, b) => s + (+b.price || 0), 0);
  $('#stats').textContent = all.length
    ? `${list.length === all.length ? '' : `${list.length} / `}${all.length}冊　定価合計 ${yen(total) || '¥0'}（税抜）`
    : '';
}

function allTags() {
  const m = new Map();
  state.books.forEach(b => (b.tags || []).forEach(t => m.set(t, (m.get(t) || 0) + 1)));
  return [...m.entries()].sort((a, b) => b[1] - a[1]).map(e => e[0]);
}

function setOptions(sel, head, opts, cur) {
  sel.innerHTML = `<option value="">${head}</option>` + opts.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('');
  sel.value = opts.some(o => o[0] === cur) ? cur : '';
}
function renderFilterOptions() {
  setOptions($('#fGenre'), 'ジャンル：すべて', [...state.genres.map(g => [g, g]), ['__none', '（未分類）']], filt.genre);
  setOptions($('#fTag'), 'タグ：すべて', allTags().map(t => [t, '#' + t]), filt.tag);
  setOptions($('#fSize'), '判型：すべて', [...SIZES.map(s => [s, s]), ['__none', '（未設定）']], filt.size);
  filt.genre = $('#fGenre').value; filt.tag = $('#fTag').value; filt.size = $('#fSize').value;
}

/* ---------- 編集画面 ---------- */
let editing = null;   // 編集中の本（新規なら id なし）

function openEdit(book, info) {
  editing = book;
  const f = $('#formEdit');
  f.reset();
  f.kind.value = book.kind || kind;
  f.title.value = book.title || '';
  f.authors.value = book.authors || '';
  f.publisher.value = book.publisher || '';
  f.pubdate.value = book.pubdate || '';
  f.price.value = book.price ?? '';
  $('#eSize').innerHTML = '<option value="">（未設定）</option>' + SIZES.map(s => `<option>${s}</option>`).join('');
  f.size.value = book.size || '';
  f.condition.value = book.condition || 'new';
  $('#eGenre').innerHTML = '<option value="">（未分類）</option>' + state.genres.map(g => `<option>${esc(g)}</option>`).join('');
  if (book.genre && !state.genres.includes(book.genre)) $('#eGenre').insertAdjacentHTML('beforeend', `<option>${esc(book.genre)}</option>`);
  f.genre.value = book.genre || '';
  f.tags.value = (book.tags || []).join('、');
  f.memo.value = book.memo || '';
  f.cover.value = book.cover || '';
  $('#eIsbn').innerHTML = book.isbn
    ? `ISBN ${esc(isbnPretty(book.isbn))}<br><a href="https://calil.jp/book/${esc(book.isbn)}" target="_blank" rel="noopener">カーリルで図書館の所蔵を調べる ↗</a>`
    : 'ISBNなし';
  $('#eSrc').textContent = info || '';
  $('#eSizeHint').textContent = book._height ? `大きさ ${book._height}cm から推定しました。違っていたら直してください。` : '';
  updateCoverPreview();
  renderTagSuggest();
  $('#libList').innerHTML = state.libraries.map(l => `<option value="${esc(l)}">`).join('');
  $('#libRows').innerHTML = '';
  (book.libs || []).forEach(addLibRow);
  $('#btnDelete').hidden = !book.id;
  toggleEditKind();
  $('#dlgEdit').showModal();
  $('#dlgEdit').scrollTop = 0;
}
function toggleEditKind() { document.body.classList.toggle('edit-wish', $('#formEdit').kind.value === 'wish'); }
function updateCoverPreview() {
  const f = $('#formEdit');
  const img = $('#eCover');
  img.style.visibility = 'visible';
  img.onerror = () => { img.removeAttribute('src'); img.style.visibility = 'hidden'; };
  if (f.cover.value) img.src = f.cover.value; else { img.removeAttribute('src'); img.style.visibility = 'hidden'; }
}
function parseTags(s) { return [...new Set(String(s).split(/[、,，\s]+/).map(t => t.replace(/^#/, '').trim()).filter(Boolean))]; }
function renderTagSuggest() {
  const cur = parseTags($('#formEdit').tags.value);
  const tags = allTags();
  $('#tagList').innerHTML = tags.map(t => `<option value="${esc(t)}">`).join('');
  $('#tagChips').innerHTML = tags.filter(t => !cur.includes(t)).slice(0, 15)
    .map(t => `<button type="button" class="chip sug" data-tag="${esc(t)}">＋${esc(t)}</button>`).join('');
}
function addLibRow(l = {}) {
  const row = document.createElement('div');
  row.className = 'lib-row';
  row.innerHTML = `
    <input class="ln" list="libList" placeholder="図書館名（例：〇〇市立中央図書館）" value="${esc(l.name || '')}">
    <button type="button" class="rm" aria-label="削除">✕</button>
    <div class="sub">
      <select class="ls">${LIB_STATUS.map(s => `<option>${s}</option>`).join('')}</select>
      <input class="ld" type="date" value="${esc(l.checked || today())}" aria-label="確認日">
    </div>
    <input class="lc full" placeholder="請求記号・メモ（任意）" value="${esc(l.callno || '')}">`;
  $('.ls', row).value = l.status || '未確認';
  $('.rm', row).onclick = () => row.remove();
  $('#libRows').appendChild(row);
}

function readForm() {
  const f = $('#formEdit');
  const libs = $$('.lib-row', $('#libRows')).map(r => ({
    name: $('.ln', r).value.trim(), status: $('.ls', r).value, checked: $('.ld', r).value, callno: $('.lc', r).value.trim(),
  })).filter(l => l.name);
  const price = String(f.price.value).replace(/[^0-9]/g, '');
  return {
    kind: f.kind.value,
    title: f.title.value.trim(),
    authors: f.authors.value.trim(),
    publisher: f.publisher.value.trim(),
    pubdate: f.pubdate.value.trim(),
    price: price ? +price : null,
    size: f.size.value,
    condition: f.condition.value,
    genre: f.genre.value,
    tags: parseTags(f.tags.value),
    libs,
    memo: f.memo.value.trim(),
    cover: f.cover.value.trim(),
  };
}

function saveBook(b) {
  const now = new Date().toISOString();
  delete b._height;
  (b.libs || []).forEach(l => { if (l.name && !state.libraries.includes(l.name)) state.libraries.push(l.name); });
  if (b.id) {
    const i = state.books.findIndex(x => x.id === b.id);
    state.books[i] = { ...b, updated: now };
  } else {
    b.id = (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
    b.added = now; b.updated = now;
    state.books.push(b);
  }
  save();
}

/* ---------- 登録の流れ ---------- */
async function registerIsbn(isbn, { quick = false } = {}) {
  const dup = state.books.find(b => b.isbn === isbn);
  if (dup) {
    if (quick) { toast(`登録済み：${dup.title}`); return; }
    openEdit(dup, `すでに「${dup.kind === 'owned' ? '蔵書' : '読みたい本'}」に登録されています`);
    return;
  }
  const msg = quick ? $('#scanMsg') : $('#addMsg');
  msg.textContent = `ISBN ${isbnPretty(isbn)} を検索中…`;
  let info;
  try { info = await lookup(isbn); }
  catch (e) { info = { found: false, sources: [] }; }
  msg.textContent = '';
  const book = {
    kind, isbn,
    title: info.title || '', authors: info.authors || '', publisher: info.publisher || '',
    pubdate: info.pubdate || '', price: info.price ?? null, cover: info.cover || '',
    size: info.size || '', _height: info.height, condition: 'new', genre: '', tags: [], libs: [], memo: '',
  };
  if (quick) {
    if (!book.title) { toast(`見つかりませんでした：${isbnPretty(isbn)}`); return; }
    saveBook(book); render();
    toast(`登録しました：${book.title}`);
    return;
  }
  $('#dlgAdd').close();
  openEdit(book, info.found ? `取得元：${info.sources.join('・')}` : '書誌が見つかりませんでした。手で入力してください。');
}

/* ---------- バーコード ---------- */
let scanner = null, lastCode = '', lastAt = 0, busy = false;
async function startScan() {
  if (!window.Html5Qrcode) { toast('読み取り部品を読み込めませんでした。通信状態を確認してください。'); return; }
  $('#dlgAdd').close();
  $('#scanMsg').textContent = '';
  $('#dlgScan').showModal();
  scanner = new Html5Qrcode('reader', {
    formatsToSupport: [Html5QrcodeSupportedFormats.EAN_13],
    experimentalFeatures: { useBarCodeDetectorIfSupported: true },
    verbose: false,
  });
  try {
    await scanner.start({ facingMode: 'environment' },
      { fps: 12, qrbox: (w, h) => ({ width: Math.min(300, w * 0.85), height: Math.min(140, h * 0.5) }) },
      onCode, () => {});
  } catch (e) {
    $('#scanMsg').textContent = 'カメラを起動できませんでした。ブラウザのカメラの許可を確認してください。（' + (e.message || e) + '）';
  }
}
async function stopScan() {
  if (scanner) { try { if (scanner.isScanning) await scanner.stop(); scanner.clear(); } catch (e) {} scanner = null; }
  if ($('#dlgScan').open) $('#dlgScan').close();
}
async function onCode(text) {
  const isbn = isbnNormalize(text);
  if (!isbn) {
    if (/^19[12]/.test(text)) $('#scanMsg').textContent = '下の段（価格のバーコード）です。上の段を読ませてください。';
    return;
  }
  const now = Date.now();
  if (busy || (isbn === lastCode && now - lastAt < 4000)) return;
  lastCode = isbn; lastAt = now;
  if (navigator.vibrate) navigator.vibrate(60);
  if ($('#scanCont').checked) {
    busy = true;
    try { await registerIsbn(isbn, { quick: true }); } finally { busy = false; }
  } else {
    await stopScan();
    $('#dlgAdd').showModal();
    await registerIsbn(isbn);
  }
}

/* ---------- 設定 ---------- */
function renderGenres() {
  $('#genreList').innerHTML = state.genres.map((g, i) => `
    <li data-i="${i}">
      <input value="${esc(g)}" aria-label="ジャンル名">
      <button type="button" class="up" aria-label="上へ">↑</button>
      <button type="button" class="del" aria-label="削除">✕</button>
    </li>`).join('');
}
function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
const stamp = () => new Date().toISOString().slice(0, 10).replace(/-/g, '');
function toCsv() {
  const cols = [['区分', b => b.kind === 'owned' ? '蔵書' : '読みたい'], ['ISBN', b => b.isbn], ['書名', b => b.title], ['著者', b => b.authors],
    ['出版社', b => b.publisher], ['発行日', b => b.pubdate], ['定価', b => b.price ?? ''], ['判型', b => b.size],
    ['新品古本', b => b.kind === 'owned' ? (b.condition === 'used' ? '古本' : '新品') : ''], ['ジャンル', b => b.genre],
    ['タグ', b => (b.tags || []).join('、')], ['図書館', b => (b.libs || []).map(l => `${l.name}:${l.status}${l.callno ? '(' + l.callno + ')' : ''}`).join(' / ')],
    ['メモ', b => b.memo], ['登録日', b => (b.added || '').slice(0, 10)]];
  const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  return '﻿' + [cols.map(c => q(c[0])).join(','), ...state.books.map(b => cols.map(c => q(c[1](b))).join(','))].join('\r\n');
}

/* ---------- 小物 ---------- */
let toastTimer;
function toast(s) {
  const t = $('#toast');
  t.textContent = s; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
}

/* ---------- イベント ---------- */
$$('.tab').forEach(t => t.onclick = () => { kind = t.dataset.kind; render(); window.scrollTo(0, 0); });
$('#q').oninput = e => { filt.q = e.target.value; render(); };
[['#fGenre', 'genre'], ['#fTag', 'tag'], ['#fSize', 'size'], ['#fCond', 'cond'], ['#fLib', 'lib'], ['#sort', 'sort']]
  .forEach(([s, k]) => $(s).onchange = e => { filt[k] = e.target.value; render(); });
$('#shelf').onclick = e => {
  const el = e.target.closest('.book'); if (!el) return;
  const b = state.books.find(x => x.id === el.dataset.id);
  if (b) openEdit({ ...b, tags: [...(b.tags || [])], libs: (b.libs || []).map(l => ({ ...l })) });
};
$('#btnAdd').onclick = () => { $('#addMsg').textContent = ''; $('#isbnInput').value = ''; $('#dlgAdd').showModal(); };
$('#btnScan').onclick = startScan;
$('#btnScanClose').onclick = stopScan;
$('#dlgScan').addEventListener('cancel', e => { e.preventDefault(); stopScan(); });
$('#formIsbn').onsubmit = e => {
  e.preventDefault();
  const isbn = isbnNormalize($('#isbnInput').value);
  if (!isbn) { $('#addMsg').textContent = 'ISBNの形が正しくありません（桁数かチェック数字を確認してください）。'; return; }
  registerIsbn(isbn);
};
$('#btnManual').onclick = () => { $('#dlgAdd').close(); openEdit({ kind, isbn: '' }); };
$$('[data-close]').forEach(b => b.onclick = () => b.closest('dialog').close());

$('#formEdit').addEventListener('change', e => { if (e.target.name === 'kind') toggleEditKind(); });
$('#formEdit').cover.addEventListener('change', updateCoverPreview);
$('#formEdit').tags.addEventListener('input', renderTagSuggest);
$('#tagChips').onclick = e => {
  const c = e.target.closest('[data-tag]'); if (!c) return;
  const f = $('#formEdit');
  f.tags.value = [...parseTags(f.tags.value), c.dataset.tag].join('、');
  renderTagSuggest();
};
$('#btnAddLib').onclick = () => addLibRow();
$('#btnCancel').onclick = () => $('#dlgEdit').close();
$('#formEdit').onsubmit = e => {
  e.preventDefault();
  const data = readForm();
  if (!data.title) { toast('書名を入れてください'); return; }
  const wasKind = editing.kind;
  saveBook({ ...editing, ...data });
  $('#dlgEdit').close();
  if (editing.id && wasKind && wasKind !== data.kind) toast(data.kind === 'owned' ? '蔵書に移しました' : '読みたい本に移しました');
  else toast('保存しました');
  render();
};
$('#btnDelete').onclick = () => {
  if (!editing.id || !confirm(`「${editing.title}」を削除しますか？`)) return;
  state.books = state.books.filter(b => b.id !== editing.id);
  save(); $('#dlgEdit').close(); render(); toast('削除しました');
};

$('#btnSettings').onclick = () => { renderGenres(); $('#setMsg').textContent = ''; $('#dlgSettings').showModal(); };
$('#formGenre').onsubmit = e => {
  e.preventDefault();
  const g = $('#genreInput').value.trim();
  if (g && !state.genres.includes(g)) { state.genres.push(g); save(); renderGenres(); render(); }
  $('#genreInput').value = '';
};
$('#genreList').addEventListener('change', e => {
  const li = e.target.closest('li'); if (!li) return;
  const i = +li.dataset.i, old = state.genres[i], nu = e.target.value.trim();
  if (!nu || nu === old) { e.target.value = old; return; }
  if (state.genres.includes(nu)) { toast('同じ名前のジャンルがあります'); e.target.value = old; return; }
  state.genres[i] = nu;
  state.books.forEach(b => { if (b.genre === old) b.genre = nu; });
  save(); render(); toast(`「${old}」を「${nu}」に変更しました`);
});
$('#genreList').addEventListener('click', e => {
  const li = e.target.closest('li'); if (!li) return;
  const i = +li.dataset.i, g = state.genres[i];
  if (e.target.classList.contains('up') && i > 0) {
    [state.genres[i - 1], state.genres[i]] = [state.genres[i], state.genres[i - 1]];
  } else if (e.target.classList.contains('del')) {
    const n = state.books.filter(b => b.genre === g).length;
    if (!confirm(`ジャンル「${g}」を削除しますか？${n ? `\n登録済みの${n}冊は「未分類」になります。` : ''}`)) return;
    state.genres.splice(i, 1);
    state.books.forEach(b => { if (b.genre === g) b.genre = ''; });
  } else return;
  save(); renderGenres(); render();
});
$('#btnExport').onclick = () => download(`zousho-${stamp()}.json`, JSON.stringify(state, null, 1), 'application/json');
$('#btnCsv').onclick = () => download(`zousho-${stamp()}.csv`, toCsv(), 'text/csv');
$('#fileImport').onchange = async e => {
  const file = e.target.files[0]; if (!file) return;
  try {
    const d = JSON.parse(await file.text());
    if (!d || !Array.isArray(d.books)) throw new Error('形式が違います');
    if (!confirm(`${d.books.length}冊を読み込みます。\n今のデータに追加し、同じ本（同じID）は読み込む側で上書きします。よろしいですか？`)) return;
    const map = new Map(state.books.map(b => [b.id, b]));
    d.books.forEach(b => { if (b && b.id) map.set(b.id, b); });
    state.books = [...map.values()];
    (d.genres || []).forEach(g => { if (!state.genres.includes(g)) state.genres.push(g); });
    (d.libraries || []).forEach(l => { if (!state.libraries.includes(l)) state.libraries.push(l); });
    save(); renderGenres(); render();
    $('#setMsg').textContent = `${d.books.length}冊を読み込みました。`;
  } catch (err) { $('#setMsg').textContent = '読み込めませんでした：' + err.message; }
  finally { e.target.value = ''; }
};

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

render();
