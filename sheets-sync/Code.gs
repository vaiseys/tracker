/**
 * Tracker <-> Google Sheets sync.
 *
 * Paste this whole file into Extensions > Apps Script in your Tracker sheet.
 * Then put the sync key from the app on the line below and deploy as a web app
 * (see README.md for the step-by-step).
 */
const SECRET_KEY = 'PASTE-YOUR-SYNC-KEY-HERE';

// Deleted weights stay in the sheet (marked Deleted) for this many days, so every
// device can learn about the deletion. Then they're removed.
const PURGE_AFTER_DAYS = 30;

const KG_PER_LB = 0.45359237;

// Each tab in the sheet. Columns with a `key` are read back; a `view` decides what is written.
// Weights are keyed by date: one weight per day.
const TABLES = [
  {
    sheet: 'Weights', coll: 'entries', idKey: 'date', cols: [
      col('Date', 'date', 'day'),
      col('Weight (kg)', 'kg', 'kg', function (e) { return e.deleted ? '' : e.kg; }),
      col('Weight (lb)', 'lb', 'lb', function (e) { return e.deleted ? '' : e.kg / KG_PER_LB; }),
      col('Note', 'note', 'text'),
      col('Deleted', 'deleted', 'bool'),
      col('Updated', 'updatedAt', 'text'),
    ],
  },
  {
    sheet: 'Settings', coll: 'settings', idKey: 'id', cols: [
      col('Setting', 'id', 'text'),
      col('Value', 'value', 'text'),
      col('Updated', 'updatedAt', 'text'),
    ],
  },
];

const FORMATS = { day: 'yyyy-mm-dd', kg: '0.0#', lb: '0.0', text: '@' };

function col(h, key, type, view) {
  return { h: h, key: key, type: type, view: view };
}

// ---------- Web app entry points ----------

function doGet() {
  return ContentService.createTextOutput('Tracker sync is running. Paste this URL into the app.');
}

function doPost(e) {
  let req;
  try {
    req = JSON.parse(e.postData.contents);
  } catch (err) {
    return reply({ ok: false, error: 'Bad request.' });
  }
  if (SECRET_KEY.indexOf('PASTE-') === 0) {
    return reply({ ok: false, error: 'Set SECRET_KEY at the top of the Apps Script, then deploy a new version.' });
  }
  if (req.key !== SECRET_KEY) return reply({ ok: false, error: 'Wrong sync key.' });

  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const tz = ss.getSpreadsheetTimeZone();
    const now = new Date().toISOString();
    const push = req.push || {};
    const data = {};
    let changed = !ss.getSheetByName('Weights');

    // Merge: for each record, the most recently updated version wins.
    TABLES.forEach(function (spec) {
      const byId = {};
      readTable(ss, spec, tz).forEach(function (r) {
        // A row typed into the sheet by hand has no Updated time: treat it as a new change.
        if (!r.updatedAt) {
          r.updatedAt = now;
          changed = true;
        }
        const cur = byId[r.id];
        if (!cur || String(r.updatedAt) >= String(cur.updatedAt)) byId[r.id] = r;
      });
      (push[spec.coll] || []).forEach(function (r) {
        if (!r || !r.id) return;
        const cur = byId[r.id];
        if (!cur || String(r.updatedAt) > String(cur.updatedAt)) {
          byId[r.id] = r;
          changed = true;
        }
      });
      data[spec.coll] = Object.keys(byId).sort().map(function (id) { return byId[id]; });
    });

    if (purgeOld(data)) changed = true;

    if (changed) {
      TABLES.forEach(function (spec) { writeTable(ss, spec, data[spec.coll]); });
      removeEmptyDefaultSheet(ss);
    }
    return reply({ ok: true, data: data, serverTime: now });
  } finally {
    lock.releaseLock();
  }
}

function reply(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// Drops weights deleted more than PURGE_AFTER_DAYS ago. Returns true if anything was removed.
function purgeOld(data) {
  const cutoff = new Date(Date.now() - PURGE_AFTER_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const before = data.entries.length;
  data.entries = data.entries.filter(function (e) { return !(e.deleted && String(e.updatedAt) < cutoff); });
  return data.entries.length !== before;
}

// ---------- Reading and writing tabs ----------

function readTable(ss, spec, tz) {
  const sh = ss.getSheetByName(spec.sheet);
  if (!sh || sh.getLastRow() < 2) return [];
  const values = sh.getRange(1, 1, sh.getLastRow(), sh.getLastColumn()).getValues();
  const head = values[0].map(function (h) { return String(h).trim(); });
  const cols = spec.cols
    .map(function (c) { return { c: c, i: head.indexOf(c.h) }; })
    .filter(function (x) { return x.i >= 0; });
  const out = [];
  values.slice(1).forEach(function (row) {
    const r = {};
    cols.forEach(function (x) { r[x.c.key] = fromCell(x.c.type, row[x.i], tz); });
    if (spec.coll === 'entries') {
      // Someone may have typed a weight in pounds only.
      if (r.kg == null && r.lb != null) r.kg = Math.round(r.lb * KG_PER_LB * 100) / 100;
      delete r.lb;
      if (!r.date || (r.kg == null && !r.deleted)) return; // not a usable row
      r.note = r.note || '';
      r.deleted = !!r.deleted;
    }
    r.id = r[spec.idKey];
    if (r.id) out.push(r);
  });
  return out;
}

function writeTable(ss, spec, records) {
  const sh = ss.getSheetByName(spec.sheet) || ss.insertSheet(spec.sheet);
  const width = spec.cols.length;
  sh.getRange(1, 1, 1, width).setValues([spec.cols.map(function (c) { return c.h; })]).setFontWeight('bold');
  sh.setFrozenRows(1);
  const last = sh.getLastRow();
  if (last > 1) sh.getRange(2, 1, last - 1, Math.max(width, sh.getLastColumn())).clearContent();
  if (!records.length) return;
  spec.cols.forEach(function (c, i) {
    if (FORMATS[c.type]) sh.getRange(2, i + 1, records.length, 1).setNumberFormat(FORMATS[c.type]);
  });
  const rows = records.map(function (r) {
    return spec.cols.map(function (c) {
      const v = c.view ? c.view(r) : r[c.key];
      return v === '' || v == null ? '' : toCell(c.type, v);
    });
  });
  sh.getRange(2, 1, rows.length, width).setValues(rows);
}

function removeEmptyDefaultSheet(ss) {
  const sh = ss.getSheetByName('Sheet1');
  if (sh && sh.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(sh);
}

// ---------- Cell conversion ----------

function toCell(type, v) {
  switch (type) {
    case 'bool': return !!v;
    case 'kg': return Math.round(Number(v) * 100) / 100;
    case 'lb': return Math.round(Number(v) * 10) / 10;
    case 'day': return String(v); // "2026-12-02"; Sheets turns it into a real date in a date-formatted cell
    default: {
      const s = v == null ? '' : String(v);
      return /^[=+]/.test(s) ? "'" + s : s; // stop text being treated as a formula
    }
  }
}

function fromCell(type, v, tz) {
  switch (type) {
    case 'bool': return v === true || String(v).toUpperCase() === 'TRUE';
    case 'kg':
    case 'lb': {
      if (v === '' || v == null) return null;
      const n = Number(String(v).replace(',', '.').replace(/[^0-9.]/g, ''));
      return isFinite(n) && n > 0 ? n : null;
    }
    case 'day': return toDay(v, tz);
    default:
      return v instanceof Date ? v.toISOString() : String(v == null ? '' : v).trim();
  }
}

// Accepts a date cell, "2026-12-02" or "12/2/2026". Returns "2026-12-02", or '' if it can't tell.
function toDay(v, tz) {
  if (v instanceof Date) return isNaN(v) ? '' : Utilities.formatDate(v, tz, 'yyyy-MM-dd');
  const s = String(v == null ? '' : v).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return m[1] + '-' + pad(m[2]) + '-' + pad(m[3]);
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return m[3] + '-' + pad(m[1]) + '-' + pad(m[2]);
  return '';
}

function pad(n) {
  return ('0' + n).slice(-2);
}
