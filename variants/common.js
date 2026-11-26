/* Общая логика для вариантов интерфейса: данные, время, «свободен до…», шторка кабинета */
const Q = new URLSearchParams(location.search);
const DAYS = ['Воскресенье', 'Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота'];
const DAYS_SHORT = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const toMin = t => { const m = String(t).match(/(\d{1,2})[:.](\d{2})/); return m ? +m[1] * 60 + +m[2] : null; };
const hm = m => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
const collator = new Intl.Collator('ru', { numeric: true });

// ?t=2026-11-23T11:20 — подставить другое «сейчас» (для проверки)
function now() { return Q.get('t') ? new Date(Q.get('t')) : new Date(); }

async function loadData() {
  let d = null;
  try { const r = await fetch('../data/edupage.json', { cache: 'no-store' }); if (r.ok) d = await r.json(); } catch {}
  if (!d) {   // без интернета — то, что сохранило основное приложение
    const L = JSON.parse(localStorage.getItem('kab.lessons') || '[]');
    const S = JSON.parse(localStorage.getItem('kab.settings') || '{}');
    d = { lessons: L, periods: String(S.pairs || '').split('\n').filter(Boolean).map((label, i) => ({ n: i + 1, label })), rooms: [] };
  }
  const periods = d.periods.map(p => { const [a, b] = p.label.split(/[-–]/); return { n: p.n, start: toMin(a), end: toMin(b), label: p.label.replace('-', '–') }; });
  const rooms = [...new Set([...(d.rooms || []), ...d.lessons.map(l => l.room)])].sort((a, b) => collator.compare(roomParts(a).main, roomParts(b).main));
  const idx = new Map();    // "день|пара|кабинет" -> [занятия]
  for (const l of d.lessons) { const k = `${l.day}|${l.pair}|${l.room}`; if (!idx.has(k)) idx.set(k, []); idx.get(k).push(l); }
  return { periods, rooms, idx, updated: d.updated, source: d.source };
}

function roomParts(r) {
  const m = String(r).match(/^(.*?)[\s,]+([A-Za-zА-Яа-яЁё]{0,3}[-.]?\d+[\w./-]*)$/);
  return m && m[1] ? { main: m[2], sub: m[1] } : { main: r, sub: '' };
}
function floorOf(r) { const m = roomParts(r).main.match(/(\d)\d{2}/); return m ? +m[1] : null; }

const at = (D, day, n, room) => D.idx.get(`${day}|${n}|${room}`) || null;

// Пара в момент времени: идёт сейчас / следующая / день закончился
function periodAt(D, minutes) {
  for (const p of D.periods) if (minutes >= p.start && minutes < p.end) return { p, state: 'now' };
  for (const p of D.periods) if (minutes < p.start) return { p, state: 'before' };
  return { p: null, state: 'after' };
}
// До какого времени кабинет свободен, начиная с пары n
function freeUntil(D, day, room, n) {
  for (const p of D.periods) if (p.n >= n && at(D, day, p.n, room)) return p;
  return null;   // до конца дня
}
// До какого времени кабинет занят, начиная с пары n
function busyUntil(D, day, room, n) {
  let last = null;
  for (const p of D.periods) { if (p.n < n) continue; if (at(D, day, p.n, room)) last = p; else break; }
  return last;
}
// Ближайший учебный день (если сегодня выходной или пары закончились)
function nextStudyDay(D, date) {
  const d = new Date(date);
  for (let k = 0; k < 8; k++) {
    if (k) d.setDate(d.getDate() + 1);
    const day = d.getDay();
    if ([...D.idx.keys()].some(key => key.startsWith(day + '|'))) return new Date(d);
  }
  return d;
}

/* Шторка с расписанием кабинета на день */
function initSheet() {
  document.body.insertAdjacentHTML('beforeend', '<div class="sheet-bg" id="sheetBg"></div><div class="sheet" id="sheet"><div class="grab"></div><div id="sheetBody"></div></div>');
  const close = () => { sheet.classList.remove('open'); sheetBg.classList.remove('open'); };
  sheetBg.onclick = close;
  let y0 = null;
  sheet.addEventListener('touchstart', e => { y0 = sheet.scrollTop <= 0 ? e.touches[0].clientY : null; }, { passive: true });
  sheet.addEventListener('touchend', e => { if (y0 != null && e.changedTouches[0].clientY - y0 > 80) close(); y0 = null; });
  addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
}
function openRoom(D, room, day, curN) {
  const rp = roomParts(room);
  const rows = D.periods.map(p => {
    const ls = at(D, day, p.n, room);
    return `<div class="slot ${p.n === curN ? 'now' : ''}"><span class="dot ${ls ? 'b' : 'f'}"></span>
      <div class="tm"><b>${p.label.split('–')[0]}</b>–${p.label.split('–')[1]}</div>
      <div class="what ${ls ? '' : 'free'}">${ls ? ls.map(l => `${esc(l.subject)}<small>${esc([l.group, l.teacher].filter(Boolean).join(' · '))}</small>`).join('') : 'Свободен'}</div></div>`;
  }).join('');
  sheetBody.innerHTML = `<h2>${esc(rp.main)}</h2><div class="sub">${esc(rp.sub ? rp.sub + ' · ' : '')}${DAYS[day]}</div>${rows}`;
  sheet.scrollTop = 0; sheet.classList.add('open'); sheetBg.classList.add('open');
}
