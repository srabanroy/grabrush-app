// Reads the first sheet of an Excel file (.xlsx) as rows of text. Only cell values are read: formulas, macros, links and
// embedded files inside it are never opened or run.
const { unzipSync } = require('fflate');

// A tiny file can unpack into gigabytes, so the unpacked size is limited before anything is opened.
const MAX_UNPACKED = 20 * 1024 * 1024;
const MAX_COLUMNS = 200;

class SpreadsheetError extends Error {}
const unreadable = () => new SpreadsheetError('We can\'t read this Excel file. Save it again as .xlsx or CSV, and upload that file.');

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'' };
const unescapeXml = text => text.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(amp|lt|gt|quot|apos));/gi, (all, hex, dec, name) => {
  if (name) return ENTITIES[name.toLowerCase()];
  const code = hex ? parseInt(hex, 16) : Number(dec);
  return code <= 0x10ffff ? String.fromCodePoint(code) : '';
});

// Calls `visit` for each tag with its name, attributes and the text after it. Name prefixes such as "x:" are dropped.
function eachTag(xml, visit) {
  const tags = /<(\/?)(?:\w+:)?(\w+)([^<>]*)>([^<]*)/g;
  for (let m = tags.exec(xml); m; m = tags.exec(xml)) visit(m[1] + m[2], m[3], m[4], m[3].endsWith('/'));
}
const attribute = (attributes, name) => {
  const found = new RegExp(`(?:^|\\s)(?:\\w+:)?${name}="([^"]*)"`).exec(attributes);
  return found ? unescapeXml(found[1]) : null;
};

// What a number in a cell stands for, from its display format.
function formatKind(id, custom) {
  if (custom === undefined) return id === 9 || id === 10 ? 'percent' : (id >= 14 && id <= 22) || (id >= 45 && id <= 47) ? 'date' : 'number';
  const pattern = custom.replace(/"[^"]*"|\\.|\[[^\]]*\]/g, '');
  return pattern.includes('%') ? 'percent' : /[ymdhs]/i.test(pattern) && !/general/i.test(pattern) ? 'date' : 'number';
}

// Excel counts days since 1899-12-30, or since 1904 in files from old Macs.
function dateText(serial, from1904) {
  const minutes = Math.round((serial + (from1904 ? 1462 : 0)) * 1440);
  const at = new Date(Date.UTC(1899, 11, 30) + minutes * 60000);
  if (Number.isNaN(at.getTime())) return String(serial);
  const hour = at.getUTCHours();
  const time = `${hour % 12 || 12}:${String(at.getUTCMinutes()).padStart(2, '0')} ${hour >= 12 ? 'PM' : 'AM'}`;
  if (serial < 1) return time;
  const date = `${at.getUTCMonth() + 1}/${at.getUTCDate()}/${at.getUTCFullYear()}`;
  return minutes % 1440 ? `${date} ${time}` : date;
}

function columnIndex(reference) {
  const letters = /^[A-Z]{1,3}/.exec(reference || '');
  return letters ? [...letters[0]].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1 : null;
}

// Rows of cells, each with its line in the sheet. Empty rows are left out.
function readXlsx(bytes) {
  let total = 0; let tooBig = false;
  let files;
  try {
    files = unzipSync(bytes, { filter: file => {
      if (!/^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|styles\.xml|worksheets\/[^/]+\.xml)$/i.test(file.name)) return false;
      total += file.originalSize;
      if (total > MAX_UNPACKED) tooBig = true;
      return !tooBig;
    } });
  } catch { throw unreadable(); }
  if (tooBig) throw new SpreadsheetError('This Excel file holds too much. Keep only the sheet with your products and upload it again.');
  const decoder = new TextDecoder();
  const open = name => { const key = Object.keys(files).find(k => k.toLowerCase() === name.toLowerCase()); return key ? decoder.decode(files[key]) : ''; };

  // The first sheet that isn't hidden.
  let sheet = null; let from1904 = false;
  eachTag(open('xl/workbook.xml'), (tag, attributes) => {
    if (tag === 'workbookPr') from1904 = ['1', 'true'].includes(attribute(attributes, 'date1904'));
    if (tag === 'sheet' && !sheet && !/hidden/i.test(attribute(attributes, 'state') || '')) sheet = /\b\w+:id="([^"]*)"/.exec(attributes)?.[1];
  });
  let target = null;
  eachTag(open('xl/_rels/workbook.xml.rels'), (tag, attributes) => {
    if (tag === 'Relationship' && attribute(attributes, 'Id') === sheet) target = attribute(attributes, 'Target');
  });
  const content = target && open(target.startsWith('/') ? target.slice(1) : `xl/${target}`);
  if (!content) throw unreadable();

  const shared = []; let phonetic = false;
  eachTag(open('xl/sharedStrings.xml'), (tag, attributes, text, closed) => {
    if (tag === 'si') shared.push('');
    else if (tag === 'rPh') phonetic = !closed;
    else if (tag === '/rPh') phonetic = false;
    else if (tag === 't' && !phonetic && shared.length) shared[shared.length - 1] += unescapeXml(text);
  });

  const custom = new Map(); const kinds = []; let inCells = false;
  eachTag(open('xl/styles.xml'), (tag, attributes) => {
    if (tag === 'numFmt') custom.set(Number(attribute(attributes, 'numFmtId')), attribute(attributes, 'formatCode') || '');
    else if (tag === 'cellXfs') inCells = true;
    else if (tag === '/cellXfs') inCells = false;
    else if (tag === 'xf' && inCells) { const id = Number(attribute(attributes, 'numFmtId')); kinds.push(formatKind(id, custom.get(id))); }
  });

  const rows = []; let row = null; let cell = null; let line = 0;
  const value = ({ type, style, raw }) => {
    if (type === 's') return shared[Number(raw)] ?? '';
    if (type === 'b') return raw === '1' ? 'Yes' : 'No';
    if (type === 'e') return '';
    if (type || raw === '' || !Number.isFinite(Number(raw))) return raw;
    const number = Number(raw); const kind = kinds[style];
    if (kind === 'date' && number >= 0) return dateText(number, from1904);
    return kind === 'percent' ? `${Number((number * 100).toPrecision(12))}%` : String(Number(number.toPrecision(15)));
  };
  eachTag(content, (tag, attributes, text, closed) => {
    if (tag === 'row') { line = Number(attribute(attributes, 'r')) || line + 1; row = { line, cells: [] }; }
    else if (tag === '/row') { if (row?.cells.some(c => c && c.trim())) rows.push({ line: row.line, cells: Array.from(row.cells, c => c ?? '') }); row = null; }
    else if (tag === 'c' && row) {
      cell = { at: columnIndex(attribute(attributes, 'r')) ?? row.cells.length, type: attribute(attributes, 't'), style: Number(attribute(attributes, 's') || 0), raw: '' };
      if (cell.type === 'n') cell.type = null;
      if (closed) cell = null;
    } else if (tag === 'v' && cell && !closed) cell.raw = unescapeXml(text);
    else if (tag === 't' && cell && !closed) cell.raw += unescapeXml(text);
    else if (tag === '/c' && cell) { if (row && cell.at < MAX_COLUMNS) row.cells[cell.at] = value(cell); cell = null; }
  });
  return rows;
}

module.exports = { readXlsx, SpreadsheetError };
