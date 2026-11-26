/* =====================================================================
   Универсальный импорт расписания из любых файлов.
   Любой файл -> «документ» {tables: [{name, rows}], lines: [строки]}
   -> парсеры (таблица со столбцами / сетка групп / свободный текст) -> занятия.
   ===================================================================== */
const LIBS = {
  XLSX: 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js',
  pdfjsLib: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js',
  mammoth: 'https://cdn.jsdelivr.net/npm/mammoth@1.8.0/mammoth.browser.min.js',
  JSZip: 'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js',
  Tesseract: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js',
  heic2any: 'https://cdn.jsdelivr.net/npm/heic2any@0.0.4/dist/heic2any.min.js',
  pako: 'https://cdn.jsdelivr.net/npm/pako@2.1.0/dist/pako.min.js',
  UTIF: 'https://cdn.jsdelivr.net/npm/utif@3.1.0/UTIF.js'
};
const PDF_WORKER = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js';
const _libLoading = {};
function needLib(name) {
  if (window[name]) return Promise.resolve();
  return _libLoading[name] ||= new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = LIBS[name];
    s.onload = res;
    s.onerror = () => { delete _libLoading[name]; rej(new Error('не загрузился модуль ' + name + ' — при первом использовании нужен интернет')); };
    document.head.appendChild(s);
  });
}

let _progress = () => {};
const norm = s => String(s ?? '').replace(/[   ]/g, ' ').replace(/\s+/g, ' ').trim();
const extOf = name => ((String(name).match(/\.([a-z0-9]+)$/i) || [])[1] || '').toLowerCase();

/* ---------------- Определение формата ---------------- */
async function sniff(file) {
  const head = new Uint8Array(await file.slice(0, 32).arrayBuffer());
  const hex = [...head].map(b => b.toString(16).padStart(2, '0')).join('');
  const ascii = String.fromCharCode(...head);
  const ext = extOf(file.name); const type = file.type || '';
  if (hex.startsWith('25504446')) return 'pdf';
  if (hex.startsWith('504b0304') || hex.startsWith('504b0506')) return 'zip';
  if (hex.startsWith('d0cf11e0')) return ['doc', 'dot', 'wps'].includes(ext) ? 'doc' : ['ppt', 'pps', 'pot'].includes(ext) ? 'ppt' : 'sheet';
  if (hex.startsWith('49492a00') || hex.startsWith('4d4d002a')) return 'tiff';
  if (/ftyp(heic|heix|hevc|heim|heis|mif1|msf1)/.test(ascii) || ['heic', 'heif'].includes(ext)) return 'heic';
  if (hex.startsWith('89504e47') || hex.startsWith('ffd8ff') || hex.startsWith('47494638') || hex.startsWith('424d') ||
      (ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP') || /ftyp(avif|avis)/.test(ascii) ||
      hex.startsWith('00000100') || hex.startsWith('ff0a') || hex.startsWith('0000000c6a502020')) return 'image';
  if (ascii.startsWith('{\\rtf')) return 'rtf';
  if (type.startsWith('video/') || type.startsWith('audio/') || ['mp4', 'mov', 'avi', 'mkv', 'mp3', 'wav', 'ogg', 'm4a', 'webm', 'flac'].includes(ext)) return 'media';
  if (['xls', 'xlsx', 'xlsm', 'xlsb', 'ods', 'fods', 'numbers', 'dbf', 'sylk', 'slk', 'dif', 'prn', 'wk1', 'wks', 'qpw', 'et'].includes(ext)) return 'sheet';
  if (type.startsWith('image/') && type !== 'image/svg+xml') return 'image';
  return 'text';
}

/* ---------------- Чтение текста с угадыванием кодировки ---------------- */
async function readText(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf.subarray(2));
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf.subarray(2));
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^﻿/, ''); }
  catch { return new TextDecoder('windows-1251').decode(buf); }   // старые русские файлы
}
function isMostlyText(s) {
  if (!s) return false;
  const sample = s.slice(0, 4000); let bad = 0;
  for (const ch of sample) { const c = ch.charCodeAt(0); if ((c < 32 && c !== 9 && c !== 10 && c !== 13) || c === 0xfffd) bad++; }
  return bad / sample.length < 0.05;
}

/* ---------------- Главная функция ---------------- */
async function extractFile(file, depth = 0) {
  const kind = await sniff(file);
  const name = file.name || 'файл';
  _progress(`Читаю «${name}»…`);
  switch (kind) {
    case 'pdf': return await fromPDF(file);
    case 'zip': return await fromZip(file, depth);
    case 'sheet': try { return await fromSheet(file); } catch (e) { const d = await fromDocBinary(file); if (d.lines.length) return d; throw e; }
    case 'doc': return await fromDocBinary(file);
    case 'ppt': return await fromDocBinary(file);
    case 'tiff': return await fromTiff(file);
    case 'heic': return await fromHeic(file);
    case 'image': return await fromImage(file);
    case 'rtf': return fromRTF(await readText(file));
    case 'media': throw new Error('это видео или аудио — в нём нет таблицы. Сделайте скриншот расписания и загрузите картинку');
    default: {
      const text = await readText(file);
      if (!isMostlyText(text)) {
        // неизвестный двоичный формат: пробуем как таблицу, потом как картинку
        try { const d = await fromSheet(file); if (d.tables.some(t => t.rows.length > 1)) return d; } catch {}
        try { return await fromImage(file); } catch {}
        throw new Error('неизвестный формат файла');
      }
      return fromText(text, name);
    }
  }
}

/* ---------------- Excel / ODS / CSV / любые таблицы (SheetJS) ---------------- */
async function fromSheet(file) {
  await needLib('XLSX');
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: false });
  const tables = wb.SheetNames.map(n => {
    const ws = wb.Sheets[n];
    // разворачиваем объединённые ячейки: значение копируется во все ячейки области
    for (const m of ws['!merges'] || []) {
      const src = ws[XLSX.utils.encode_cell(m.s)]; if (!src) continue;
      for (let r = m.s.r; r <= m.e.r; r++) for (let c = m.s.c; c <= m.e.c; c++) {
        if (r === m.s.r && c === m.s.c) continue;
        ws[XLSX.utils.encode_cell({ r, c })] = { t: src.t, v: src.v, w: src.w };
      }
    }
    if (ws['!merges']?.length && ws['!ref']) {
      const rg = XLSX.utils.decode_range(ws['!ref']);
      for (const m of ws['!merges']) { rg.e.r = Math.max(rg.e.r, m.e.r); rg.e.c = Math.max(rg.e.c, m.e.c); }
      ws['!ref'] = XLSX.utils.encode_range(rg);
    }
    return { name: n, rows: XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '' }).map(r => r.map(c => String(c ?? ''))) };
  });
  return { tables, lines: [] };
}

/* ---------------- HTML (и Word через mammoth, и веб-страницы, и EPUB) ---------------- */
function tableToGrid(tbl) {
  const grid = []; const rows = [...tbl.rows];
  rows.forEach((tr, ri) => {
    grid[ri] ||= []; let ci = 0;
    for (const td of tr.cells) {
      while (grid[ri][ci] !== undefined) ci++;
      const text = norm(td.textContent);
      const cs = Math.min(+td.colSpan || 1, 50), rs = Math.min(+td.rowSpan || 1, 100);
      for (let r = 0; r < rs; r++) for (let c = 0; c < cs; c++) { (grid[ri + r] ||= [])[ci + c] = text; }
      ci += cs;
    }
  });
  return grid.map(r => Array.from(r, c => c ?? ''));
}
function fromHTML(html, name) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script,style,noscript').forEach(e => e.remove());
  // только «самые внутренние» таблицы, чтобы не дублировать вложенные
  const tables = [...doc.querySelectorAll('table')].filter(t => !t.querySelector('table'))
    .map((t, i) => ({ name: name + (i ? ' #' + (i + 1) : ''), rows: tableToGrid(t) }));
  const lines = [];
  doc.querySelectorAll('br').forEach(b => b.replaceWith('\n'));
  doc.querySelectorAll('p,li,h1,h2,h3,h4,h5,h6,div,tr,dt,dd').forEach(el => {
    if (el.querySelector('p,li,div,tr,table')) return;
    const t = el.tagName === 'TR' ? [...el.cells].map(c => norm(c.textContent)).filter(Boolean).join(' | ') : el.textContent;
    String(t).split('\n').map(norm).filter(Boolean).forEach(l => lines.push(l));
  });
  if (!lines.length) String(doc.body?.textContent || '').split('\n').map(norm).filter(Boolean).forEach(l => lines.push(l));
  return { tables, lines };
}

/* ---------------- ZIP-контейнеры: docx, pptx, odt, xlsx, epub, обычные архивы ---------------- */
async function fromZip(file, depth) {
  await needLib('JSZip');
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const has = p => !!zip.file(p);
  const ext = extOf(file.name);
  if (has('xl/workbook.xml') || has('xl/workbook.bin') || ['xlsx', 'xlsm', 'xlsb', 'ods', 'numbers'].includes(ext) ||
      (has('mimetype') && /spreadsheet/.test(await zip.file('mimetype').async('string')))) return fromSheet(file);
  if (has('word/document.xml')) {
    await needLib('mammoth');
    const { value } = await mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() });
    return fromHTML(value, file.name);
  }
  if (has('ppt/presentation.xml')) return fromPPTX(zip, file.name);
  if (has('content.xml')) return fromODF(await zip.file('content.xml').async('string'), file.name);
  // EPUB / архив: разбираем каждый файл внутри
  if (depth > 2) return { tables: [], lines: [] };
  const out = { tables: [], lines: [] }; let n = 0;
  for (const entry of Object.values(zip.files)) {
    if (entry.dir || /(^|\/)(__MACOSX|\.)/.test(entry.name) || ++n > 60) continue;
    const blob = await entry.async('blob');
    const inner = new File([blob], entry.name.split('/').pop());
    try {
      const d = /\.(x?html?)$/i.test(entry.name) ? fromHTML(await readText(inner), entry.name) : await extractFile(inner, depth + 1);
      out.tables.push(...d.tables); out.lines.push(...d.lines);
    } catch { /* пропускаем непонятные файлы в архиве */ }
  }
  return out;
}
function xmlTags(root, tag) { return [...root.getElementsByTagName(tag)]; }
async function fromPPTX(zip, name) {
  const slides = Object.keys(zip.files).filter(p => /^ppt\/slides\/slide\d+\.xml$/.test(p))
    .sort((a, b) => +a.match(/\d+/)[0] - +b.match(/\d+/)[0]);
  const out = { tables: [], lines: [] };
  for (const p of slides) {
    const xml = new DOMParser().parseFromString(await zip.file(p).async('string'), 'application/xml');
    xmlTags(xml, 'a:tbl').forEach((tbl, i) => out.tables.push({
      name: name + ' / слайд ' + p.match(/\d+/)[0] + (i ? ' #' + (i + 1) : ''),
      rows: xmlTags(tbl, 'a:tr').map(tr => xmlTags(tr, 'a:tc').map(tc => norm(xmlTags(tc, 'a:t').map(t => t.textContent).join(' '))))
    }));
    xmlTags(xml, 'a:p').forEach(pp => { const t = norm(xmlTags(pp, 'a:t').map(t => t.textContent).join('')); if (t) out.lines.push(t); });
  }
  return out;
}
function fromODF(xmlText, name) {
  const xml = new DOMParser().parseFromString(xmlText, 'application/xml');
  const tables = xmlTags(xml, 'table:table').map((tbl, i) => ({
    name: name + (i ? ' #' + (i + 1) : ''),
    rows: xmlTags(tbl, 'table:table-row').map(tr => {
      const row = [];
      for (const c of tr.children) {
        if (!/table-cell$/.test(c.tagName)) continue;
        const rep = Math.min(+(c.getAttribute('table:number-columns-repeated') || 1), 30);
        const t = norm(xmlTags(c, 'text:p').map(p => p.textContent).join(' '));
        for (let k = 0; k < rep; k++) row.push(t);
      }
      return row;
    })
  }));
  const lines = xmlTags(xml, 'text:p').map(p => norm(p.textContent)).filter(Boolean);
  return { tables, lines };
}

/* ---------------- RTF ---------------- */
function fromRTF(rtf) {
  const dec1251 = new TextDecoder('windows-1251');
  let s = rtf
    .replace(/\{\\\*[^{}]*(\{[^{}]*\}[^{}]*)*\}/g, '')            // служебные группы
    .replace(/\{\\(fonttbl|colortbl|stylesheet|info|pict)[\s\S]*?\}\s*(?=[\\{]|$)/g, '')
    .replace(/\\'([0-9a-f]{2})/gi, (_, h) => dec1251.decode(new Uint8Array([parseInt(h, 16)])))
    .replace(/\\u(-?\d+)\??/g, (_, n) => String.fromCharCode((+n + 65536) % 65536))
    .replace(/\\cell\b ?/g, '\t').replace(/\\row\b ?/g, '\n').replace(/\\(par|line)\b ?/g, '\n').replace(/\\tab\b ?/g, ' ')
    .replace(/\\[a-z]+-?\d* ?/gi, '').replace(/\\([{}\\])/g, '$1').replace(/[{}]/g, '');
  return fromText(s, 'rtf');
}

/* ---------------- Старые .doc/.ppt (двоичные) — извлекаем текст ---------------- */
async function fromDocBinary(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  const u16 = new TextDecoder('utf-16le').decode(buf);
  const cyr = s => (s.match(/[А-Яа-яЁё]/g) || []).length;
  let text = u16.replace(/[^ -ӿ‐-№\t\r\n\u0007]/g, '\n');
  const alt = new TextDecoder('windows-1251').decode(buf).replace(/[^ -ӿ\t\r\n\u0007]/g, '\n');
  if (cyr(alt) > cyr(text) * 1.5) text = alt;
  // в Word: \u0007 — конец ячейки, \r — конец абзаца/строки таблицы
  const rows = text.split(/\r|\n/).map(l => l.split('\u0007').map(norm))
    .filter(r => { const j = r.join(''); return j.length > 1 && (j.match(/[А-Яа-яЁёA-Za-z0-9]/g) || []).length / j.length > 0.6; });
  return { tables: [{ name: file.name, rows }], lines: rows.map(r => r.filter(Boolean).join(' ')) };
}

/* ---------------- Текст: CSV/TSV/Markdown/JSON/XML/SVG/HTML/простой текст ---------------- */
function fromText(text, name) {
  const t = text.trim();
  if (/^<svg[\s>]|<svg[\s>][\s\S]*<\/svg>/i.test(t.slice(0, 5000)) && !/<html/i.test(t.slice(0, 500))) return fromSVG(t, name);
  if (/<(html|table|body|tr)[\s>]/i.test(t.slice(0, 20000))) return fromHTML(t, name);
  if (/^[\[{]/.test(t)) { try { return fromJSON(JSON.parse(t), name); } catch {} }
  if (/^<\?xml|^<[a-z]/i.test(t)) { try { return fromXML(t, name); } catch {} }
  const lines = t.split(/\r?\n/);
  // Markdown-таблица
  const md = lines.filter(l => /^\s*\|.*\|\s*$/.test(l) && !/^\s*\|[\s:|-]+\|\s*$/.test(l));
  if (md.length >= 2) return { tables: [{ name, rows: md.map(l => l.trim().slice(1, -1).split('|').map(norm)) }], lines: lines.map(norm).filter(Boolean) };
  // CSV/TSV: выбираем разделитель, который даёт одинаковое число столбцов
  const sample = lines.filter(l => l.trim()).slice(0, 30);
  let best = null;
  for (const d of [';', '\t', ',', '|']) {
    const counts = sample.map(l => l.split(d).length - 1);
    const good = counts.filter(c => c > 0 && c === counts[0]).length;
    if (counts[0] > 0 && good >= sample.length * 0.6 && (!best || good > best.good)) best = { d, good };
  }
  if (best) return { tables: [{ name, rows: parseDelimited(t, best.d) }], lines: lines.map(norm).filter(Boolean) };
  // текст «столбиками» через 2+ пробела или табы
  const spaced = lines.map(l => l.split(/\t| {2,}/).map(norm));
  return { tables: [{ name, rows: spaced }], lines: lines.map(norm).filter(Boolean) };
}
function parseDelimited(text, delim) {
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"' && cur === '') q = true;
    else if (c === delim) { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows.map(r => r.map(norm));
}
function fromJSON(data, name) {
  const findArr = v => Array.isArray(v) ? v : (v && typeof v === 'object') ? Object.values(v).map(findArr).find(Boolean) : null;
  const arr = findArr(data) || [];
  if (arr.length && Array.isArray(arr[0])) return { tables: [{ name, rows: arr.map(r => r.map(c => norm(typeof c === 'object' ? JSON.stringify(c) : c))) }], lines: [] };
  if (arr.length && typeof arr[0] === 'object') {
    const flat = o => Object.fromEntries(Object.entries(o).flatMap(([k, v]) => v && typeof v === 'object' && !Array.isArray(v) ? Object.entries(flat(v)).map(([k2, v2]) => [k + ' ' + k2, v2]) : [[k, v]]));
    const objs = arr.map(flat); const keys = [...new Set(objs.flatMap(Object.keys))];
    return { tables: [{ name, rows: [keys, ...objs.map(o => keys.map(k => norm(Array.isArray(o[k]) ? o[k].join(', ') : o[k])))] }], lines: [] };
  }
  return { tables: [], lines: JSON.stringify(data, null, 1).split('\n').map(norm).filter(Boolean) };
}
function fromXML(text, name) {
  const xml = new DOMParser().parseFromString(text, 'application/xml');
  if (xml.querySelector('parsererror')) throw new Error('xml');
  // «запись» = элемент, все дети которого — простые поля
  const recs = [...xml.getElementsByTagName('*')].filter(e => e.children.length >= 2 && [...e.children].every(c => !c.children.length));
  if (recs.length >= 2) {
    const keys = [...new Set(recs.flatMap(r => [...r.children].map(c => c.localName)))];
    return { tables: [{ name, rows: [keys, ...recs.map(r => keys.map(k => norm([...r.children].find(c => c.localName === k)?.textContent)))] }], lines: [] };
  }
  return { tables: [], lines: String(xml.documentElement.textContent).split('\n').map(norm).filter(Boolean) };
}

/* ---------------- Текст с координатами -> таблица (PDF, SVG, распознанные картинки) ---------------- */
function itemsToTable(items, name) {
  items = items.filter(i => norm(i.s));
  if (!items.length) return { tables: [], lines: [] };
  const hs = items.map(i => i.h).filter(h => h > 0).sort((a, b) => a - b);
  const mh = hs[hs.length >> 1] || 10;
  // 1) строки — по вертикали
  items.sort((a, b) => (a.y + a.h / 2) - (b.y + b.h / 2));
  const lines = [];
  for (const it of items) {
    const cy = it.y + it.h / 2;
    let L = null;
    for (let k = lines.length - 1; k >= Math.max(0, lines.length - 3); k--) if (Math.abs(lines[k].cy - cy) < mh * 0.55) { L = lines[k]; break; }
    if (!L) { L = { cy, items: [] }; lines.push(L); }
    L.items.push(it); L.cy = (L.cy * (L.items.length - 1) + cy) / L.items.length;
  }
  // 2) ячейки — слова, стоящие рядом
  const rowsCells = lines.map(L => {
    L.items.sort((a, b) => a.x - b.x);
    const cells = [];
    for (const it of L.items) {
      const last = cells[cells.length - 1];
      if (last && it.x - last.x1 < mh * 1.1) { last.s += (it.x - last.x1 > mh * 0.12 && !/\s$/.test(last.s) ? ' ' : '') + it.s; last.x1 = Math.max(last.x1, it.x + it.w); }
      else cells.push({ s: it.s, x0: it.x, x1: it.x + it.w });
    }
    cells.forEach(c => c.s = norm(c.s));
    return cells.filter(c => c.s);
  });
  // 3) столбцы — ищем вертикальные «просветы», где почти нет текста
  const all = rowsCells.flat();
  let minX = Infinity, maxX = -Infinity; for (const c of all) { minX = Math.min(minX, c.x0); maxX = Math.max(maxX, c.x1); }
  const step = Math.max(1, mh / 4), nb = Math.ceil((maxX - minX) / step) + 2;
  const cov = new Uint16Array(nb);
  for (const c of all) for (let b = Math.floor((c.x0 - minX) / step); b <= Math.floor((c.x1 - minX) / step); b++) cov[b]++;
  const thr = Math.floor(rowsCells.length * 0.06);
  let segs = [], st = -1;
  for (let b = 0; b < nb; b++) { if (cov[b] > thr) { if (st < 0) st = b; } else if (st >= 0) { segs.push([st, b - 1]); st = -1; } }
  if (st >= 0) segs.push([st, nb - 1]);
  segs = segs.reduce((acc, sg) => { const l = acc[acc.length - 1]; if (l && (sg[0] - l[1]) * step < mh * 0.6) l[1] = sg[1]; else acc.push(sg.slice()); return acc; }, []);
  if (!segs.length) segs = [[0, nb - 1]];
  const colOf = (x0, x1) => {
    const a = (x0 - minX) / step, b = (x1 - minX) / step; let bi = 0, bo = -Infinity;
    segs.forEach((sg, i) => { const o = Math.min(b, sg[1]) - Math.max(a, sg[0]); if (o > bo) { bo = o; bi = i; } });
    return bi;
  };
  const rows = rowsCells.map(cells => {
    const r = Array(segs.length).fill('');
    for (const c of cells) { const i = colOf(c.x0, c.x1); r[i] = r[i] ? r[i] + ' ' + c.s : c.s; }
    return r;
  });
  return { tables: [{ name, rows, ys: lines.map(L => L.cy) }], lines: rowsCells.map(cells => cells.map(c => c.s).join(' | ')) };
}
function mergeDocs(list) { return { tables: list.flatMap(d => d.tables), lines: list.flatMap(d => d.lines) }; }

/* ---------------- PDF (текстовый и сканированный) ---------------- */
async function fromPDF(file) {
  await needLib('pdfjsLib');
  pdfjsLib.GlobalWorkerOptions.workerSrc = PDF_WORKER;
  const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const docs = [];
  for (let p = 1; p <= Math.min(pdf.numPages, 60); p++) {
    _progress(`PDF: страница ${p} из ${pdf.numPages}…`);
    const page = await pdf.getPage(p);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const txt = tc.items.map(i => i.str || '').join('');
    // рендерим страницу: по картинке находим линии таблицы (и распознаём, если это скан)
    const scale = Math.min(3, 4000 / Math.max(vp.width, vp.height));
    const vp2 = page.getViewport({ scale });
    const cv = document.createElement('canvas'); cv.width = vp2.width; cv.height = vp2.height;
    const ctx = cv.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
    await page.render({ canvasContext: ctx, viewport: vp2 }).promise;
    const pname = `${file.name} / стр. ${p}`;
    if (txt.replace(/\s/g, '').length < 15) { docs.push(await ocrToDoc(cv, `PDF-скан, стр. ${p}`, pname)); continue; }
    const items = tc.items.filter(i => i.str && i.str.trim()).map(i => {
      const tx = pdfjsLib.Util.transform(vp2.transform, i.transform);
      const h = Math.hypot(tx[2], tx[3]) || 10;
      const w = i.width * scale || i.str.length * h * 0.5;
      return { s: i.str, x: tx[4], y: tx[5] - h, w, h };
    });
    const rules = detectRules(cv);
    const ruled = rules && wordsToRuledTable(items, rules, pname);
    docs.push(ruled && ruled.tables[0].rows.length >= 2 ? ruled : itemsToTable(items, pname));
  }
  return mergeDocs(docs);
}

/* ---------------- Картинки + распознавание текста (OCR) ---------------- */
let _ocrWorker = null;
async function getOcr() {
  await needLib('Tesseract');
  if (!_ocrWorker) {
    _progress('Загружаю распознавание текста (только в первый раз, ~20 МБ)…');
    _ocrWorker = await Tesseract.createWorker('rus+eng', 1, {
      logger: m => {
        if (m.status === 'recognizing text') _progress(`${_ocrLabel}: распознаю текст… ${Math.round(m.progress * 100)}%`);
        else if (/load/.test(m.status)) _progress(`Загружаю словари для распознавания… ${Math.round((m.progress || 0) * 100)}%`);
      }
    });
    // режим 3 — автоматическая разметка страницы: лучше всего находит ячейки таблиц
    await _ocrWorker.setParameters({ tessedit_pageseg_mode: '3', preserve_interword_spaces: '1' });
  }
  return _ocrWorker;
}
let _ocrLabel = 'Картинка';
async function ocrCanvas(canvas, label) {
  _ocrLabel = label || 'Картинка';
  const w = await getOcr();
  const { data } = await w.recognize(canvas);
  return (data.words || []).filter(x => x.confidence > 30 && norm(x.text))
    .map(x => ({ s: x.text, x: x.bbox.x0, y: x.bbox.y0, w: x.bbox.x1 - x.bbox.x0, h: x.bbox.y1 - x.bbox.y0 }));
}
/* Линии таблицы на картинке: ищем длинные тёмные вертикали и горизонтали */
function detectRules(cv) {
  const W = cv.width, H = cv.height;
  const d = cv.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, W, H).data;
  const colDark = new Uint32Array(W), rowDark = new Uint32Array(H);
  for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i += 4) {
    if (d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11 < 115) { colDark[x]++; rowDark[y]++; }
  }
  const group = (arr, len, frac) => {
    const res = []; let st = -1;
    for (let k = 0; k <= arr.length; k++) {
      const on = k < arr.length && arr[k] > len * frac;
      if (on && st < 0) st = k; else if (!on && st >= 0) { res.push({ a: st, b: k - 1 }); st = -1; }
    }
    return res.filter(l => l.b - l.a < 25);   // толстые «полосы» — это не линии
  };
  const vx = group(colDark, H, 0.33), hy = group(rowDark, W, 0.45);
  if (vx.length < 3 || hy.length < 3) return null;
  // есть ли вертикальная линия внутри каждой строки таблицы (если нет — ячейки объединены)
  const dark = (x, y) => { const i = (y * W + x) * 4; return d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11 < 115; };
  const vPresent = [];
  for (let r = 0; r < hy.length - 1; r++) {
    const y0 = hy[r].b + 1, y1 = hy[r + 1].a - 1; const row = [];
    for (const l of vx) {
      let cnt = 0, tot = 0;
      for (let y = y0; y <= y1; y++) { tot++; for (let x = Math.max(0, l.a - 1); x <= Math.min(W - 1, l.b + 1); x++) if (dark(x, y)) { cnt++; break; } }
      row.push(tot === 0 || cnt > tot * 0.7);
    }
    vPresent.push(row);
  }
  return { vx, hy, vPresent };
}
// стираем линии, чтобы они не мешали распознаванию букв
function eraseRules(cv, rules) {
  const ctx = cv.getContext('2d'); ctx.fillStyle = '#fff';
  for (const l of rules.vx) ctx.fillRect(l.a - 1, 0, l.b - l.a + 3, cv.height);
  for (const l of rules.hy) ctx.fillRect(0, l.a - 1, cv.width, l.b - l.a + 3);
}
// слова раскладываем по ячейкам, образованным линиями
function wordsToRuledTable(words, rules, name) {
  const xs = rules.vx.map(l => (l.a + l.b) / 2), ys = rules.hy.map(l => (l.a + l.b) / 2);
  const band = (arr, v) => { for (let k = 0; k < arr.length - 1; k++) if (v >= arr[k] && v < arr[k + 1]) return k; return -1; };
  const cells = ys.slice(0, -1).map(() => xs.slice(0, -1).map(() => []));
  for (const w of words) {
    const r = band(ys, w.y + w.h / 2); let c = band(xs, w.x + w.w / 2);
    if (r < 0 || c < 0) continue;
    while (c > 0 && rules.vPresent && !rules.vPresent[r][c]) c--;   // объединённая ячейка — к её левому краю
    cells[r][c].push(w);
  }
  const join = ws => {
    if (!ws.length) return '';
    const mh = ws.reduce((s, w) => s + w.h, 0) / ws.length;
    ws.sort((a, b) => Math.round((a.y + a.h / 2) / (mh * 0.8)) - Math.round((b.y + b.h / 2) / (mh * 0.8)) || a.x - b.x);
    return norm(ws.map(w => w.s).join(' '));
  };
  const rows = cells.map(r => r.map(join));
  return finishRuled(rows, rules, name);
}
function finishRuled(rows, rules, name) {
  const ys = rules.hy.map(l => (l.a + l.b) / 2);
  rows = rows.map(r => r.slice());
  // текст объединённой ячейки копируем во все её столбцы (лекция сразу для нескольких групп)
  if (rules.vPresent) rows.forEach((r, ri) => { for (let c = 1; c < r.length; c++) if (!rules.vPresent[ri][c] && !r[c]) r[c] = r[c - 1]; });
  const keep = rows.map(r => r.some(Boolean));
  return {
    tables: [{ name, rows: rows.filter((_, i) => keep[i]), ys: ys.slice(0, -1).map((y, i) => (y + ys[i + 1]) / 2).filter((_, i) => keep[i]) }],
    lines: rows.filter(r => r.some(Boolean)).map(r => r.filter(Boolean).join(' | '))
  };
}
// картинка -> документ: линии таблицы -> распознавание -> ячейки
async function ocrToDoc(cv, label, name) {
  const rules = detectRules(cv);
  if (rules) eraseRules(cv, rules);
  const words = await ocrCanvas(cv, label);
  if (rules) {
    const raw = ruledCells(words, rules);
    if (raw.filter(r => r.some(Boolean)).length >= 2) {
      await refineCells(cv, rules, raw, label);
      return finishRuled(raw, rules, name);
    }
  }
  return itemsToTable(words, name);
}
function ruledCells(words, rules) {
  // как wordsToRuledTable, но без склейки объединённых ячеек (её делает finishRuled)
  const xs = rules.vx.map(l => (l.a + l.b) / 2), ys = rules.hy.map(l => (l.a + l.b) / 2);
  const band = (arr, v) => { for (let k = 0; k < arr.length - 1; k++) if (v >= arr[k] && v < arr[k + 1]) return k; return -1; };
  const cells = ys.slice(0, -1).map(() => xs.slice(0, -1).map(() => []));
  for (const w of words) {
    const r = band(ys, w.y + w.h / 2); let c = band(xs, w.x + w.w / 2);
    if (r < 0 || c < 0) continue;
    while (c > 0 && rules.vPresent && !rules.vPresent[r][c]) c--;
    cells[r][c].push(w);
  }
  return cells.map(r => r.map(ws => {
    if (!ws.length) return '';
    const mh = ws.reduce((s, w) => s + w.h, 0) / ws.length;
    ws.sort((a, b) => Math.round((a.y + a.h / 2) / (mh * 0.8)) - Math.round((b.y + b.h / 2) / (mh * 0.8)) || a.x - b.x);
    return norm(ws.map(w => w.s).join(' '));
  }));
}
// Чёрно-белое изображение с порогом Оцу: убирает цветной фон ячеек (синий, жёлтый) и делает красные цифры чёрными
function binarize(cv) {
  const ctx = cv.getContext('2d'); const im = ctx.getImageData(0, 0, cv.width, cv.height); const d = im.data;
  const hist = new Uint32Array(256); const lum = new Uint8Array(d.length / 4);
  for (let i = 0, j = 0; i < d.length; i += 4, j++) { const l = Math.min(255, Math.round(d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11)); lum[j] = l; hist[l]++; }
  const total = lum.length; let sum = 0; for (let t = 0; t < 256; t++) sum += t * hist[t];
  let sB = 0, wB = 0, best = 0, thr = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t]; if (!wB) continue; const wF = total - wB; if (!wF) break;
    sB += t * hist[t]; const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) ** 2;
    if (v > best) { best = v; thr = t; }
  }
  for (let i = 0, j = 0; i < d.length; i += 4, j++) { const v = lum[j] <= thr ? 0 : 255; d[i] = d[i + 1] = d[i + 2] = v; }
  ctx.putImageData(im, 0, 0);
}
// Второй проход: ячейки, где не нашёлся кабинет, вырезаем, увеличиваем и распознаём отдельно
async function refineCells(cv, rules, rows, label) {
  const xs = rules.vx.map(l => (l.a + l.b) / 2), ys = rules.hy.map(l => (l.a + l.b) / 2);
  const firstRow = rows.findIndex(r => r.some(Boolean));
  const W = cv.width, img = cv.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, W, cv.height).data;
  // есть ли в ячейке «чернила» (текст), даже если первый проход ничего не прочитал
  const inky = (x0, x1, y0, y1) => {
    let n = 0, tot = 0;
    for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) { const i = (y * W + x) * 4; tot++; if (img[i] * 0.3 + img[i + 1] * 0.59 + img[i + 2] * 0.11 < 110) n++; }
    return tot && n / tot > 0.012;
  };
  const todo = [];
  rows.forEach((r, ri) => r.forEach((t, c) => {
    if (c > 0 && rules.vPresent && !rules.vPresent[ri][c]) return;
    const header = ri === firstRow;
    if (!t) { if (ri > firstRow && inky(Math.round(xs[c] + 4), Math.round(xs[c + 1] - 4), Math.round(ys[ri] + 4), Math.round(ys[ri + 1] - 4))) todo.push({ ri, c, header: false }); return; }
    if (header || (t.length >= 8 && !extractRooms(t).rooms.length && !/^\d{1,2}[:.]\d{2}/.test(t))) todo.push({ ri, c, header });
  }));
  if (!todo.length) return;
  const w = await getOcr();
  await w.setParameters({ tessedit_pageseg_mode: '6' });
  try {
    for (let k = 0; k < Math.min(todo.length, 150); k++) {
      const { ri, c, header } = todo[k];
      _progress(`${label}: уточняю ячейки ${k + 1} из ${todo.length}…`);
      let c2 = c; while (c2 + 1 < xs.length - 1 && rules.vPresent && !rules.vPresent[ri][c2 + 1]) c2++;
      const x0 = Math.round(xs[c] + 3), x1 = Math.round(xs[c2 + 1] - 3), y0 = Math.round(ys[ri] + 3), y1 = Math.round(ys[ri + 1] - 3);
      if (x1 - x0 < 8 || y1 - y0 < 8) continue;
      const kz = 2.5, cc = document.createElement('canvas');
      cc.width = Math.round((x1 - x0) * kz); cc.height = Math.round((y1 - y0) * kz);
      const ctx = cc.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cc.width, cc.height);
      ctx.imageSmoothingQuality = 'high'; ctx.drawImage(cv, x0, y0, x1 - x0, y1 - y0, 0, 0, cc.width, cc.height);
      binarize(cc);
      const { data } = await w.recognize(cc);
      const t = norm(data.text);
      if (!t) continue;
      const old = rows[ri][c];
      if (header ? (/\d/.test(t) && (!old || /[a-zа-яё]{2}[\s-]*\d/i.test(t))) : extractRooms(t).rooms.length || !old) rows[ri][c] = t;
    }
  } finally { await w.setParameters({ tessedit_pageseg_mode: '3' }); }
}
function prepCanvas(src, w, h) {
  // увеличиваем картинку — мелкий текст распознаётся заметно лучше
  const m = Math.max(w, h);
  let k = m < 1800 ? Math.min(3, 2600 / m) : Math.min(2, 5000 / m);
  const cv = document.createElement('canvas'); cv.width = Math.round(w * k); cv.height = Math.round(h * k);
  const ctx = cv.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.imageSmoothingQuality = 'high'; ctx.drawImage(src, 0, 0, cv.width, cv.height);
  return cv;
}
function loadImg(url) { return new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('картинку не удалось открыть')); im.src = url; }); }
async function fromImage(file) {
  let src, w, h;
  try { src = await createImageBitmap(file); w = src.width; h = src.height; }
  catch { const url = URL.createObjectURL(file); try { src = await loadImg(url); w = src.naturalWidth; h = src.naturalHeight; } finally { setTimeout(() => URL.revokeObjectURL(url), 5000); } }
  return ocrToDoc(prepCanvas(src, w, h), file.name, file.name);
}
async function fromHeic(file) {
  try { return await fromImage(file); } catch {}
  _progress('Конвертирую фото HEIC…');
  await needLib('heic2any');
  let jpg = await heic2any({ blob: file, toType: 'image/jpeg', quality: 0.95 });
  if (Array.isArray(jpg)) jpg = jpg[0];
  return fromImage(new File([jpg], file.name + '.jpg', { type: 'image/jpeg' }));
}
async function fromTiff(file) {
  try { return await fromImage(file); } catch {}
  await needLib('pako'); await needLib('UTIF');
  const buf = await file.arrayBuffer();
  const ifds = UTIF.decode(buf).filter(i => i.width || i.t256);
  const docs = [];
  for (let k = 0; k < Math.min(ifds.length, 20); k++) {
    const ifd = ifds[k]; UTIF.decodeImage(buf, ifd);
    const rgba = UTIF.toRGBA8(ifd);
    const c0 = document.createElement('canvas'); c0.width = ifd.width; c0.height = ifd.height;
    c0.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer), ifd.width, ifd.height), 0, 0);
    docs.push(await ocrToDoc(prepCanvas(c0, ifd.width, ifd.height), `${file.name}, стр. ${k + 1}`, file.name));
  }
  return mergeDocs(docs);
}

/* ---------------- SVG: берём текст по координатам, а если текста нет — распознаём как картинку ---------------- */
async function fromSVG(text, name) {
  const doc = new DOMParser().parseFromString(text.slice(text.search(/<svg[\s>]/i)), 'image/svg+xml');
  const svg = doc.documentElement;
  if (!svg || svg.localName !== 'svg') throw new Error('повреждённый SVG');
  svg.querySelectorAll('script,foreignObject,iframe').forEach(e => e.remove());
  for (const el of [svg, ...svg.querySelectorAll('*')]) for (const a of [...el.attributes]) {
    if (/^on/i.test(a.name) || (/href$/i.test(a.name) && !/^(#|data:image\/)/i.test(a.value.trim()))) el.removeAttribute(a.name);
  }
  const holder = document.createElement('div');
  holder.style.cssText = 'position:fixed;left:-100000px;top:0;visibility:hidden;pointer-events:none';
  const node = document.importNode(svg, true);
  if (!node.getAttribute('width') && node.viewBox?.baseVal?.width) { node.setAttribute('width', node.viewBox.baseVal.width); node.setAttribute('height', node.viewBox.baseVal.height); }
  holder.appendChild(node); document.body.appendChild(holder);
  const items = [];
  try {
    node.querySelectorAll('text').forEach(t => {
      const leaves = [...t.querySelectorAll('tspan')].filter(ts => !ts.querySelector('tspan') && norm(ts.textContent));
      const els = leaves.length ? leaves : [t];
      for (const e of els) { const s = norm(e.textContent); if (!s) continue; const r = e.getBoundingClientRect(); items.push({ s, x: r.left, y: r.top, w: r.width, h: r.height }); }
    });
  } finally { holder.remove(); }
  if (items.length >= 5) return itemsToTable(items, name);
  // текста нет (всё нарисовано кривыми) — распознаём картинку
  const vb = svg.viewBox?.baseVal; const W = parseFloat(svg.getAttribute('width')) || vb?.width || 1200; const H = parseFloat(svg.getAttribute('height')) || vb?.height || 800;
  if (!svg.getAttribute('width')) { svg.setAttribute('width', W); svg.setAttribute('height', H); }
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }));
  try { const im = await loadImg(url); return await ocrToDoc(prepCanvas(im, W, H), name, name); }
  finally { URL.revokeObjectURL(url); }
}

/* =====================================================================
   ПАРСЕРЫ РАСПИСАНИЯ
   ===================================================================== */
function parseDay(v) {
  let s = norm(v).toLowerCase(); if (!s) return null;
  if (/^([а-яё]\s){3,}[а-яё]$/.test(s)) s = s.replace(/\s/g, '');          // «П О Н Е Д Е Л Ь Н И К»
  if (/^\d$/.test(s)) { const n = +s; return n >= 1 && n <= 7 ? n % 7 : null; }
  const P = [['пон', 1], ['пн', 1], ['вт', 2], ['ср', 3], ['чт', 4], ['четв', 4], ['пт', 5], ['пят', 5], ['сб', 6], ['суб', 6], ['вс', 0], ['вос', 0],
             ['mon', 1], ['tue', 2], ['wed', 3], ['thu', 4], ['fri', 5], ['sat', 6], ['sun', 0],
             // узбекский (латиница и кириллица)
             ['dush', 1], ['sesh', 2], ['chor', 3], ['pay', 4], ['jum', 5], ['shan', 6], ['yak', 0],
             ['душ', 1], ['сеш', 2], ['чор', 3], ['пай', 4], ['жум', 5], ['шан', 6], ['як', 0]];
  for (const [p, n] of P) if (s.startsWith(p)) return n;
  return null;
}
const DAY_WORD = '(понедельник|вторник|среда|среду|четверг|пятница|пятницу|суббота|субботу|воскресенье|dushanba|seshanba|chorshanba|payshanba|juma|shanba|yakshanba|душанба|сешанба|чоршанба|пайшанба|жума|шанба|якшанба|пн|вт|ср|чт|пт|сб|вс|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun)';
const DAY_START = new RegExp('^' + DAY_WORD + '\\.?(?=$|[\\s,.:;()\\-–—|\\d])', 'i');
function cellDay(v) {
  let s = norm(v); if (!s || s.length > 40) return null;
  if (/^([а-яё]\s){3,}[а-яё]$/i.test(s)) s = s.replace(/\s/g, '');
  const m = s.match(DAY_START); return m ? parseDay(m[1]) : null;
}
function parsePair(v) {
  const s = norm(v); if (!s) return null;
  const m = s.match(/\d+/); if (m) return +m[0];
  const R = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10 };
  const r = s.toLowerCase().match(/^[ivx]+/); return r && R[r[0]] || null;
}
function pairFromTime(v) {
  const m = String(v ?? '').match(/(\d{1,2})[:.](\d{2})/); if (!m) return null;
  const t = +m[1] * 60 + +m[2];
  let best = null, diff = 1e9;
  for (const p of pairTimes()) if (p.start != null && Math.abs(p.start - t) < diff) { diff = Math.abs(p.start - t); best = p.n; }
  return diff <= 35 ? best : null;
}
function cellPair(v) {
  const s = norm(v); if (!s || s.length > 30) return null;
  let m = s.match(/^(\d{1,2})\s*(?:-?\s*(?:я|ая))?\s*(?:пара|урок|занятие|п\.)?\s*\.?\)?(?=$|\s)/i);
  if (m && +m[1] >= 1 && +m[1] <= 12 && !/^\d{1,2}[:.]\d{2}/.test(s)) return +m[1];
  m = s.match(/^(i{1,3}|iv|v|vi{1,3}|ix|x)\s*(пара|урок)?\.?$/i); if (m) return parsePair(m[1]);
  if (/^\d{1,2}[:.]\d{2}/.test(s)) return pairFromTime(s);
  return null;
}
const cellPairBase = v => cellPair(v);
function parseWeekStrict(v) {
  const s = String(v ?? '').toLowerCase();
  if (/(?<![а-яё])(нечетн|нечётн|числ|верхн|odd)/.test(s)) return 'odd';
  if (/(?<![а-яё])(четн|чётн|знам|нижн|even)/.test(s)) return 'even';
  return '';
}
function parseWeekLoose(v) {
  const s = norm(v).toLowerCase(); if (!s) return '';
  if (/^(1|i)$/.test(s)) return 'odd'; if (/^(2|ii)$/.test(s)) return 'even';
  return parseWeekStrict(s) || (/^нечет|^нечёт/.test(s) ? 'odd' : /^чет|^чёт/.test(s) ? 'even' : '');
}

/* Кабинеты в тексте ячейки */
const ROOM_MARK = /(?<![а-яёa-z])(?:(?:ауд(?:итория|\.|(?=[\s№\d]))|каб(?:инет|\.|(?=[\s№\d]))|aud(?:itoriya|\.|(?=[\s№\d]))|[xх][oо0][nнп][aа]|room|rm\.?)\s*[:;№.]?\s*(?:№\s*)?([0-9]+[а-яёa-z]?(?:\s?[\-\/]\s?[0-9а-яёa-z]+)?|[а-яё]+(?:\s+зал)?)|(?:к|а)\.\s*(\d+[а-яё]?(?:[\-\/]\d+)?))/gi;
const ROOM_WORDS = /(?<![а-яё])(спорт(?:ивный)?\.?\s*зал|спортзал|актовый\s+зал|акт\.\s*зал|бассейн|библиотека|лаборатория\s*№?\s*\d+|с\/з|тир)(?![а-яё])/gi;
const ROOM_NUM = /(?<![\wа-яё\-\/.:,№])(\d{1,2}\s?[\-\/]\s?\d{2,4}[а-яёa-z]?|\d{3,4}[а-яёa-z]?)(?![\wа-яё:]|\.\d|\s?[\-\/]\d)/gi;
const TEACHER = /(?<![а-яё])[А-ЯЁ][а-яё]+(?:-[А-ЯЁ][а-яё]+)?\s+[А-ЯЁ]\.\s?[А-ЯЁ]\.?/g;
function extractRooms(text) {
  let s = norm(text); const rooms = [];
  const teachers = s.match(TEACHER) || [];
  s = s.replace(TEACHER, ' ');
  s = s.replace(ROOM_MARK, (all, r1, r2) => { rooms.push(norm(r1 || r2)); return ' '; });
  s = s.replace(ROOM_WORDS, all => { rooms.push(all.toLowerCase().includes('акт') ? 'Актовый зал' : /^с\/з$/i.test(all) || /спорт/i.test(all) ? 'Спортзал' : norm(all)); return ' '; });
  if (!rooms.length) {
    const nums = [...s.matchAll(ROOM_NUM)].map(m => m[1]).filter(n => !/^(19|20)\d\d$/.test(n));
    if (nums.length) { const r = nums[nums.length - 1]; rooms.push(norm(r)); s = s.replace(r, ' '); }
  }
  return { rooms: [...new Set(rooms.map(r => r.replace(/[.,;:]$/, '')).filter(Boolean))], rest: norm(s).replace(/^[\s,.;:|\-–—]+|[\s,.;:|\-–—]+$/g, ''), teacher: teachers.map(norm).join(', ') };
}
function splitRoomCell(v) {
  const s = norm(v); if (!s) return [];
  const ex = extractRooms(s); if (ex.rooms.length) return ex.rooms;
  return s.split(/[,;]|\s+и\s+/).map(x => norm(x.replace(/^(ауд\.?|аудитория|каб\.?|кабинет)\s*/i, ''))).filter(Boolean);
}

/* 1) Таблица с заголовками: День | Пара | Кабинет | ... */
const COLS = {
  day: ['день', 'дни', 'day', 'kun', 'кун'],
  room: ['кабинет', 'каб', 'ауд', 'room', 'помещ', 'место', 'xona', 'хона'],
  pair: ['пара', 'урок', '№', 'номер', 'pair', 'lesson', 'juftlik', 'жуфтлик', 'para'],
  time: ['время', 'time', 'начало', 'vaqt', 'вақт', 'вакт'],
  group: ['группа', 'класс', 'group', 'поток', 'курс', 'guruh', 'гуруҳ', 'гурух'],
  subject: ['предмет', 'дисципл', 'занятие', 'subject', 'название', 'fan', 'фан'],
  teacher: ['препод', 'учитель', 'фио', 'teacher', 'педагог', "o'qituvchi", 'ўқитувчи'],
  week: ['недел', 'числ', 'знам', 'week', 'чётн', 'четн'],
  date: ['дата', 'date']
};
function findHeader(rows, defaultDay) {
  for (let i = 0; i < Math.min(rows.length, 20); i++) {
    const map = {};
    (rows[i] || []).forEach((cell, j) => {
      const s = norm(cell).toLowerCase(); if (!s || s.length > 40) return;
      for (const [key, words] of Object.entries(COLS)) {
        if (map[key] != null) continue;
        if (words.some(w => s.includes(w))) { map[key] = j; break; }
      }
    });
    if (map.room != null && (map.day != null || map.date != null || defaultDay != null) && (map.pair != null || map.time != null)) return { row: i, map };
  }
  return null;
}
function parseHeaderTable(rows, name) {
  const defaultDay = cellDay(name);
  const h = findHeader(rows, defaultDay); if (!h) return [];
  const { map } = h; const out = []; let lastDay = defaultDay, lastPair = null;
  const cell = (r, k) => map[k] != null ? norm(r[map[k]]) : '';
  for (let i = h.row + 1; i < rows.length; i++) {
    const r = rows[i] || []; if (r.every(c => !norm(c))) continue;
    let day = parseDay(cell(r, 'day'));
    if (day == null && map.date != null) { const m = cell(r, 'date').match(/(\d{1,2})[./](\d{1,2})[./](\d{2,4})/); if (m) day = new Date(+(m[3].length === 2 ? '20' + m[3] : m[3]), m[2] - 1, +m[1]).getDay(); }
    if (day == null) day = lastDay; else lastDay = day;
    let pair = map.pair != null ? cellPair(cell(r, 'pair')) ?? parsePair(cell(r, 'pair')) : null;
    if (pair == null) pair = pairFromTime(cell(r, 'time'));
    if (pair == null) pair = lastPair; else lastPair = pair;
    const rs = splitRoomCell(cell(r, 'room'));
    if (day == null || pair == null || !rs.length) continue;
    for (const room of rs) out.push({ day, pair, room, group: cell(r, 'group'), subject: cell(r, 'subject'), teacher: cell(r, 'teacher'), week: parseWeekLoose(cell(r, 'week')) });
  }
  return out;
}

/* 2) «Сетка»: строки — дни и пары, столбцы — группы, в ячейке «Предмет, преподаватель, ауд. 305» */
const GROUP_LIKE = /^[А-ЯЁA-Z]{1,8}[\s\-]?\d{1,4}([\-\/][\dА-ЯЁа-яё]{1,4})?[а-яё]?$/;
let _learnedTimes = {};   // время пар, найденное в файле: {1: '8:00-9:20', ...}
function parseGridTable(rows, name, ys) {
  const R = rows.map(r => (r || []).map(norm));
  const nC = Math.max(0, ...R.map(r => r.length));
  if (nC < 2 || R.length < 2) return [];
  const score = (fn, c) => R.reduce((n, r) => n + (fn(r[c] || '') != null ? 1 : 0), 0);
  const isTime = v => /^\d{1,2}[:.]\d{2}/.test(v) ? 1 : null;
  const cand = [...Array(Math.min(nC, 5)).keys()];
  // Если в файле есть время пар («8:00-9:20»), номер пары = порядковый номер этого времени за день
  const TR = /^(\d{1,2})[:.](\d{2})\s*[-–—]\s*(\d{1,2})[:.](\d{2})/;
  const starts = new Set();
  for (const r of R) for (const c of cand) { const m = (r[c] || '').match(TR); if (m) starts.add(+m[1] * 60 + +m[2]); }
  const order = [...starts].sort((a, b) => a - b);
  const cellPair = order.length >= 2
    ? v => { const m = norm(v).match(TR); if (m) { const k = order.indexOf(+m[1] * 60 + +m[2]); return k >= 0 ? k + 1 : null; } return cellPairBase(v); }
    : cellPairBase;
  let dayCol = -1, best = 0;
  for (const c of cand) { const s = score(cellDay, c); if (s > best) { best = s; dayCol = c; } }
  let pairCol = -1, pbest = 0;
  for (const c of cand) if (c !== dayCol) { const s = score(cellPair, c); if (s > pbest) { pbest = s; pairCol = c; } }
  if (pairCol < 0) return [];
  const label = new Set([dayCol, pairCol].filter(c => c >= 0));
  for (const c of cand) if (!label.has(c) && (score(cellPair, c) >= pbest * 0.6 || score(isTime, c) >= pbest * 0.6)) label.add(c);   // столбец со временем
  const info = R.map(r => ({ d: dayCol >= 0 ? cellDay(r[dayCol] || '') : null, p: cellPair(r[pairCol] || '') }));
  const firstData = info.findIndex(x => x.p != null);
  const dayRowOf = r => { const f = r.filter(Boolean); return f.length && new Set(f).size <= 2 ? cellDay(f[0]) : null; };
  R.forEach((r, i) => { info[i].dr = info[i].p == null ? dayRowOf(r) : null; });
  // время пар из файла («8:00-9:20»)
  info.forEach((x, i) => {
    if (x.p == null) return;
    for (const c of label) { const m = (R[i][c] || '').match(/(\d{1,2})[:.](\d{2})\s*[-–—]\s*(\d{1,2})[:.](\d{2})/); if (m) { _learnedTimes[x.p] ||= `${m[1]}:${m[2]}-${m[3]}:${m[4]}`; break; } }
  });
  // группы — ближайший непустой заголовок над данными (строки с названием дня пропускаем)
  const groups = Array(nC).fill('');
  for (let c = 0; c < nC; c++) for (let i = firstData - 1; i >= 0; i--) if (R[i][c] && info[i].dr == null) { groups[c] = R[i][c]; break; }
  const isRoomHeader = s => /^(№\s*)?(ауд|каб|room|помещ|xona|хона)/i.test(s);
  const roomColOwner = {};
  for (let c = 0; c < nC; c++) if (isRoomHeader(groups[c])) { for (let o = c - 1; o >= 0; o--) if (!label.has(o) && !isRoomHeader(groups[o])) { roomColOwner[o] = c; break; } }

  // Блоки дней: новый день начинается со строки-заголовка дня или когда номер пары «сбрасывается» (6 -> 1)
  const Y = i => ys ? ys[i] : i;
  const blockOf = {}; const blocks = [];
  let prevP = null, forceNew = false, pendingDay = null;
  for (let i = Math.max(firstData, 0); i < R.length; i++) {
    if (info[i].dr != null) { pendingDay = info[i].dr; forceNew = true; continue; }
    const p = info[i].p; if (p == null) continue;
    if (!blocks.length || forceNew || p < prevP) { blocks.push({ header: pendingDay, explicit: [] }); pendingDay = null; forceNew = false; }
    blockOf[i] = blocks.length - 1; prevP = p;
  }
  if (!blocks.length) return [];
  // обычная строка относится к ближайшей по высоте строке с номером пары (текст в ячейке может быть выше/ниже номера)
  const labelRows = Object.keys(blockOf).map(Number);
  const owner = i => { let bi = -1, bd = Infinity; for (const L of labelRows) { const dd = Math.abs(Y(L) - Y(i)); if (dd < bd) { bd = dd; bi = L; } } return bi; };
  const own = R.map((_, i) => i >= firstData && info[i].dr == null ? owner(i) : -1);
  own.forEach((L, i) => { if (L >= 0 && info[i].d != null) blocks[blockOf[L]].explicit.push(info[i].d); });
  const defaultDay = cellDay(name);
  let inferred = false;
  blocks.forEach((b, k) => {
    const mode = b.explicit.length ? [...b.explicit].sort((x, y) => b.explicit.filter(v => v === y).length - b.explicit.filter(v => v === x).length)[0] : null;
    b.day = b.header ?? mode;
    if (b.day == null) { b.day = k === 0 ? (defaultDay ?? 1) : (blocks[k - 1].day + 1) % 7; inferred = true; }
  });
  if (inferred) _gridNotes.add('дни недели определены по порядку (Пн, Вт, Ср…)');

  const acc = new Map();
  for (let i = Math.max(firstData, 0); i < R.length; i++) {
    const r = R[i]; const L = own[i]; if (L < 0) continue;
    // повтор строки с группами внутри таблицы
    const content = r.map((v, c) => label.has(c) ? '' : v).filter(Boolean);
    if (info[i].p == null && content.length >= 2 && content.filter(v => GROUP_LIKE.test(v)).length >= content.length * 0.6) {
      r.forEach((v, c) => { if (!label.has(c) && v) groups[c] = v; }); continue;
    }
    const day = blocks[blockOf[L]].day, pair = info[L].p;
    for (let c = 0; c < nC; c++) {
      if (label.has(c) || isRoomHeader(groups[c]) || !r[c]) continue;
      const key = day + '|' + pair + '|' + c;
      const prev = acc.get(key);
      const roomCell = roomColOwner[c] != null ? r[roomColOwner[c]] : '';
      if (!prev) acc.set(key, { day, pair, c, text: r[c], room: roomCell });
      else if (!prev.text.includes(r[c])) { prev.text += ' ' + r[c]; if (roomCell && !prev.room.includes(roomCell)) prev.room += ', ' + roomCell; }
      else if (roomCell && !prev.room.includes(roomCell)) prev.room += ', ' + roomCell;
    }
  }
  const out = [];
  for (const a of acc.values()) {
    const ex = extractRooms(a.text);
    const rooms = a.room ? splitRoomCell(a.room) : ex.rooms;
    if (!rooms.length) continue;
    for (const room of rooms) out.push({ day: a.day, pair: a.pair, room, group: isRoomHeader(groups[a.c]) ? '' : groups[a.c], subject: ex.rest, teacher: ex.teacher, week: parseWeekStrict(a.text) });
  }
  return out;
}
const _gridNotes = new Set();
const transpose = rows => { const n = Math.max(0, ...rows.map(r => r.length)); return [...Array(n).keys()].map(c => rows.map(r => r[c] ?? '')); };

/* 3) Свободный текст: «Понедельник», «1 пара 8:30 Математика ИС-21 ауд. 305» */
function parseLines(lines) {
  let day = null, pair = null; const out = [];
  for (const raw of lines) {
    let s = norm(raw).replace(/^[|•\-–—*\s]+/, ''); if (!s) continue;
    const dm = s.match(DAY_START);
    if (dm) { day = parseDay(dm[1]); pair = null; s = s.slice(dm[0].length).replace(/^[\s,.:;|\-–—]+/, ''); }
    else if (s.length < 40) { const d = cellDay(s.replace(/[^а-яёa-z\s]/gi, ' ')); if (d != null) { day = d; pair = null; continue; } }
    let p = null;
    const tryTime = () => { const tm = s.match(/^\(?(\d{1,2}[:.]\d{2})(?:\s*[-–—]\s*\d{1,2}[:.]\d{2})?\)?[\s|,;]*/); if (tm) { const pp = pairFromTime(tm[1]); if (p == null) p = pp; s = s.slice(tm[0].length); } };
    tryTime();
    const pm = s.match(/^(\d{1,2})\s*(?:-?\s*(?:я|ая))?\s*(?:пара|урок)?\s*[.):|]?\s+/i);
    if (pm && +pm[1] >= 1 && +pm[1] <= 12) { p = p ?? +pm[1]; s = s.slice(pm[0].length); tryTime(); }
    if (p != null) pair = p;
    if (day == null || pair == null || !s) continue;
    const ex = extractRooms(s);
    if (!ex.rooms.length) continue;
    const grp = (ex.rest.match(/(?<![а-яёa-z])[А-ЯЁA-Z]{1,6}[\-\s]?\d{1,4}(?:[\-\/]\d{1,3})?[а-яё]?(?![а-яёa-z\d])/) || [''])[0];
    const subject = norm(ex.rest.replace(grp, ' ')).replace(/^[\s,.;:|\-–—]+|[\s,.;:|\-–—]+$/g, '').replace(/\s*\|\s*/g, ', ');
    for (const room of ex.rooms) out.push({ day, pair, room, group: grp, subject, teacher: ex.teacher, week: parseWeekStrict(s) });
  }
  return out;
}

/* ---------------- Выбор лучшего результата ---------------- */
function analyzeDoc(doc) {
  // каждая таблица — отдельно: сначала ищем столбцы «День/Пара/Кабинет», иначе — сетку по группам
  const methods = new Set(); const fromTables = [];
  for (const t of doc.tables) {
    const h = parseHeaderTable(t.rows, t.name);
    if (h.length) { fromTables.push(...h); methods.add('таблица со столбцами «День / Пара / Кабинет»'); continue; }
    const a = parseGridTable(t.rows, t.name, t.ys), b = parseGridTable(transpose(t.rows), t.name);
    const g = a.length >= b.length ? a : b;
    if (g.length) { fromTables.push(...g); methods.add('сетка расписания (группы по столбцам)'); }
  }
  const lineSrc = doc.lines.length ? doc.lines : doc.tables.flatMap(t => t.rows.map(r => r.filter(Boolean).join(' | ')));
  const lines = parseLines(lineSrc);
  if (fromTables.length && fromTables.length >= lines.length * 0.7) return { lessons: fromTables, method: [...methods].join(', ') };
  if (lines.length) return { lessons: lines, method: 'текст расписания построчно' };
  return { lessons: [], method: '' };
}
function dedupe(list) {
  const seen = new Set();
  return list.filter(l => { const k = [l.day, l.pair, l.room.toLowerCase(), l.week, l.group, l.subject].join('|'); if (seen.has(k)) return false; seen.add(k); return true; });
}

/* Публичная функция: файлы -> отчёт */
async function importAny(files, onProgress) {
  _progress = onProgress || (() => {});
  const report = { lessons: [], files: [] };
  _learnedTimes = {};
  for (const f of files) {
    try {
      const doc = await extractFile(f);
      _progress(`Ищу расписание в «${f.name}»…`);
      _gridNotes.clear();
      const res = analyzeDoc(doc);
      if (_gridNotes.size && res.method.includes('сетка')) res.method += ' · ' + [..._gridNotes].join(', ');
      report.lessons.push(...res.lessons);
      report.files.push({ name: f.name, count: res.lessons.length, method: res.method, sample: doc.lines.slice(0, 25).length ? doc.lines.slice(0, 25) : doc.tables.flatMap(t => t.rows).slice(0, 25).map(r => r.filter(Boolean).join(' | ')) });
    } catch (e) {
      console.error(e);
      report.files.push({ name: f.name, count: 0, error: e.message || String(e) });
    }
  }
  report.lessons = dedupe(report.lessons);
  const tn = Object.keys(_learnedTimes).map(Number).sort((a, b) => a - b);
  if (tn.length >= 2 && tn.every((n, i) => n === i + 1)) report.times = tn.map(n => _learnedTimes[n]);
  return report;
}
