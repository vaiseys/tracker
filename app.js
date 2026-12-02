'use strict';

// ---------- Data model ----------
// state.entries: one weight per day, { id, date, kg, note, deleted, updatedAt }, where id is the date ("2026-12-02").
//   Weights are always stored in kilograms (2 decimals), whatever unit you view them in.
// state.settings: values shared by all your devices, like { id: 'goal', value: '75', updatedAt } (goal in kg).
// Every record carries `updatedAt`; when two copies differ, the newer one wins. Deleted weights stay for 30 days,
// marked `deleted`, so the deletion can reach the sheet and your other devices.

const STORE_KEY = 'weight-app-v1';
const KG_PER_LB = 0.45359237;
const DAY = 864e5;

const ICONS = {
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  minus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 12h14"/></svg>',
  close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  more: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>',
};

// ---------- Utilities ----------
const $ = (sel, root = document) => root.querySelector(sel);
const nowISO = () => new Date().toISOString();
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const isoDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const todayISO = () => isoDate(new Date());
const parseDate = (iso) => new Date(iso + 'T00:00:00');
const addDays = (iso, n) => { const d = parseDate(iso); d.setDate(d.getDate() + n); return isoDate(d); };
const parseNum = (str) => {
  const n = parseFloat(String(str ?? '').replace(',', '.').replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) ? n : NaN;
};
const round2 = (n) => Math.round(n * 100) / 100;

// "Today", "Yesterday", "Wed, Dec 2", or "Wed, Dec 2, 2025" when it isn't this year.
function fmtDate(iso, { weekday = true, year = 'auto' } = {}) {
  if (iso === todayISO()) return 'Today';
  if (iso === addDays(todayISO(), -1)) return 'Yesterday';
  const d = parseDate(iso);
  const opts = { month: 'short', day: 'numeric' };
  if (weekday) opts.weekday = 'short';
  if (year === true || (year === 'auto' && d.getFullYear() !== new Date().getFullYear())) opts.year = 'numeric';
  return d.toLocaleDateString('en-US', opts);
}
const sinceDate = (iso) => fmtDate(iso, { weekday: false }).replace(/^(Today|Yesterday)$/, (w) => w.toLowerCase());
const fmtFullDate = (iso) => parseDate(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

// Turns "2026-12-02", "12/2/2026" or "Wednesday, Dec 02, 2026" into "2026-12-02". Returns '' if it can't.
function toISODate(s) {
  s = String(s ?? '').trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  if (m) return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  const t = Date.parse(s);
  return Number.isFinite(t) ? isoDate(new Date(t)) : '';
}

// ---------- Units ----------
const unit = () => getPref('unit');
const toUnit = (kg) => (unit() === 'lb' ? kg / KG_PER_LB : kg);
const toKg = (v) => round2(unit() === 'lb' ? v * KG_PER_LB : v);
const fmtW = (kg) => toUnit(kg).toFixed(1);
const fmtWU = (kg) => `${fmtW(kg)} ${unit()}`;
const roundedChange = (kgDiff) => Math.round(toUnit(kgDiff) * 10) / 10;
function fmtDelta(kgDiff) {
  const v = roundedChange(kgDiff);
  return v === 0 ? '0.0' : (v > 0 ? '+' : '−') + Math.abs(v).toFixed(1);
}

// ---------- State ----------
function load() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}
function save() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(state));
  } catch {
    toast('Could not save on this device');
  }
}
const freshState = () => ({ version: 1, entries: [], settings: [] });

let state = load() || freshState();
const ui = { entries: [], chart: null };

const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
const live = () => state.entries.filter((e) => !e.deleted && e.kg > 0).sort(byDate);
const entryById = (id) => state.entries.find((e) => e.id === id);

const setting = (id) => state.settings.find((s) => s.id === id)?.value ?? null;
function setSetting(id, value) {
  const s = state.settings.find((x) => x.id === id);
  if (s) Object.assign(s, { value, updatedAt: nowISO() });
  else state.settings.push({ id, value, updatedAt: nowISO() });
}
function goalKg() {
  const v = parseFloat(setting('goal'));
  return Number.isFinite(v) && v > 0 ? v : null;
}

// Adds or replaces the weight for a day.
function putEntry({ date, kg, note }, t = nowISO()) {
  const rec = { id: date, date, kg, note: note || '', deleted: false, updatedAt: t };
  const cur = entryById(date);
  if (cur) Object.assign(cur, rec);
  else state.entries.push(rec);
}

// Green when a change moves toward your goal, red when it moves away. Plain without a goal.
function deltaClass(kgDiff) {
  const goal = goalKg();
  const last = ui.entries[ui.entries.length - 1];
  const v = roundedChange(kgDiff);
  if (goal == null || !last || !v) return 'muted';
  const want = Math.sign(goal - last.kg);
  if (!want) return 'muted';
  return Math.sign(v) === want ? 'pos' : 'neg';
}

function commit() {
  save();
  render();
  scheduleSync();
}

// ---------- Google Sheets sync ----------
// The phone is the source of truth for speed and offline use. Every sync pushes records changed
// since the last sync and gets back the sheet's full copy; for each record the newest
// `updatedAt` wins. Sync settings live in their own key so erasing weights keeps them.
const SYNC_KEY = 'weight-sync-v1';
const COLLS = ['entries', 'settings'];
let syncCfg = (() => {
  try { return JSON.parse(localStorage.getItem(SYNC_KEY)) || {}; } catch { return {}; }
})();
let syncing = false, syncAgain = false, syncTimer;

function saveSyncCfg() {
  try { localStorage.setItem(SYNC_KEY, JSON.stringify(syncCfg)); } catch {}
}
function newSyncKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  return Array.from(bytes, (b) => 'abcdefghjkmnpqrstuvwxyz23456789'[b % 31]).join('');
}
function scheduleSync(delay = 1500) {
  if (!syncCfg.url) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => syncNow(), delay);
}

async function callSync(push) {
  let res;
  try {
    res = await fetch(syncCfg.url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // plain text avoids a CORS preflight, which Apps Script can't answer
      body: JSON.stringify({ key: syncCfg.key, push }),
    });
  } catch {
    throw new Error(navigator.onLine ? 'Could not reach the sheet. Check the script URL, and that access is set to "Anyone".' : 'Offline. Will sync when you are back online.');
  }
  let body;
  try { body = await res.json(); } catch { throw new Error('The script URL did not reply as expected. Make sure it ends in /exec.'); }
  if (!body.ok) throw new Error(body.error || 'Sync failed.');
  return body.data;
}

function mergeRemote(data) {
  for (const coll of COLLS) {
    const byId = new Map(state[coll].map((r) => [r.id, r]));
    for (const r of data[coll] || []) {
      const mine = byId.get(r.id);
      if (!mine || r.updatedAt > mine.updatedAt) byId.set(r.id, r);
    }
    state[coll] = [...byId.values()];
  }
}

async function syncNow({ manual = false } = {}) {
  if (!syncCfg.url) return;
  if (syncing) { syncAgain = true; return; }
  syncing = true;
  render();
  const started = nowISO();
  try {
    const first = !syncCfg.lastSync;
    const push = Object.fromEntries(COLLS.map((c) => [c, state[c].filter((r) => first || r.updatedAt > syncCfg.lastSync)]));
    mergeRemote(await callSync(push));
    syncCfg.lastSync = started;
    // Match the sheet's 30-day cleanup: forget deleted weights that are old and already synced.
    const cutoff = new Date(Date.now() - 30 * DAY).toISOString();
    state.entries = state.entries.filter((e) => !(e.deleted && e.updatedAt < cutoff));
    syncCfg.error = null;
    if (manual) toast('Synced with Google Sheets');
  } catch (err) {
    syncCfg.error = err.message;
    if (manual) toast(err.message);
  } finally {
    syncing = false;
    saveSyncCfg();
    save();
    render();
    if (syncAgain) { syncAgain = false; scheduleSync(0); }
  }
}

function ago(iso) {
  const mins = Math.round((Date.now() - new Date(iso)) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  if (mins < 60 * 24) return `${Math.round(mins / 60)} hr ago`;
  return plural(Math.round(mins / 1440), 'day') + ' ago';
}
function syncLabel() {
  if (!syncCfg.url) return 'Sync: set up';
  if (syncing) return 'Syncing…';
  if (syncCfg.error) return '⚠ Sync problem';
  return syncCfg.lastSync ? `Synced ${ago(syncCfg.lastSync)}` : 'Not synced yet';
}

// ---------- Main view ----------
function render() {
  const entries = live();
  ui.entries = entries;
  ui.chart = null;
  $('#app').innerHTML = `
    <header class="appbar">
      <div class="appbar-row">
        <div class="brand"><img src="icon.svg" alt=""><span>Tracker</span></div>
        <button class="icon-btn" data-action="menu" aria-label="Menu">${ICONS.more}</button>
      </div>
    </header>
    <main>
      <div class="statusline">
        <button class="sync-link${syncCfg.error ? ' neg' : ''}" data-action="sync-settings">${syncLabel()}</button>
        <span>${entries.length ? plural(entries.length, 'weight') : ''}</span>
      </div>
      ${entries.length ? heroView(entries) + chartView(entries) + historyView(entries) : emptyView()}
      <div class="fab-spacer"></div>
    </main>
    <button class="fab" data-action="new-entry" aria-label="Add weight">${ICONS.plus}</button>`;
}

function emptyView() {
  return `<div class="empty">
    <div class="empty-title">No weights yet</div>
    <p>Tap <b>+</b> to add today’s weight.</p>
    <p>Bringing a history over? <button class="link" data-action="import">Import a CSV file</button>.</p>
  </div>`;
}

function heroView(entries) {
  const last = entries[entries.length - 1];
  const prev = entries[entries.length - 2];
  const goal = goalKg();
  let sub = esc(fmtDate(last.date));
  if (prev) {
    const d = last.kg - prev.kg;
    sub += ` · <span class="${deltaClass(d)}">${fmtDelta(d)}</span> since ${esc(sinceDate(prev.date))}`;
  }
  let goalLine = '';
  if (goal != null) {
    const left = Math.abs(roundedChange(last.kg - goal));
    goalLine = `<button class="goal-pill" data-action="goal">Goal ${fmtWU(goal)} · ${left ? `${left.toFixed(1)} ${unit()} to go` : 'reached'}</button>`;
  }
  return `<section class="hero">
    <button class="hero-main" data-action="open-entry" data-id="${last.id}" aria-label="Edit latest weight">
      <span class="big">${fmtW(last.kg)}</span><span class="big-unit">${unit()}</span>
    </button>
    <div class="muted">${sub}</div>
    ${goalLine}
  </section>`;
}

// ---------- Chart ----------
const RANGES = [['1m', '1M', 30], ['3m', '3M', 91], ['6m', '6M', 182], ['1y', '1Y', 365], ['5y', '5Y', 1826], ['all', 'All', null]];
const GAP_DAYS = 60;

function chartView(entries) {
  const range = RANGES.find((r) => r[0] === getPref('range')) || RANGES[3];
  const last = entries[entries.length - 1];
  const end = todayISO() > last.date ? todayISO() : last.date;
  const start = range[2] ? addDays(end, -range[2]) : entries[0].date;
  const inRange = entries.filter((e) => e.date >= start);
  const before = entries.filter((e) => e.date < start).pop(); // lets the line come in from the left edge

  const chips = `<div class="ranges" role="group" aria-label="Chart range">${RANGES.map(([id, label]) =>
    `<button class="${id === range[0] ? 'on' : ''}" data-action="range" data-range="${id}">${label}</button>`).join('')}</div>`;

  if (!inRange.length) {
    return `<section class="card">${chips}<p class="chart-empty muted">No weights in this range. Your last one was ${esc(fmtDate(last.date))}.</p></section>`;
  }

  const first = inRange[0];
  const change = inRange.length > 1
    ? `<span class="${deltaClass(last.kg - first.kg)}">${fmtDelta(last.kg - first.kg)} ${unit()}</span> since ${esc(sinceDate(first.date))}`
    : 'Only 1 weight in this range';
  const kgs = inRange.map((e) => e.kg);
  const avg = kgs.reduce((a, b) => a + b, 0) / kgs.length;
  const width = Math.max(260, Math.min($('#app').clientWidth || 360, 640) - 34);

  return `<section class="card">
    ${chips}
    <div class="chart-summary">${change}</div>
    ${chartSVG(inRange, before, start, end, width)}
    ${kgs.length > 1 ? `<div class="stats">
      <span>Low <b>${fmtW(Math.min(...kgs))}</b></span>
      <span>Average <b>${fmtW(avg)}</b></span>
      <span>High <b>${fmtW(Math.max(...kgs))}</b></span>
    </div>` : ''}
  </section>`;
}

function niceStep(span) {
  for (const s of [0.2, 0.5, 1, 2, 5, 10, 20, 50, 100]) if (span / s <= 4) return s;
  return 200;
}

function xTicks(start, end) {
  const days = (parseDate(end) - parseDate(start)) / DAY;
  const ticks = [];
  if (days <= 45) {
    for (let d = end; d >= start; d = addDays(d, -7)) ticks.unshift([d, parseDate(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })]);
    return ticks;
  }
  const s = parseDate(start), e = parseDate(end);
  if (days <= 400) {
    const every = days <= 200 ? 1 : 2;
    for (let d = new Date(s.getFullYear(), s.getMonth() + 1, 1); d <= e; d.setMonth(d.getMonth() + every)) {
      ticks.push([isoDate(d), d.toLocaleDateString('en-US', { month: 'short' })]);
    }
    return ticks;
  }
  const years = e.getFullYear() - s.getFullYear();
  const every = years > 16 ? 4 : years > 8 ? 2 : 1;
  for (let y = s.getFullYear() + 1; y <= e.getFullYear(); y++) {
    if ((e.getFullYear() - y) % every === 0) ticks.push([`${y}-01-01`, String(y)]);
  }
  return ticks;
}

function chartSVG(inRange, before, start, end, W) {
  const H = 210, padL = 38, padR = 14, padT = 30, padB = 24;
  const t0 = parseDate(start).getTime();
  const tSpan = Math.max(parseDate(end).getTime() - t0, DAY);
  const X = (iso) => padL + ((parseDate(iso).getTime() - t0) / tSpan) * (W - padL - padR);

  // Value where the line crosses the left edge, so the y-axis has room for it.
  const values = inRange.map((e) => toUnit(e.kg));
  if (before) {
    const a = parseDate(before.date).getTime(), b = parseDate(inRange[0].date).getTime();
    const f = (t0 - a) / (b - a);
    values.push(toUnit(before.kg + (inRange[0].kg - before.kg) * f));
  }
  const goal = goalKg();
  let lo = Math.min(...values), hi = Math.max(...values);
  const minSpan = unit() === 'lb' ? 2 : 1;
  if (hi - lo < minSpan) { const mid = (hi + lo) / 2; lo = mid - minSpan / 2; hi = mid + minSpan / 2; }
  const step = niceStep(hi - lo);
  lo = Math.floor(lo / step) * step;
  hi = Math.ceil(hi / step) * step;
  const Y = (v) => padT + ((hi - v) / (hi - lo)) * (H - padT - padB);

  const grid = [];
  for (let v = lo; v <= hi + step / 2; v += step) {
    const y = Y(v).toFixed(1);
    grid.push(`<line class="grid" x1="${padL}" x2="${W - padR}" y1="${y}" y2="${y}"/>`);
    grid.push(`<text class="axis" x="${padL - 6}" y="${y}" dy="4" text-anchor="end">${v.toFixed(step < 1 ? 1 : 0)}</text>`);
  }
  const xt = xTicks(start, end)
    .map(([d, label]) => [X(d), label])
    .filter(([x]) => x > padL + 12 && x < W - padR - 12)
    .map(([x, label]) => `<line class="grid faint" x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${padT}" y2="${H - padB}"/><text class="axis" x="${x.toFixed(1)}" y="${H - 6}" text-anchor="middle">${label}</text>`);

  const pt = (e) => ({ x: X(e.date), y: Y(toUnit(e.kg)), t: parseDate(e.date).getTime(), date: e.date, kg: e.kg });
  const pts = inRange.map(pt);
  const linePts = (before ? [pt(before)] : []).concat(pts);
  // Long stretches with no weigh-ins are drawn dashed, so the line doesn't pretend to know what happened.
  const isGap = (a, b) => b.t - a.t > GAP_DAYS * DAY;
  const xy = (p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
  let solid = '', dashed = '';
  linePts.forEach((p, i) => {
    const q = linePts[i - 1];
    if (!q) solid += `M${xy(p)}`;
    else if (isGap(q, p)) { dashed += `M${xy(q)}L${xy(p)}`; solid += `M${xy(p)}`; }
    else solid += `L${xy(p)}`;
  });
  // Dots on every weigh-in when there's room; otherwise only on lone ones between gaps.
  const isolated = (i) => (!linePts[i - 1] || isGap(linePts[i - 1], linePts[i])) && (!linePts[i + 1] || isGap(linePts[i], linePts[i + 1]));
  const dots = linePts
    .filter((p, i) => p.date >= start && (pts.length <= 60 || isolated(i)))
    .map((p) => `<circle class="dot" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3"/>`).join('');
  let goalLine = '';
  if (goal != null && toUnit(goal) >= lo && toUnit(goal) <= hi) {
    const y = Y(toUnit(goal)).toFixed(1);
    goalLine = `<line class="goal" x1="${padL}" x2="${W - padR}" y1="${y}" y2="${y}"/><text class="goal-label" x="${W - padR}" y="${y}" dy="-5" text-anchor="end">Goal</text>`;
  }

  ui.chart = { pts, W, H, padT, padB };
  return `<svg class="chart" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Weight chart, ${plural(pts.length, 'weight')}">
    <defs><clipPath id="plot"><rect x="${padL}" y="${padT - 6}" width="${W - padL - padR + 4}" height="${H - padT - padB + 12}"/></clipPath></defs>
    ${grid.join('')}${xt.join('')}${goalLine}
    <g clip-path="url(#plot)"><path class="series gap" d="${dashed}"/><path class="series" d="${solid}"/>${dots}</g>
    <g class="cursor" hidden><line y1="${padT - 4}" y2="${H - padB}"/><circle r="5"/><text y="16"></text></g>
  </svg>`;
}

// Touching or dragging across the chart shows the nearest weight.
function showChartPoint(ev) {
  const svg = ev.target.closest?.('svg.chart');
  if (!svg || !ui.chart) return;
  const rect = svg.getBoundingClientRect();
  const x = (ev.clientX - rect.left) * (ui.chart.W / rect.width);
  let p = null;
  for (const q of ui.chart.pts) if (!p || Math.abs(q.x - x) < Math.abs(p.x - x)) p = q;
  if (!p) return;
  const g = svg.querySelector('.cursor');
  g.removeAttribute('hidden'); // SVG elements have no .hidden property
  g.querySelector('line').setAttribute('x1', p.x);
  g.querySelector('line').setAttribute('x2', p.x);
  g.querySelector('circle').setAttribute('cx', p.x);
  g.querySelector('circle').setAttribute('cy', p.y);
  const text = g.querySelector('text');
  text.textContent = `${fmtFullDate(p.date)} · ${fmtWU(p.kg)}`;
  const anchor = p.x < ui.chart.W * 0.3 ? 'start' : p.x > ui.chart.W * 0.7 ? 'end' : 'middle';
  text.setAttribute('text-anchor', anchor);
  text.setAttribute('x', anchor === 'start' ? Math.max(p.x - 4, 2) : anchor === 'end' ? Math.min(p.x + 4, ui.chart.W - 2) : p.x);
}

// ---------- History ----------
function historyView(entries) {
  const out = ['<section class="list">'];
  let year;
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i], prev = entries[i - 1];
    const y = e.date.slice(0, 4);
    if (y !== year) { out.push(`<div class="date-head">${y}</div>`); year = y; }
    const d = prev ? e.kg - prev.kg : null;
    out.push(`<button class="row entry" data-action="open-entry" data-id="${e.id}">
      <span class="row-title">${esc(fmtDate(e.date, { year: false }))}</span>
      <span class="row-amt">${fmtW(e.kg)}</span>
      <span class="row-note">${esc(e.note)}</span>
      <span class="row-delta ${d == null ? 'muted' : deltaClass(d)}">${d == null ? '' : fmtDelta(d)}</span>
    </button>`);
  }
  out.push('</section>');
  return out.join('');
}

// ---------- Sheets ----------
const sheetHead = (title) =>
  `<div class="sheet-head"><h2>${esc(title)}</h2><button type="button" class="icon-btn" data-action="close-sheet" aria-label="Close">${ICONS.close}</button></div>`;

function entrySheet(id) {
  const e = id ? entryById(id) : null;
  const last = ui.entries[ui.entries.length - 1];
  const value = e ? fmtW(e.kg) : last ? fmtW(last.kg) : '';
  return `<form data-form="entry" data-id="${e ? esc(e.id) : ''}" data-orig="${value}" autocomplete="off">
    ${sheetHead(e ? 'Edit weight' : 'Add weight')}
    <div class="stepper">
      <button type="button" class="step" data-action="step" data-step="-1" aria-label="0.1 less">${ICONS.minus}</button>
      <label class="weight-field"><input name="weight" inputmode="decimal" enterkeyhint="done" value="${value}" aria-label="Weight in ${unit()}"><span>${unit()}</span></label>
      <button type="button" class="step" data-action="step" data-step="1" aria-label="0.1 more">${ICONS.plus}</button>
    </div>
    <label><span>Date</span><input name="date" type="date" value="${e ? e.date : todayISO()}" max="${todayISO()}" required></label>
    <p class="replace-hint small" hidden></p>
    <label><span>Note</span><input name="note" value="${esc(e?.note)}" placeholder="Optional"></label>
    <div class="sheet-actions">
      ${e ? `<button type="button" class="btn danger" data-action="delete-entry" data-id="${esc(e.id)}">Delete</button>` : ''}
      <button class="btn primary">Save</button>
    </div>
  </form>`;
}

// Warns when the chosen date already has a different weight, since there's one weight per day.
function updateReplaceHint(form) {
  const date = form.elements.date.value;
  const other = date !== form.dataset.id && entryById(date);
  const hint = form.querySelector('.replace-hint');
  hint.hidden = !(other && !other.deleted);
  if (!hint.hidden) hint.textContent = `${date === todayISO() ? 'Today' : fmtFullDate(date)} already has ${fmtWU(other.kg)}. Saving replaces it.`;
}

function goalSheet() {
  const g = goalKg();
  return `<form data-form="goal" autocomplete="off">
    ${sheetHead('Goal weight')}
    <p class="muted small">Your goal shows as a dashed line on the chart, and changes toward it show in green.</p>
    <label class="weight-field solo"><input name="goal" inputmode="decimal" enterkeyhint="done" value="${g ? fmtW(g) : ''}" aria-label="Goal in ${unit()}"><span>${unit()}</span></label>
    <div class="sheet-actions">
      ${g ? '<button type="button" class="btn danger" data-action="goal-remove">Remove goal</button>' : ''}
      <button class="btn primary">Save</button>
    </div>
  </form>`;
}

function menuSheet() {
  const g = goalKg();
  return `${sheetHead('Menu')}
    <button class="menu-item" data-action="goal">${g ? `Goal weight: ${fmtWU(g)}` : 'Set a goal weight'}</button>
    <button class="menu-item" data-action="pref" data-pref="unit">Units: ${prefLabel('unit')}</button>
    <button class="menu-item" data-action="sync-settings">Google Sheets sync</button>
    <button class="menu-item" data-action="pref" data-pref="theme">Appearance: ${prefLabel('theme')}</button>
    <button class="menu-item" data-action="import">Import weights (CSV)</button>
    <button class="menu-item" data-action="export">Export weights (CSV)</button>
    <button class="menu-item" data-action="reset">Erase all weights</button>`;
}

// Per-device preferences, stored on their own and never synced.
const PREFS = {
  unit: {
    label: 'Units', key: 'weight-unit', default: 'kg',
    options: { kg: ['Kilograms', 'kg'], lb: ['Pounds', 'lb'] },
  },
  theme: {
    label: 'Appearance', key: 'weight-theme', default: 'auto', attr: true,
    options: { auto: ['Automatic', 'Match your phone’s setting'], light: ['Light', 'Always light'], dark: ['Dark', 'Always dark'] },
  },
  range: { key: 'weight-range', default: '1y', options: {} },
};
function getPref(name) {
  const p = PREFS[name];
  try { return localStorage.getItem(p.key) || p.default; } catch { return p.default; }
}
function setPref(name, value) {
  const p = PREFS[name];
  try {
    if (value === p.default) localStorage.removeItem(p.key);
    else localStorage.setItem(p.key, value);
  } catch {}
  if (!p.attr) return;
  if (value === p.default) delete document.documentElement.dataset[name];
  else document.documentElement.dataset[name] = value;
}
const prefLabel = (name) => PREFS[name].options[getPref(name)][0];
function prefSheet(name) {
  const p = PREFS[name], cur = getPref(name);
  return `${sheetHead(p.label)}
    ${Object.entries(p.options).map(([id, [label, hint]]) =>
      `<button class="menu-item choice" data-action="set-pref" data-pref="${name}" data-value="${id}">
        <span>${label}<span class="muted small"> · ${hint}</span></span><span class="check">${id === cur ? '✓' : ''}</span>
      </button>`).join('')}`;
}

function syncSheet() {
  const c = syncCfg;
  const steps = `<ol class="steps">
      <li>Make a new Google Sheet for your weights.</li>
      <li>In the sheet, open <b>Extensions → Apps Script</b> and paste in <a href="https://github.com/vaiseys/tracker/blob/main/sheets-sync/Code.gs" target="_blank" rel="noopener"><b>Code.gs</b></a>. The full guide is in the <a href="https://github.com/vaiseys/tracker#set-up-google-sheets-sync" target="_blank" rel="noopener">README</a>.</li>
      <li>Copy the sync key below into the <b>SECRET_KEY</b> line at the top of the script.</li>
      <li><b>Deploy → New deployment → Web app</b>. Execute as <b>Me</b>, access <b>Anyone</b>.</li>
      <li>Paste the web app URL below and tap Connect.</li>
    </ol>`;
  const status = c.error
    ? `<div class="banner neg-banner">${esc(c.error)}</div>`
    : `<p class="muted">${c.lastSync ? `Last synced ${ago(c.lastSync)}.` : 'Not synced yet.'}</p>`;
  return `<form data-form="sync" autocomplete="off">
    ${sheetHead('Google Sheets sync')}
    <p class="muted small">Your weights live on this device and are copied to a Google Sheet you own. Any device with the same script URL and sync key shares the same weights.</p>
    ${c.url ? status : steps}
    <label><span>Script URL</span><input name="url" type="url" placeholder="https://script.google.com/macros/s/…/exec" value="${esc(c.url)}"></label>
    <label><span>Sync key</span><div class="input-row"><input name="key" value="${esc(c.key || newSyncKey())}" spellcheck="false"><button type="button" class="btn" data-action="copy-key">Copy</button></div></label>
    <div class="sheet-actions">
      ${c.url ? '<button type="button" class="btn danger" data-action="sync-disconnect">Disconnect</button><button type="button" class="btn" data-action="sync-now">Sync now</button>' : ''}
      <button class="btn primary">${c.url ? 'Save' : 'Connect'}</button>
    </div>
  </form>`;
}

// Sheets push a history entry so the Android back button closes them.
function openSheet(html, focusSel) {
  const root = $('#sheet-root');
  const wasOpen = root.classList.contains('open');
  root.innerHTML = `<div class="backdrop" data-action="close-sheet"></div><div class="sheet" role="dialog">${html}</div>`;
  root.offsetHeight; // allow the slide-in transition to run
  root.classList.add('open');
  if (!wasOpen) history.pushState({ sheet: true }, '');
  const form = root.querySelector('form[data-form="entry"]');
  if (form) updateReplaceHint(form);
  if (focusSel) {
    const el = root.querySelector(focusSel);
    el?.focus();
    el?.select?.();
  }
}
function hideSheet() {
  const root = $('#sheet-root');
  root.classList.remove('open');
  setTimeout(() => { if (!root.classList.contains('open')) root.innerHTML = ''; }, 250);
}
function closeSheet() {
  if (history.state?.sheet) history.back();
  else hideSheet();
}
window.addEventListener('popstate', hideSheet);

let toastTimer;
function toast(msg, actionLabel, onAction) {
  const el = $('#toast');
  el.innerHTML = `<span>${esc(msg)}</span>${actionLabel ? `<button data-action="toast-action">${esc(actionLabel)}</button>` : ''}`;
  el.hidden = false;
  toast.onAction = onAction;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 4000);
}

// ---------- Actions ----------
function saveEntryForm(form) {
  const raw = form.elements.weight.value.trim();
  const v = parseNum(raw);
  const date = form.elements.date.value;
  const note = form.elements.note.value.trim();
  const old = form.dataset.id ? entryById(form.dataset.id) : null;
  if (!Number.isFinite(v)) return toast('Enter your weight');
  // Unchanged number: keep the stored value, so switching units doesn't nudge it by rounding.
  const kg = old && raw === form.dataset.orig ? old.kg : toKg(v);
  if (kg < 20 || kg > 400) return toast(`That doesn't look like a weight in ${unit()}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return toast('Pick a date');
  if (date > todayISO()) return toast('That date is in the future');
  const t = nowISO();
  if (old && old.id !== date) Object.assign(old, { deleted: true, updatedAt: t });
  putEntry({ date, kg, note }, t);
  commit();
  closeSheet();
  toast(old ? 'Weight updated' : `Saved ${fmtWU(kg)}`);
}

function deleteEntry(id) {
  const e = entryById(id);
  if (!e) return;
  Object.assign(e, { deleted: true, updatedAt: nowISO() });
  commit();
  closeSheet();
  toast(`Deleted ${fmtWU(e.kg)} on ${fmtFullDate(e.date)}`, 'Undo', () => {
    Object.assign(e, { deleted: false, updatedAt: nowISO() });
    commit();
  });
}

function saveGoalForm(form) {
  const raw = form.elements.goal.value.trim();
  if (!raw) return removeGoal();
  const v = parseNum(raw);
  const kg = toKg(v);
  if (!Number.isFinite(v) || kg < 20 || kg > 400) return toast(`That doesn't look like a weight in ${unit()}`);
  setSetting('goal', String(kg));
  commit();
  closeSheet();
}
function removeGoal() {
  setSetting('goal', '');
  commit();
  closeSheet();
}

// ---------- CSV ----------
function parseCSV(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',' || c === '\t') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

// Reads a CSV with a Date column and a weight column ("Weight (kg)", "Weight (lb)", or just "Weight",
// which is taken to be in your current units). An optional "Note" column comes along too.
function importCSV(text) {
  const rows = parseCSV(text.replace(/^﻿/, ''));
  if (rows.length < 2) return toast('No rows found in that file');
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const di = head.findIndex((h) => h.includes('date'));
  let wi = head.findIndex((h) => /\bkgs?\b|kilo/.test(h)), wUnit = 'kg';
  if (wi < 0) { wi = head.findIndex((h) => /\blbs?\b|pound/.test(h)); wUnit = 'lb'; }
  if (wi < 0) { wi = head.findIndex((h) => h.includes('weight')); wUnit = unit(); }
  const ni = head.findIndex((h) => h.includes('note'));
  if (di < 0 || wi < 0) return toast('The file needs a Date column and a Weight column');

  const found = new Map();
  let skipped = 0;
  for (const r of rows.slice(1)) {
    const date = toISODate(r[di]);
    const v = parseNum(r[wi]);
    const kg = round2(wUnit === 'lb' ? v * KG_PER_LB : v);
    if (!date || date > todayISO() || !(kg >= 20 && kg <= 400)) { skipped++; continue; }
    found.set(date, { date, kg, note: ni >= 0 ? (r[ni] || '').trim() : '' });
  }
  if (!found.size) return toast('No weights found in that file');

  const have = new Map(live().map((e) => [e.id, e]));
  const fresh = [], differ = [];
  for (const x of found.values()) {
    const cur = have.get(x.date);
    if (!cur) fresh.push(x);
    else if (Math.abs(cur.kg - x.kg) >= 0.005) differ.push({ ...x, note: x.note || cur.note });
  }
  if (!fresh.length && !differ.length) return toast('Everything in that file is already here');
  let msg = `Import ${plural(fresh.length, 'weight')} (in ${wUnit === 'kg' ? 'kilograms' : 'pounds'})?`;
  if (differ.length) msg += `\n\n${plural(differ.length, 'day')} already ${differ.length === 1 ? 'has' : 'have'} a different weight here and will be replaced.`;
  if (skipped) msg += `\n\n${plural(skipped, 'row')} couldn't be read and will be skipped.`;
  if (!confirm(msg)) return;
  const t = nowISO();
  [...fresh, ...differ].forEach((x) => putEntry(x, t));
  commit();
  toast(`Imported ${plural(fresh.length + differ.length, 'weight')}`);
}

function pickCSV() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.csv,.tsv,.txt,text/csv,text/plain';
  input.onchange = () => input.files[0]?.text().then(importCSV, () => toast('Could not read that file'));
  input.click();
}

function exportCSV() {
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = [['Date', 'Weight (kg)', 'Weight (lb)', 'Note']];
  for (const e of live()) rows.push([e.date, e.kg.toFixed(2), (e.kg / KG_PER_LB).toFixed(1), e.note]);
  const blob = new Blob([rows.map((r) => r.map(cell).join(',')).join('\n')], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `weight-${todayISO()}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

// Erasing while connected marks everything deleted, so the deletion reaches the sheet and other devices.
function eraseEverything() {
  if (!syncCfg.url) {
    state = freshState();
    return;
  }
  const t = nowISO();
  state.entries.forEach((e) => { if (!e.deleted) Object.assign(e, { deleted: true, updatedAt: t }); });
}

function saveSyncForm(form) {
  const url = form.elements.url.value.trim();
  const key = form.elements.key.value.trim();
  if (!/^https?:\/\//.test(url)) return toast('Paste the web app URL from Apps Script');
  if (key.length < 8) return toast('The sync key should be at least 8 characters');
  if (url !== syncCfg.url || key !== syncCfg.key) syncCfg.lastSync = null; // new destination: start over
  Object.assign(syncCfg, { url, key, error: null });
  saveSyncCfg();
  closeSheet();
  syncNow({ manual: true });
}

// ---------- Event wiring ----------
document.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-action]');
  if (!el) return;
  const { action, id } = el.dataset;
  switch (action) {
    case 'menu': openSheet(menuSheet()); break;
    case 'close-sheet': closeSheet(); break;
    case 'new-entry': openSheet(entrySheet(), 'input[name="weight"]'); break;
    case 'open-entry': openSheet(entrySheet(id)); break;
    case 'delete-entry': deleteEntry(id); break;
    case 'step': {
      const form = el.closest('form');
      const input = form.elements.weight;
      const last = ui.entries[ui.entries.length - 1];
      const cur = parseNum(input.value);
      const base = Number.isFinite(cur) ? cur : last ? toUnit(last.kg) : 0;
      input.value = Math.max(0, base + Number(el.dataset.step) * 0.1).toFixed(1);
      break;
    }
    case 'range': setPref('range', el.dataset.range); render(); break;
    case 'goal': openSheet(goalSheet(), 'input[name="goal"]'); break;
    case 'goal-remove': removeGoal(); break;
    case 'pref': openSheet(prefSheet(el.dataset.pref)); break;
    case 'set-pref':
      setPref(el.dataset.pref, el.dataset.value);
      render();
      openSheet(prefSheet(el.dataset.pref));
      break;
    case 'import': closeSheet(); pickCSV(); break;
    case 'export': exportCSV(); closeSheet(); break;
    case 'reset':
      if (confirm(syncCfg.url ? 'Erase all weights here and in your Google Sheet?' : 'Erase all weights on this device?')) {
        eraseEverything(); commit(); closeSheet();
      }
      break;
    case 'sync-settings': openSheet(syncSheet()); break;
    case 'sync-now': closeSheet(); syncNow({ manual: true }); break;
    case 'sync-disconnect':
      if (confirm('Stop syncing this device? Your weights stay here and in the sheet.')) {
        syncCfg = { key: syncCfg.key };
        saveSyncCfg(); closeSheet(); render();
      }
      break;
    case 'copy-key':
      navigator.clipboard?.writeText(el.closest('form').elements.key.value).then(() => toast('Sync key copied'), () => toast('Could not copy. Select the key and copy it.'));
      break;
    case 'toast-action': $('#toast').hidden = true; toast.onAction?.(); break;
  }
});

document.addEventListener('submit', (ev) => {
  ev.preventDefault();
  const form = ev.target;
  ({ entry: saveEntryForm, goal: saveGoalForm, sync: saveSyncForm })[form.dataset.form]?.(form);
});

document.addEventListener('input', (ev) => {
  if (ev.target.name === 'date' && ev.target.form?.dataset.form === 'entry') updateReplaceHint(ev.target.form);
});

document.addEventListener('pointerdown', showChartPoint);
document.addEventListener('pointermove', (ev) => { if (ev.buttons || ev.pointerType !== 'mouse') showChartPoint(ev); });

let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (!document.activeElement?.matches('input')) render(); }, 200);
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
navigator.storage?.persist?.();
window.addEventListener('online', () => scheduleSync(0));
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { render(); scheduleSync(0); }
});

render();
scheduleSync(0);
