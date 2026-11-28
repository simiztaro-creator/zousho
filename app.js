'use strict';
/* 蔵書管理 — データはこの端末のブラウザ（localStorage）に保存する */

const STORE_KEY = 'zousho.v1';
const SIZES = ['文庫', '新書', 'B6', 'A5', 'B5', 'A4', 'その他'];
const LIB_STATUS = ['あり', '貸出中', '予約中', 'なし', '未確認'];
const DEFAULT_GENRES = ['文学・小説', '法律・行政', '社会・政治', '歴史', '科学・技術', '実用・趣味', '漫画', 'その他'];
// 区分（どれか1つ）。'wish' は以前からの「読みたい」
const KINDS = [['owned', '蔵書'], ['want', '欲しい'], ['wish', '読みたい'], ['read', '読んだ']];
const KIND_LABEL = Object.fromEntries(KINDS);
const hasLib = k => k === 'want' || k === 'wish';   // 図書館の所蔵状況を記録する区分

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
const cleanName = n => String(n || '').replace(/,?\s*\d{4}-(\d{4})?.*$/, '').replace(/[,，]\s*/g, '').trim();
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

/* ---------- 新しい版の確認（国立国会図書館サーチ SRU） ---------- */
const ED_INTERVAL_DAYS = 30;     // 何日ごとに確認し直すか
const ED_PER_OPEN = 15;          // アプリを開いたときに確認する最大冊数

async function ndlSru(query, max = 200) {
  const url = 'https://ndlsearch.ndl.go.jp/api/sru?operation=searchRetrieve&recordSchema=dcndl&recordPacking=xml'
    + `&maximumRecords=${max}&query=` + encodeURIComponent(query);
  const xml = await fetchText(url, 40000);
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const all = el => [...el.getElementsByTagName('*')];
  return all(doc).filter(x => x.localName === 'BibResource').map(r => {
    const kids = all(r);
    const txt = n => { const e = kids.find(x => x.localName === n); return e ? e.textContent.replace(/\s+/g, ' ').trim() : ''; };
    const titleEl = kids.find(x => x.localName === 'title' && x.parentElement === r)
      || kids.find(x => x.localName === 'title');
    const titleVal = titleEl ? ([...titleEl.getElementsByTagName('*')].find(x => x.localName === 'value') || titleEl).textContent.trim() : '';
    const isbns = kids.filter(x => x.localName === 'identifier' && /ISBN/.test(x.getAttribute('rdf:datatype') || ''))
      .map(x => isbnNormalize(x.textContent)).filter(Boolean);
    const creators = kids.filter(x => x.localName === 'creator')
      .map(x => { const n = [...x.getElementsByTagName('*')].find(y => y.localName === 'name'); return cleanName(n ? n.textContent : x.textContent); })
      .filter(Boolean);
    const link = (kids.find(x => x.localName === 'BibAdminResource') || r).getAttribute('rdf:about') || r.getAttribute('rdf:about') || '';
    return {
      title: titleVal, edition: txt('edition'), volume: kids.filter(x => x.localName === 'volume').map(v => v.textContent.replace(/\s+/g, ' ').trim()).join(' '),
      date: fmtDate(txt('date') || txt('issued')), isbns, creators, link,
    };
  });
}

const ED_RE = /(第\s*[0-9０-９一二三四五六七八九十]+\s*版|新\s*版|改訂.{0,3}版|増補.{0,3}版|補訂.{0,3}版|全訂.{0,3}版|新訂.{0,3}版|[0-9０-９]+\s*(th|rd|nd|st)?\s*ed(ition)?\.?)/gi;
const ED_TEST = new RegExp(ED_RE.source, 'i');
const normTitle = s => String(s || '').normalize('NFKC').replace(ED_RE, '').replace(/[\s　・:：.,，、()（）\[\]［］〔〕「」『』"'‐\-−–—~〜]/g, '').toLowerCase();
const normVol = s => String(s || '').normalize('NFKC').split(/\s/)[0] || '';
const ym = d => String(d || '').slice(0, 7);

async function checkNewEdition(b) {
  if (!b.title) return b.newer || null;
  // 1) 自分の書誌（版・タイトル・著者）を国会図書館から取る
  let self = null;
  if (b.isbn) {
    const recs = await ndlSru(`isbn="${b.isbn}" AND dpid=iss-ndl-opac`, 5).catch(() => []);
    self = recs[0] || null;
  }
  const baseTitle = (self && self.title) || b.title;
  const myDate = ym((self && self.date) || b.pubdate);
  const myEd = (self && self.edition) || '';
  const author = (self && self.creators[0]) || cleanName(String(b.authors || '').split(/[、,（(]/)[0]);
  b.edition = myEd || b.edition || '';
  if (!myDate) { b.edCheckedAt = new Date().toISOString(); return null; }

  // 2) 同じタイトル・同じ著者の本を探す
  const mainTitle = baseTitle.split(/\s*[:：]\s*/)[0].replace(ED_RE, '').replace(/"/g, '').trim();
  const q = `title="${mainTitle}"` + (author ? ` AND creator="${author.replace(/"/g, '')}"` : '') + ' AND dpid=iss-ndl-opac';
  const recs = await ndlSru(q, 100);
  const key = normTitle(mainTitle);
  const myVol = normVol(self ? self.volume : '');
  const ignore = new Set(b.edIgnore || []);
  const cands = recs.filter(r =>
    r.isbns.length && !r.isbns.includes(b.isbn) && !r.isbns.some(i => ignore.has(i)) &&
    normTitle(r.title.split(/\s*[:：]\s*/)[0]) === key &&
    normVol(r.volume) === myVol &&
    (r.edition || ED_TEST.test(r.title)) &&
    r.edition !== myEd &&
    ym(r.date) > myDate);
  cands.sort((x, y) => ym(y.date).localeCompare(ym(x.date)));
  const best = cands[0];
  b.newer = best ? { isbn: best.isbns[0], title: best.title, edition: best.edition, date: best.date, link: best.link.replace(/#.*$/, '') } : null;
  b.edCheckedAt = new Date().toISOString();
  return b.newer;
}

let edRunning = false;
async function runEditionChecks({ all = false, onProgress } = {}) {
  if (edRunning) return;
  edRunning = true;
  const limit = Date.now() - ED_INTERVAL_DAYS * 864e5;
  const targets = state.books.filter(b => b.title && (all || !b.edCheckedAt || Date.parse(b.edCheckedAt) < limit));
  const list = all ? targets : targets.slice(0, ED_PER_OPEN);
  let found = 0, done = 0;
  try {
    for (const b of list) {
      const before = b.newer && b.newer.isbn;
      try { await checkNewEdition(b); }
      catch (e) { b.edCheckedAt = new Date(Date.now() - (ED_INTERVAL_DAYS - 3) * 864e5).toISOString(); }  // 失敗したら3日後にもう一度
      if (b.newer && b.newer.isbn !== before) found++;
      done++;
      save();
      if (onProgress) onProgress(done, list.length);
      await new Promise(r => setTimeout(r, 1200));   // 国会図書館に負荷をかけないよう間をあける
    }
  } finally { edRunning = false; }
  render();
  if (found) toast(`新しい版が見つかった本が ${found} 冊あります`);
  return { checked: done, found };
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
const filt = { q: '', genre: '', tag: '', size: '', cond: '', lib: '', newer: '', sort: 'added-desc' };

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
  if (hasLib(kind) && filt.lib) list = list.filter(b => libSummary(b) === filt.lib);
  if (filt.newer) list = list.filter(b => b.newer);
  const ja = (x, y) => (x || '').localeCompare(y || '', 'ja');
  const byAdded = (a, b) => (b.added || '').localeCompare(a.added || '');
  const idx = (arr, v) => { const i = arr.indexOf(v); return i < 0 ? 999 : i; };
  const cmp = {
    'added-desc': byAdded,
    'added-asc': (a, b) => (a.added || '').localeCompare(b.added || ''),
    'title': (a, b) => ja(a.title, b.title),
    'author': (a, b) => ja(a.authors, b.authors) || ja(a.title, b.title),
    'publisher': (a, b) => ja(a.publisher, b.publisher) || ja(a.title, b.title),
    'pub-desc': (a, b) => (b.pubdate || '').localeCompare(a.pubdate || ''),
    'pub-asc': (a, b) => (a.pubdate || '9999').localeCompare(b.pubdate || '9999'),
    'price-desc': (a, b) => (b.price || 0) - (a.price || 0),
    'price-asc': (a, b) => (a.price || 1e9) - (b.price || 1e9),
    'genre': (a, b) => idx(state.genres, a.genre) - idx(state.genres, b.genre) || ja(a.title, b.title),
    'size': (a, b) => idx(SIZES, a.size) - idx(SIZES, b.size) || ja(a.title, b.title),
  }[filt.sort] || byAdded;
  return list.sort(cmp);
}

function hue(s) { let h = 0; for (const c of String(s)) h = (h * 31 + c.codePointAt(0)) % 360; return h; }
function coverHtml(b) {
  const ph = `<div class="ph" style="background:hsl(${hue(b.title)} 35% 38%)">${esc((b.title || '').slice(0, 40))}</div>`;
  const img = b.cover ? `<img src="${esc(b.cover)}" alt="" loading="lazy" onerror="this.remove()">` : '';
  let badge = '';
  if (b.kind === 'owned' && b.condition === 'used') badge = '<span class="badge">古本</span>';
  if (hasLib(b.kind)) {
    const ls = libSummary(b);
    if (ls === 'あり') badge = '<span class="badge lib">図書館あり</span>';
    else if (ls === '貸出中') badge = '<span class="badge lib">貸出中</span>';
  }
  if (b.newer) badge += '<span class="badge newed">新版あり</span>';
  return `<div class="cover">${ph}${img}${badge}</div>`;
}

function render() {
  KINDS.forEach(([k]) => document.body.classList.toggle('kind-' + k, kind === k));
  document.body.classList.toggle('kind-lib', hasLib(kind));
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
  const nNew = all.filter(b => b.newer).length;
  $('#stats').textContent = all.length
    ? `${list.length === all.length ? '' : `${list.length} / `}${all.length}冊　定価合計 ${yen(total) || '¥0'}（税抜）${nNew ? `　新しい版あり ${nNew}冊` : ''}`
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
  $('#eSize').innerHTML = '<option value="">選んでください</option>' + SIZES.map(s => `<option>${s}</option>`).join('');
  f.size.value = book.size || '';
  f.condition.value = book.condition || 'new';
  $('#eGenre').innerHTML = '<option value="">選んでください</option>' + state.genres.map(g => `<option>${esc(g)}</option>`).join('');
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
  renderNewer(book);
  toggleEditKind();
  $('#dlgEdit').showModal();
  $('#dlgEdit').scrollTop = 0;
}
/* 編集画面の「新しい版」欄 */
function renderNewer(book) {
  const box = $('#eNewer');
  box.className = 'newer';
  if (!book.id) { box.innerHTML = ''; return; }
  const live = state.books.find(b => b.id === book.id) || book;
  const n = live.newer;
  if (n) {
    const owned = state.books.find(b => b.isbn === n.isbn);
    box.classList.add('show');
    box.innerHTML = `
      <div><b>新しい版があります</b>：${esc(n.edition || '')}（${esc(n.date || '')} 発行）${live.edition ? `　※この本は ${esc(live.edition)}` : ''}</div>
      <div class="hint">ISBN ${esc(isbnPretty(n.isbn))}${owned ? `　— すでに「${KIND_LABEL[owned.kind] || ''}」に登録済み` : ''}</div>
      <div class="row">
        ${n.link ? `<a class="btn" href="${esc(n.link)}" target="_blank" rel="noopener">国会図書館で見る ↗</a>` : ''}
        ${owned ? '' : '<button type="button" id="btnNewerWant">「欲しい」に追加</button><button type="button" id="btnNewerWish">「読みたい」に追加</button>'}
        <button type="button" id="btnNewerIgnore">この通知を消す</button>
      </div>`;
  } else {
    box.classList.add('show', 'quiet');
    const when = live.edCheckedAt ? `新しい版は見つかっていません（${live.edCheckedAt.slice(0, 10)} 確認）` : '新しい版はまだ確認していません';
    box.innerHTML = `<div class="row" style="margin:0;align-items:center">${when}<button type="button" id="btnNewerCheck">今すぐ確認</button></div>`;
  }
}
$('#eNewer').addEventListener('click', async e => {
  const live = editing && editing.id && state.books.find(b => b.id === editing.id);
  if (!live) return;
  if (e.target.id === 'btnNewerCheck') {
    e.target.disabled = true; e.target.textContent = '確認中…';
    try { await checkNewEdition(live); save(); render(); }
    catch (err) { toast('確認できませんでした（通信エラー）。少し時間をおいてお試しください。'); }
    renderNewer(live);
  } else if (e.target.id === 'btnNewerIgnore') {
    live.edIgnore = [...new Set([...(live.edIgnore || []), live.newer.isbn])];
    live.newer = null;
    save(); render(); renderNewer(live); toast('通知を消しました（この版より新しい版が出たら、また知らせます）');
  } else if (e.target.id === 'btnNewerWish' || e.target.id === 'btnNewerWant') {
    const isbn = live.newer.isbn;
    $('#dlgEdit').close();
    openAdd(e.target.id === 'btnNewerWant' ? 'want' : 'wish');
    await registerIsbn(isbn);
  }
});

function toggleEditKind() {
  const k = $('#formEdit').kind.value;
  document.body.classList.toggle('edit-owned', k === 'owned');
  document.body.classList.toggle('edit-lib', hasLib(k));
  // ジャンル・判型が必須なのは「蔵書」だけ
  $('#eGenre').required = $('#eSize').required = k === 'owned';
}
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

/* 登録直後に、裏で新しい版を確かめる（順番待ちにして国会図書館へは1件ずつ） */
let bgQueue = Promise.resolve();
function bgCheck(id, retry = 1) {
  bgQueue = bgQueue.then(async () => {
    const b = state.books.find(x => x.id === id);
    if (!b) return;
    try {
      const n = await checkNewEdition(b);
      save(); render();
      if (n) toast(`「${b.title}」には新しい版（${n.edition || n.date}）があります`);
    } catch (e) {
      // 一度だけ少し待ってやり直す。だめなら次にアプリを開いたときの定期確認に任せる
      if (retry > 0) setTimeout(() => bgCheck(id, retry - 1), 20000);
    }
    await new Promise(r => setTimeout(r, 1200));
  });
}

/* ---------- 登録の流れ ---------- */
let addKind = 'owned';   // 登録先の区分（登録画面で選ぶ。最初は今のタブ）
function openAdd(k = kind) {
  addKind = k;
  $$('#addKind input').forEach(r => { r.checked = r.value === k; });
  $('#addMsg').textContent = '';
  $('#isbnInput').value = '';
  if (!$('#dlgAdd').open) $('#dlgAdd').showModal();
}

async function registerIsbn(isbn, { quick = false } = {}) {
  const dup = state.books.find(b => b.isbn === isbn);
  if (dup) {
    if (quick) { toast(`登録済み（${KIND_LABEL[dup.kind]}）：${dup.title}`); return; }
    if ($('#dlgAdd').open) $('#dlgAdd').close();
    if ($('#dlgSearch').open) $('#dlgSearch').close();
    openEdit({ ...dup, tags: [...(dup.tags || [])], libs: (dup.libs || []).map(l => ({ ...l })) }, `すでに「${KIND_LABEL[dup.kind]}」に登録されています`);
    return;
  }
  const msg = quick ? $('#scanMsg') : $('#addMsg');
  msg.textContent = `ISBN ${isbnPretty(isbn)} を検索中…`;
  let info;
  try { info = await lookup(isbn); }
  catch (e) { info = { found: false, sources: [] }; }
  msg.textContent = '';
  const book = {
    kind: addKind, isbn,
    title: info.title || '', authors: info.authors || '', publisher: info.publisher || '',
    pubdate: info.pubdate || '', price: info.price ?? null, cover: info.cover || '',
    size: info.size || '', _height: info.height, condition: 'new', genre: quick ? $('#scanGenre').value : '', tags: [], libs: [], memo: '',
  };
  if (quick) {
    if (!book.title) { toast(`見つかりませんでした：${isbnPretty(isbn)}`); return; }
    if (book.kind === 'owned' && !book.size) {
      // 判型が分からないときは、続けて登録を止めて編集画面で選んでもらう（判型は必須）
      await stopScan();
      openEdit(book, '判型が自動で分からなかったので、選んでから保存してください。');
      return;
    }
    saveBook(book); render();
    toast(`登録しました（${KIND_LABEL[book.kind]}）：${book.title}`);
    bgCheck(book.id);
    return;
  }
  if ($('#dlgAdd').open) $('#dlgAdd').close();
  if ($('#dlgSearch').open) $('#dlgSearch').close();
  openEdit(book, info.found ? `取得元：${info.sources.join('・')}` : '書誌が見つかりませんでした。手で入力してください。');
}

/* ---------- 書名・著者で探す（国立国会図書館サーチ＋Google Books） ---------- */
async function searchNDL(params) {
  const qs = Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
  const xml = await fetchText(`https://ndlsearch.ndl.go.jp/api/opensearch?${qs}&cnt=40&dpid=iss-ndl-opac`, 30000);
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const all = el => [...el.getElementsByTagName('*')];
  return [...doc.getElementsByTagName('item')].map(it => {
    const kids = all(it);
    const get = n => { const e = kids.find(x => x.localName === n && x.prefix === 'dc'); return e ? e.textContent.trim() : ''; };
    const getAll = n => kids.filter(x => x.localName === n).map(x => x.textContent.trim());
    const cats = getAll('category');
    const isbn = kids.filter(x => x.localName === 'identifier' && /ISBN/.test(x.getAttribute('xsi:type') || ''))
      .map(x => isbnNormalize(x.textContent)).find(Boolean) || '';
    const hm = getAll('extent').join(' ').match(/(\d+(?:\.\d+)?)\s*cm/);
    const pm = (getAll('price')[0] || '').replace(/[,，]/g, '').match(/\d+/);
    return {
      src: 'ndl', isbn, ebook: cats.includes('電子'),
      title: get('title') || (it.getElementsByTagName('title')[0] || {}).textContent || '',
      authors: [...new Set(getAll('creator').map(cleanName).filter(Boolean))].join('、'),
      publisher: getAll('publisher')[0] || '',
      pubdate: fmtDate(getAll('issued')[0] || get('date')),
      price: pm ? +pm[0] : null,
      height: hm ? +hm[1] : null,
    };
  }).filter(r => r.title && !r.ebook);
}
async function searchGoogle(q) {
  const j = await fetchJson(`https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(q)}&maxResults=30&printType=books&langRestrict=ja`, 10000);
  return (j.items || []).map(it => {
    const v = it.volumeInfo || {};
    const ids = v.industryIdentifiers || [];
    const isbn = isbnNormalize((ids.find(i => i.type === 'ISBN_13') || ids.find(i => i.type === 'ISBN_10') || {}).identifier);
    const img = v.imageLinks && (v.imageLinks.thumbnail || v.imageLinks.smallThumbnail);
    return {
      src: 'google', isbn: isbn || '',
      title: [v.title, v.subtitle].filter(Boolean).join(' '),
      authors: (v.authors || []).join('、'), publisher: v.publisher || '', pubdate: fmtDate(v.publishedDate),
      price: null, height: null, cover: img ? img.replace(/^http:/, 'https:') : '',
    };
  }).filter(r => r.title);
}

let searchSeq = 0, searchResults = [];
async function runSearch(q) {
  q = q.trim();
  if (!q) return;
  const seq = ++searchSeq;
  searchResults = [];
  $('#searchList').innerHTML = '';
  $('#searchMsg').textContent = '検索中…（国立国会図書館は少し時間がかかります）';
  const merge = rows => {
    if (seq !== searchSeq) return;
    for (const r of rows) {
      const same = r.isbn
        ? searchResults.find(x => x.isbn === r.isbn)
        : searchResults.find(x => !x.isbn && x.title === r.title && x.authors === r.authors);
      if (same) { for (const k in r) if (!same[k] && r[k]) same[k] = r[k]; }
      else searchResults.push(r);
    }
    // 並び順：書名に言葉が多く入っているもの → 著者に入っているもの → ISBNあり → 新しいもの
    const words = q.normalize('NFKC').toLowerCase().split(/\s+/).filter(Boolean);
    const score = r => {
      const t = (r.title || '').normalize('NFKC').toLowerCase(), a = (r.authors || '').normalize('NFKC').toLowerCase().replace(/\s/g, '');
      let s = 0;
      for (const w of words) { if (t.includes(w)) s += 3; if (a.includes(w)) s += 2; }
      const main = t.split(/\s*[:：]/)[0].replace(/\s/g, '');
      if (main === words.join('') || words.includes(main)) s += 5;   // 書名そのものが一致
      else if (words.some(w => main.startsWith(w))) s += 1;
      if (r.isbn) s += 1;
      return s;
    };
    searchResults.forEach(r => { r._s = score(r); });
    searchResults.sort((x, y) => y._s - x._s || (y.pubdate || '').localeCompare(x.pubdate || ''));
    renderSearch();
  };
  let ndlOk = 0;
  const ndl = p => searchNDL(p).then(rows => { ndlOk++; merge(rows); }).catch(() => {});
  // 国会図書館は同時に何本も問い合わせると断られるので、1本ずつ順に
  // 2語のときは「書名＋著者」の組み合わせでも探す（例：「憲法 芦部」）
  const w = q.split(/\s+/).filter(Boolean);
  const plan = w.length === 2
    ? [{ title: w[0], creator: w[1] }, { title: w[1], creator: w[0] }, { any: q }]
    : [{ any: q }];
  const ndlSeq = (async () => { for (const p of plan) { if (seq !== searchSeq) return; await ndl(p); } })();
  await Promise.all([searchGoogle(q).then(merge).catch(() => {}), ndlSeq]);
  if (!ndlOk && seq === searchSeq) $('#searchMsg').dataset.ndlErr = '1';
  if (seq !== searchSeq) return;
  const err = $('#searchMsg').dataset.ndlErr; delete $('#searchMsg').dataset.ndlErr;
  $('#searchMsg').textContent = searchResults.length
    ? `${searchResults.length}件見つかりました。登録する本を押してください。${err ? '（国立国会図書館には接続できませんでした）' : ''}`
    : '見つかりませんでした。言葉を変えて試してください。';
}
function renderSearch() {
  const own = new Map(state.books.filter(b => b.isbn).map(b => [b.isbn, b]));
  $('#searchList').innerHTML = searchResults.map((r, i) => {
    // 書影は いくつかの取得先を順に試す（だめなら色つきの仮表紙のまま）
    const isbn10 = r.isbn && isbn13to10(r.isbn);
    const urls = [r.cover,
      r.isbn && `https://cover.openbd.jp/${r.isbn}.jpg`,
      r.isbn && `https://ndlsearch.ndl.go.jp/thumbnail/${r.isbn}.jpg`,
      isbn10 && `https://images-na.ssl-images-amazon.com/images/P/${isbn10}.09.MZZZZZZZ.jpg`].filter(Boolean);
    const dup = r.isbn && own.get(r.isbn);
    const img = urls.length ? `<img src="${esc(urls[0])}" data-alt="${esc(urls.slice(1).join('|'))}" alt="" loading="lazy" onload="if(this.naturalWidth<2)this.onerror()" onerror="const a=(this.dataset.alt||'').split('|').filter(Boolean);if(a.length){this.dataset.alt=a.slice(1).join('|');this.src=a[0]}else this.remove()">` : '';
    return `<button type="button" class="sr" data-i="${i}">
      <span class="sr-c" style="background:hsl(${hue(r.title)} 35% 38%)">${img}</span>
      <span class="sr-b">
        <span class="t">${esc(r.title)}</span>
        <span class="a">${esc(r.authors)}</span>
        <span class="a">${esc([r.publisher, r.pubdate].filter(Boolean).join('・'))}</span>
        <span class="a">${r.isbn ? 'ISBN ' + esc(isbnPretty(r.isbn)) : 'ISBNなし'}${dup ? `　<b class="own">登録済み（${esc(KIND_LABEL[dup.kind])}）</b>` : ''}</span>
      </span>
    </button>`;
  }).join('');
}
$('#searchList').onclick = async e => {
  const el = e.target.closest('.sr'); if (!el) return;
  const r = searchResults[+el.dataset.i]; if (!r) return;
  if (r.isbn) {
    $('#searchMsg').textContent = `「${r.title}」の書誌を取得中…`;
    await registerIsbn(r.isbn);
  } else {
    $('#dlgSearch').close();
    openEdit({
      kind: addKind, isbn: '', title: r.title, authors: r.authors, publisher: r.publisher, pubdate: r.pubdate,
      price: r.price, cover: r.cover || '', size: sizeFromHeight(r.height), _height: r.height, condition: 'new', genre: '', tags: [], libs: [], memo: '',
    }, '検索結果から入れました（ISBNなし）');
  }
};
$('#formSearch').onsubmit = e => { e.preventDefault(); $('#kwInput').blur(); runSearch($('#kwInput').value); };
$('#btnSearchClose').onclick = () => { searchSeq++; $('#dlgSearch').close(); };

/* ---------- バーコード ---------- */
/* 端末に BarcodeDetector があればそれを使い（Android の Chrome など・高速）、
   なければ zxing-wasm 版の互換部品を使う（iPhone など）。 */
const PONYFILL_URL = 'https://cdn.jsdelivr.net/npm/barcode-detector@3.2.3/dist/es/ponyfill.js/+esm';
let detector = null, stream = null, scanning = false, lastCode = '', lastAt = 0, busy = false;
const cropCanvas = document.createElement('canvas');
const cropCtx = cropCanvas.getContext('2d', { willReadFrequently: true });

let detKind = '', scanStat = { frames: 0, err: '', res: '', zoom: '' };

async function getDetector() {
  if (detector) return detector;
  try {
    if ('BarcodeDetector' in window && (await window.BarcodeDetector.getSupportedFormats()).includes('ean_13')) {
      detector = new window.BarcodeDetector({ formats: ['ean_13'] });
      detKind = '端末';
      return detector;
    }
  } catch (e) { /* 互換部品へ */ }
  const mod = await import(PONYFILL_URL);
  const d = new mod.BarcodeDetector({ formats: ['ean_13'] });
  // 読み取り部品（wasm）をここで読み込んでおく（失敗したらここで分かる）
  const c = document.createElement('canvas'); c.width = c.height = 8;
  await d.detect(c);
  detector = d; detKind = '互換';
  return detector;
}

function showScanStat() {
  const s = scanStat;
  $('#scanStat').textContent = `読取：${detKind || '準備中'}　カメラ：${s.res || '-'}${s.zoom ? '　ズーム×' + s.zoom : ''}　試行：${s.frames}${s.err ? '　エラー：' + s.err : ''}`;
}

async function startScan() {
  $('#dlgAdd').close();
  $('#scanMsg').textContent = '準備中…';
  $('#btnTorch').hidden = true;
  $('#dlgScan').showModal();
  try {
    const [det, st] = await Promise.all([
      getDetector(),
      navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
      }),
    ]);
    stream = st;
    const track = stream.getVideoTracks()[0];
    const caps = track.getCapabilities ? track.getCapabilities() : {};
    const adv = {};
    if ((caps.focusMode || []).includes('continuous')) adv.focusMode = 'continuous';
    // 少し離した位置でもバーコードが大きく写るよう、ズームできる機種では約2倍にする
    // （近づけすぎるとピントが合わない機種への対策）
    if (caps.zoom && caps.zoom.max >= 1.5) adv.zoom = Math.min(2, caps.zoom.max);
    if (Object.keys(adv).length) {
      try { await track.applyConstraints({ advanced: [adv] }); } catch (e) {}
    }
    const st2 = track.getSettings ? track.getSettings() : {};
    scanStat = { frames: 0, err: '', res: '', zoom: st2.zoom && st2.zoom > 1 ? Math.round(st2.zoom * 10) / 10 : '' };
    if (caps.torch) $('#btnTorch').hidden = false;
    const v = $('#camVideo');
    v.srcObject = stream;
    await v.play();
    scanStat.res = `${v.videoWidth}×${v.videoHeight}`;
    $('#scanMsg').textContent = '';
    showScanStat();
    scanning = true;
    scanLoop(det);
  } catch (e) {
    $('#scanMsg').textContent = (e && e.name === 'NotAllowedError')
      ? 'カメラが許可されていません。ブラウザの設定でこのサイトのカメラを許可してください。'
      : 'カメラを起動できませんでした（' + (e.message || e) + '）';
    scanStat.err = String(e && (e.message || e)).slice(0, 60);
    showScanStat();
  }
}

// 画面に出ている枠が、カメラ映像のどこに当たるかを求める（object-fit: cover を考慮）
function frameRectInVideo(v) {
  const vw = v.videoWidth, vh = v.videoHeight;
  const box = v.getBoundingClientRect(), fr = $('.cam-frame').getBoundingClientRect();
  if (!box.width || !fr.width) return { x: 0, y: Math.round(vh * 0.3), w: vw, h: Math.round(vh * 0.4) };
  const s = Math.max(box.width / vw, box.height / vh);
  const offX = (box.width - vw * s) / 2, offY = (box.height - vh * s) / 2;
  let x = (fr.left - box.left - offX) / s, y = (fr.top - box.top - offY) / s;
  let w = fr.width / s, h = fr.height / s;
  // 枠から少しはみ出していても読めるよう、上下左右に余裕を持たせる
  const mx = w * 0.05, my = h * 0.3;
  x -= mx; w += mx * 2; y -= my; h += my * 2;
  x = Math.max(0, x); y = Math.max(0, y);
  w = Math.min(vw - x, w); h = Math.min(vh - y, h);
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}

async function scanLoop(det) {
  const v = $('#camVideo');
  let n = 0;
  while (scanning) {
    if (v.readyState >= 2 && v.videoWidth) {
      // 画面の枠（横長）に当たる部分だけを切り出して読む → 速く、誤読も減る
      const r = frameRectInVideo(v);
      // 大きさを変えながら試す：そのまま／拡大（映像が粗いとき）／縮小（少しぼけているとき）
      const mode = n++ % 3;
      let scale = Math.min(1, 1280 / r.w);
      if (mode === 1) scale = r.w < 1000 ? Math.min(2.5, 1200 / r.w) : 0.75;
      if (mode === 2) scale = Math.min(0.5, 640 / r.w);
      cropCanvas.width = Math.max(1, Math.round(r.w * scale));
      cropCanvas.height = Math.max(1, Math.round(r.h * scale));
      cropCtx.imageSmoothingEnabled = true;
      cropCtx.imageSmoothingQuality = 'high';
      cropCtx.drawImage(v, r.x, r.y, r.w, r.h, 0, 0, cropCanvas.width, cropCanvas.height);
      try {
        const vals = (await det.detect(cropCanvas)).map(c => c.rawValue);
        // 上の段（ISBN）と下の段（価格）が両方写っていたら、ISBN を優先する
        const hit = vals.find(t => isbnNormalize(t)) || vals[0];
        if (hit) await onCode(hit);
      } catch (e) { scanStat.err = String(e && (e.message || e)).slice(0, 60); }
      scanStat.frames++;
      if (scanStat.frames % 10 === 0) {
        scanStat.res = `${v.videoWidth}×${v.videoHeight}`;
        showScanStat();
      }
    }
    await new Promise(r => setTimeout(r, 15));
  }
}

async function stopScan() {
  scanning = false;
  if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; }
  $('#camVideo').srcObject = null;
  $('#btnTorch').classList.remove('on');
  if ($('#dlgScan').open) $('#dlgScan').close();
}

$('#btnTorch').onclick = async () => {
  if (!stream) return;
  const track = stream.getVideoTracks()[0];
  const on = !$('#btnTorch').classList.contains('on');
  try { await track.applyConstraints({ advanced: [{ torch: on }] }); $('#btnTorch').classList.toggle('on', on); } catch (e) {}
};

function flashHit() {
  const f = $('.cam-frame');
  f.classList.add('hit');
  setTimeout(() => f.classList.remove('hit'), 400);
}

async function onCode(text) {
  const isbn = isbnNormalize(text);
  if (!isbn) {
    if (/^19[12]/.test(text)) $('#scanMsg').textContent = '下の段（価格のバーコード）です。上の段を読ませてください。';
    return;
  }
  const now = Date.now();
  if (busy || (isbn === lastCode && now - lastAt < 4000)) return;
  if ($('#scanCont').checked && addKind === 'owned' && !$('#scanGenre').value) {
    $('#scanMsg').textContent = '蔵書を続けて登録するときは、先にジャンルを選んでください。';
    return;
  }
  lastCode = isbn; lastAt = now;
  if (navigator.vibrate) navigator.vibrate(60);
  flashHit();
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
  const cols = [['区分', b => KIND_LABEL[b.kind] || ''], ['ISBN', b => b.isbn], ['書名', b => b.title], ['著者', b => b.authors],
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
[['#fGenre', 'genre'], ['#fTag', 'tag'], ['#fSize', 'size'], ['#fNew', 'newer'], ['#fCond', 'cond'], ['#fLib', 'lib'], ['#sort', 'sort']]
  .forEach(([s, k]) => $(s).onchange = e => { filt[k] = e.target.value; render(); });
$('#shelf').onclick = e => {
  const el = e.target.closest('.book'); if (!el) return;
  const b = state.books.find(x => x.id === el.dataset.id);
  if (b) openEdit({ ...b, tags: [...(b.tags || [])], libs: (b.libs || []).map(l => ({ ...l })) });
};
$('#btnAdd').onclick = () => { getDetector().catch(() => {}); openAdd(kind); };
$('#addKind').onchange = e => { if (e.target.name === 'addkind') addKind = e.target.value; };
$('#btnScan').onclick = () => {
  $('#scanKind').textContent = `登録先：${KIND_LABEL[addKind]}`;
  const sg = $('#scanGenre'), cur = sg.value;
  sg.innerHTML = `<option value="">${addKind === 'owned' ? 'ジャンルを選んでください' : 'ジャンル（あとで選ぶ）'}</option>` + state.genres.map(g => `<option>${esc(g)}</option>`).join('');
  sg.value = state.genres.includes(cur) ? cur : '';
  toggleScanCont();
  startScan();
};
function toggleScanCont() { $('#scanGenreRow').hidden = !$('#scanCont').checked; }
$('#scanCont').onchange = toggleScanCont;
$('#btnSearch').onclick = () => {
  $('#dlgAdd').close();
  $('#searchKind').textContent = `登録先：${KIND_LABEL[addKind]}`;
  $('#dlgSearch').showModal();
  renderSearch();
  if (!searchResults.length) $('#searchMsg').textContent = '';
  setTimeout(() => $('#kwInput').focus(), 50);
};
$('#btnScanClose').onclick = stopScan;
$('#dlgScan').addEventListener('cancel', e => { e.preventDefault(); stopScan(); });
$('#formIsbn').onsubmit = e => {
  e.preventDefault();
  const isbn = isbnNormalize($('#isbnInput').value);
  if (!isbn) { $('#addMsg').textContent = 'ISBNの形が正しくありません（桁数かチェック数字を確認してください）。'; return; }
  registerIsbn(isbn);
};
$('#btnManual').onclick = () => { $('#dlgAdd').close(); openEdit({ kind: addKind, isbn: '' }); };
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
  if (data.kind === 'owned' && !data.genre) { toast('蔵書はジャンルを選んでください'); $('#eGenre').focus(); return; }
  if (data.kind === 'owned' && !data.size) { toast('蔵書は判型を選んでください'); $('#eSize').focus(); return; }
  const wasKind = editing.kind;
  const live = editing.id && state.books.find(b => b.id === editing.id);
  const obj = { ...editing, ...(live || {}), ...data };   // 版の確認結果など、編集中に変わった値を失わないように
  saveBook(obj);
  if (!editing.id) bgCheck(obj.id);
  $('#dlgEdit').close();
  if (editing.id && wasKind && wasKind !== data.kind) toast(`「${KIND_LABEL[data.kind]}」に移しました`);
  else if (!editing.id && data.kind !== kind) toast(`「${KIND_LABEL[data.kind]}」に登録しました`);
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
$('#btnEdAll').onclick = async () => {
  if (edRunning) { $('#edMsg').textContent = 'いま確認中です。しばらくお待ちください。'; return; }
  const btn = $('#btnEdAll');
  btn.disabled = true;
  const r = await runEditionChecks({ all: true, onProgress: (d, n) => { $('#edMsg').textContent = `確認中… ${d} / ${n} 冊`; } });
  btn.disabled = false;
  $('#edMsg').textContent = r ? `${r.checked}冊を確認しました。${r.found ? `新しい版が見つかった本：${r.found}冊` : '新しく見つかった版はありません。'}` : '';
};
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

// 二本指での拡大縮小を止める（iPhone はページの設定だけでは止まらないため）
['gesturestart', 'gesturechange', 'gestureend'].forEach(t => document.addEventListener(t, e => e.preventDefault(), { passive: false }));
document.addEventListener('touchmove', e => { if (e.touches.length > 1 || (e.scale && e.scale !== 1)) e.preventDefault(); }, { passive: false });

render();
// 開いて少したってから、確認から日がたった本を少しずつ確認する
setTimeout(() => { if (navigator.onLine !== false) runEditionChecks().catch(() => {}); }, 4000);
