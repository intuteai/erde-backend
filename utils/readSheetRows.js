// utils/readSheetRows.js
// Reads the first sheet of an uploaded .xlsx file, or a .csv file, into an array of objects
// keyed by the header row (same shape the old `xlsx` package's sheet_to_json produced).
// Replaces `xlsx`, which no longer publishes security fixes to npm.
const fs = require('fs');
const { readSheet } = require('read-excel-file/node');

const isZip = (buf) => buf.length >= 2 && buf[0] === 0x50 && buf[1] === 0x4b; // "PK": .xlsx is a zip

// Minimal RFC 4180 CSV parser: commas, quoted fields, doubled quotes, CRLF or LF.
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

// CSV cells are text: turn plain decimal numbers and true/false into numbers/booleans.
// Hex CAN IDs such as 0x18FF50E5 stay text.
function csvValue(v) {
  const s = v.trim();
  if (s === '') return null;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  if (/^true$/i.test(s)) return true;
  if (/^false$/i.test(s)) return false;
  return s;
}

function toObjects(matrix) {
  if (!matrix.length) return [];
  const headers = matrix[0].map((h) => (h == null ? '' : String(h).trim()));
  const out = [];
  for (const cells of matrix.slice(1)) {
    const obj = {};
    headers.forEach((h, i) => {
      const v = cells[i];
      if (h && v !== null && v !== undefined && v !== '') obj[h] = v;
    });
    if (Object.keys(obj).length) out.push(obj);
  }
  return out;
}

async function readSheetRows(filePath) {
  const buf = fs.readFileSync(filePath);
  if (isZip(buf)) return toObjects(await readSheet(buf));
  const text = buf.toString('utf8').replace(/^﻿/, '');
  return toObjects(parseCsv(text).map((r) => r.map(csvValue)));
}

module.exports = { readSheetRows };
