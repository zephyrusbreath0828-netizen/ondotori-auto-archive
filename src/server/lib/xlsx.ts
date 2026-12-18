/**
 * v1.4.0: 依存パッケージを追加しない小さな XLSX（OOXML SpreadsheetML）の生成・読取。
 *
 * - 生成: 複数シート（先頭に「解析用」）、ヘッダー行の固定・オートフィルター・列幅・
 *   日付/日時（Excel のシリアル値）・小数桁数ごとの表示形式に対応する。
 * - 数式は使わず、集計は呼び出し側で計算した値を書き込む（Excel Online / 各ビューアで
 *   同じ表示になることを優先する。再計算の環境差で空欄や #NAME? にならない）。
 * - 読取: 保存後の検証（シート名と行数）に使う最小限のリーダー。
 * - zip は自前（deflate は node:zlib）。外部ライブラリは使わない。
 */
import { deflateRawSync, inflateRawSync } from 'node:zlib';

export type XlsxCell =
  | null
  | string
  | number
  | { n: number; dec?: number }
  | { s: string }
  | { d: number }
  | { dt: number }
  | { h: string; alt?: boolean };

export interface XlsxColumn {
  width: number;
  /** 数値セルの小数点以下桁数（0〜4） */
  decimals?: number;
}

export interface XlsxSheet {
  name: string;
  columns: XlsxColumn[];
  rows: XlsxCell[][];
}

const EPOCH_DAYS = 25569; // 1970-01-01 の Excel シリアル値

/** 年月日時分秒（壁時計の値）→ Excel のシリアル値。タイムゾーンは持たない（JST の壁時計をそのまま入れる） */
export function excelSerial(parts: { y: number; m: number; d: number; hh?: number; mm?: number; ss?: number }): number {
  return Date.UTC(parts.y, parts.m - 1, parts.d, parts.hh ?? 0, parts.mm ?? 0, parts.ss ?? 0) / 86400000 + EPOCH_DAYS;
}

/** Excel のシリアル値 → YYYY-MM-DD（壁時計の日付） */
export function serialToIsoDate(serial: number): string {
  return new Date(Math.round((serial - EPOCH_DAYS) * 86400000)).toISOString().slice(0, 10);
}

export function colLetter(index: number): string {
  let n = index + 1;
  let s = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function escText(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtNum(n: number): string {
  if (Number.isInteger(n)) return String(n);
  return String(Number(n.toFixed(10)));
}

/** 小数桁数 → cellXfs のインデックス（6:0桁, 7:1桁, 8:2桁, 9:3桁, 10:4桁） */
function numStyle(dec: number | undefined): number {
  const d = Math.max(0, Math.min(4, Math.round(dec ?? 0)));
  return 6 + d;
}

const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="8"><numFmt numFmtId="164" formatCode="yyyy-mm-dd hh:mm"/><numFmt numFmtId="165" formatCode="yyyy-mm-dd"/><numFmt numFmtId="166" formatCode="0.0"/><numFmt numFmtId="167" formatCode="0.00"/><numFmt numFmtId="168" formatCode="0.000"/><numFmt numFmtId="169" formatCode="0.0000"/><numFmt numFmtId="170" formatCode="0"/><numFmt numFmtId="171" formatCode="yyyy-mm-dd hh:mm:ss"/></numFmts><fonts count="3"><font><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><color rgb="FF1F2937"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF1F3A5F"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFDCE6F1"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE2EFDA"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left style="thin"><color rgb="FFB7C4D4"/></left><right style="thin"><color rgb="FFB7C4D4"/></right><top style="thin"><color rgb="FFB7C4D4"/></top><bottom style="thin"><color rgb="FFB7C4D4"/></bottom><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="11"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="2" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf><xf numFmtId="170" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="167" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="168" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="169" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

function cellXml(ref: string, cell: XlsxCell, colDec: number | undefined): string {
  if (cell === null || cell === undefined || cell === '') return '';
  if (typeof cell === 'string') {
    return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escText(cell)}</t></is></c>`;
  }
  if (typeof cell === 'number') {
    if (!Number.isFinite(cell)) return '';
    return `<c r="${ref}" s="${numStyle(colDec)}"><v>${fmtNum(cell)}</v></c>`;
  }
  if ('h' in cell) {
    const style = cell.alt === undefined ? 1 : cell.alt ? 5 : 4;
    return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${escText(cell.h)}</t></is></c>`;
  }
  if ('n' in cell) {
    if (!Number.isFinite(cell.n)) return '';
    return `<c r="${ref}" s="${numStyle(cell.dec ?? colDec)}"><v>${fmtNum(cell.n)}</v></c>`;
  }
  if ('s' in cell) {
    return cell.s === '' ? '' : `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escText(cell.s)}</t></is></c>`;
  }
  if ('d' in cell) {
    return `<c r="${ref}" s="3"><v>${fmtNum(cell.d)}</v></c>`;
  }
  if ('dt' in cell) {
    return `<c r="${ref}" s="2"><v>${fmtNum(cell.dt)}</v></c>`;
  }
  return '';
}

function sheetXml(sheet: XlsxSheet, first: boolean): string {
  const rows = sheet.rows;
  const cols = sheet.columns.length > 0 ? sheet.columns : [{ width: 14 }];
  let maxCols = cols.length;
  for (const row of rows) if (row.length > maxCols) maxCols = row.length;
  const lastCol = colLetter(Math.max(maxCols, 1) - 1);
  const lastRow = Math.max(rows.length, 1);
  const parts: string[] = [];
  parts.push('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>');
  parts.push('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">');
  parts.push(`<dimension ref="A1:${lastCol}${lastRow}"/>`);
  parts.push(
    `<sheetViews><sheetView workbookViewId="0"${first ? ' tabSelected="1"' : ''}><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews>`,
  );
  parts.push('<sheetFormatPr defaultRowHeight="15"/>');
  parts.push('<cols>');
  for (let i = 0; i < Math.max(cols.length, maxCols); i += 1) {
    const width = cols[i]?.width ?? 13;
    parts.push(`<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1"/>`);
  }
  parts.push('</cols>');
  parts.push('<sheetData>');
  for (let r = 0; r < rows.length; r += 1) {
    const row = rows[r];
    const ref = r + 1;
    let rowXml = '';
    for (let c = 0; c < row.length; c += 1) {
      rowXml += cellXml(`${colLetter(c)}${ref}`, row[c], cols[c]?.decimals);
    }
    parts.push(ref === 1 ? `<row r="${ref}" ht="24" customHeight="1">${rowXml}</row>` : `<row r="${ref}">${rowXml}</row>`);
  }
  parts.push('</sheetData>');
  parts.push(`<autoFilter ref="A1:${lastCol}${lastRow}"/>`);
  parts.push('<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/>');
  parts.push('</worksheet>');
  return parts.join('');
}

function safeSheetName(name: string, index: number): string {
  const cleaned = name.replace(/[\\/?*[\]:]/g, '_').replace(/^'+|'+$/g, '').trim().slice(0, 31);
  return cleaned || `Sheet${index + 1}`;
}

/** 複数シートから 1 つの XLSX（zip）を作る。sheets[0] が先頭シートになる */
export function buildXlsx(sheets: XlsxSheet[]): Buffer {
  if (sheets.length === 0) throw new Error('xlsx: シートがありません。');
  const names: string[] = [];
  for (let i = 0; i < sheets.length; i += 1) {
    let name = safeSheetName(sheets[i].name, i);
    let suffix = 2;
    const base = name;
    while (names.includes(name)) {
      name = `${base.slice(0, 28)}_${suffix}`;
      suffix += 1;
    }
    names.push(name);
  }
  const n = sheets.length;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets
    .map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
    .join('')}</Types>`;
  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><workbookPr date1904="0"/><bookViews><workbookView xWindow="0" yWindow="0" windowWidth="24000" windowHeight="12000"/></bookViews><sheets>${sheets
    .map((_, i) => `<sheet name="${escText(names[i])}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
    .join('')}</sheets><calcPr calcId="191029"/></workbook>`;
  const wbRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
    .map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
    .join('')}<Relationship Id="rId${n + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;

  const entries: Array<{ name: string; data: Buffer }> = [
    { name: '[Content_Types].xml', data: Buffer.from(contentTypes, 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(rootRels, 'utf8') },
    { name: 'xl/workbook.xml', data: Buffer.from(workbook, 'utf8') },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(wbRels, 'utf8') },
    { name: 'xl/styles.xml', data: Buffer.from(STYLES_XML, 'utf8') },
  ];
  for (let i = 0; i < n; i += 1) {
    entries.push({ name: `xl/worksheets/sheet${i + 1}.xml`, data: Buffer.from(sheetXml(sheets[i], i === 0), 'utf8') });
  }
  return zipEntries(entries);
}

/* ================================ zip ================================ */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function zipEntries(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const DOS_TIME = 0;
  const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1; // 2026-01-01（固定）
  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = entry.data;
    const crc = crc32(data);
    let method = 0;
    let payload = data;
    if (data.length > 64) {
      const deflated = deflateRawSync(data, { level: 9 });
      if (deflated.length < data.length) {
        method = 8;
        payload = deflated;
      }
    }
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, name, payload);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(DOS_TIME, 12);
    cd.writeUInt16LE(DOS_DATE, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(payload.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, name);

    offset += local.length + name.length + payload.length;
  }
  const cdBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...chunks, cdBuf, eocd]);
}

function unzipMap(bytes: Buffer): Map<string, Buffer> {
  let eocd = -1;
  const stop = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= stop; i -= 1) {
    if (bytes.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('xlsx として読み取れません（zip の終端が見つかりません）。');
  const count = bytes.readUInt16LE(eocd + 10);
  let p = bytes.readUInt32LE(eocd + 16);
  const map = new Map<string, Buffer>();
  for (let i = 0; i < count; i += 1) {
    if (bytes.readUInt32LE(p) !== 0x02014b50) throw new Error('xlsx として読み取れません（中央ディレクトリが壊れています）。');
    const method = bytes.readUInt16LE(p + 10);
    const compSize = bytes.readUInt32LE(p + 20);
    const nameLen = bytes.readUInt16LE(p + 28);
    const extraLen = bytes.readUInt16LE(p + 30);
    const commentLen = bytes.readUInt16LE(p + 32);
    const localOff = bytes.readUInt32LE(p + 42);
    const name = bytes.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    const lNameLen = bytes.readUInt16LE(localOff + 26);
    const lExtraLen = bytes.readUInt16LE(localOff + 28);
    const start = localOff + 30 + lNameLen + lExtraLen;
    const raw = bytes.subarray(start, start + compSize);
    map.set(name, method === 8 ? inflateRawSync(raw) : Buffer.from(raw));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return map;
}

function xmlUnescape(value: string): string {
  return value.replace(/&quot;/g, '"').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&');
}

/** 保存後の検証用: シート名（順序どおり）と行数（ヘッダー行を含む）を返す */
export function readXlsxSummary(bytes: Buffer): { sheets: Array<{ name: string; rowCount: number }> } {
  const map = unzipMap(bytes);
  const workbook = map.get('xl/workbook.xml')?.toString('utf8') ?? '';
  const rels = map.get('xl/_rels/workbook.xml.rels')?.toString('utf8') ?? '';
  const relMap = new Map<string, string>();
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const tag = m[0];
    const id = /Id="([^"]*)"/.exec(tag)?.[1];
    const target = /Target="([^"]*)"/.exec(tag)?.[1];
    if (id && target) relMap.set(id, target);
  }
  const sheets: Array<{ name: string; rowCount: number }> = [];
  for (const m of workbook.matchAll(/<sheet\b[^>]*>/g)) {
    const tag = m[0];
    const name = /name="([^"]*)"/.exec(tag)?.[1] ?? '';
    const rid = /r:id="([^"]*)"/.exec(tag)?.[1] ?? '';
    const target = relMap.get(rid) ?? '';
    const path = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
    const xml = map.get(path)?.toString('utf8') ?? '';
    const rowCount = (xml.match(/<row\b/g) ?? []).length;
    sheets.push({ name: xmlUnescape(name), rowCount });
  }
  return { sheets };
}

/** シート XML を取り出す（テスト・検証でセルの中身を確認する用途） */
export function readXlsxSheetXml(bytes: Buffer, sheetName: string): string | null {
  const map = unzipMap(bytes);
  const workbook = map.get('xl/workbook.xml')?.toString('utf8') ?? '';
  const rels = map.get('xl/_rels/workbook.xml.rels')?.toString('utf8') ?? '';
  const relMap = new Map<string, string>();
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const tag = m[0];
    const id = /Id="([^"]*)"/.exec(tag)?.[1];
    const target = /Target="([^"]*)"/.exec(tag)?.[1];
    if (id && target) relMap.set(id, target);
  }
  for (const m of workbook.matchAll(/<sheet\b[^>]*>/g)) {
    const tag = m[0];
    const name = xmlUnescape(/name="([^"]*)"/.exec(tag)?.[1] ?? '');
    if (name !== sheetName) continue;
    const rid = /r:id="([^"]*)"/.exec(tag)?.[1] ?? '';
    const target = relMap.get(rid) ?? '';
    const path = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
    return map.get(path)?.toString('utf8') ?? null;
  }
  return null;
}
