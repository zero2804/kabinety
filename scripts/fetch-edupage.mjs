// Забирает текущее расписание с EduPage и сохраняет его в data/edupage.json
// для программы «Свободные кабинеты».
// Запуск: node scripts/fetch-edupage.mjs [адрес_школы]   (по умолчанию bmutimetable)
import { mkdir, writeFile } from 'node:fs/promises';
import net from 'node:net';
import dns from 'node:dns';

// Сервер EduPage иногда отвечает медленно: стандартные 0,25 с на подключение в Node — мало.
net.setDefaultAutoSelectFamily(false);
dns.setDefaultResultOrder('ipv4first');

const SCHOOL = process.argv[2] || process.env.EDUPAGE_SCHOOL || 'bmutimetable';
const BASE = `https://${SCHOOL}.edupage.org`;
const OUT = new URL('../data/edupage.json', import.meta.url);

async function callOnce(path, args) {
  const res = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=UTF-8', 'User-Agent': 'kabinety-timetable-sync' },
    body: JSON.stringify({ __args: args, __gsh: '00000000' }),
    signal: AbortSignal.timeout(60000)
  });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  const j = await res.json();
  if (j.r === undefined) throw new Error(`${path}: неожиданный ответ`);
  return j.r;
}
// до 5 попыток с паузами 10, 20, 40, 60 с — на случай временных сбоев сети
async function call(path, args) {
  const waits = [10, 20, 40, 60];
  for (let k = 0; ; k++) {
    try { return await callOnce(path, args); }
    catch (e) {
      if (k >= waits.length) throw e;
      console.log(`Попытка ${k + 1} не удалась (${e.cause?.code || e.message}), повтор через ${waits[k]} с…`);
      await new Promise(r => setTimeout(r, waits[k] * 1000));
    }
  }
}

// 1) какое расписание сейчас действует
const now = new Date();
const today = now.toISOString().slice(0, 10);
let list = [];
for (const year of [now.getFullYear(), now.getFullYear() - 1]) {
  const r = await call('/timetable/server/ttviewer.js?__func=getTTViewerData', [null, year]);
  list = (r.regular?.timetables || []).filter(t => !t.hidden);
  if (list.length) break;
}
if (!list.length) throw new Error('На EduPage не найдено ни одного расписания');
const current = list.filter(t => !t.datefrom || t.datefrom <= today).sort((a, b) => (b.datefrom || '').localeCompare(a.datefrom || ''))[0] || list[0];

// 2) само расписание
const r = await call('/timetable/server/regulartt.js?__func=regularttGetData', [null, current.tt_num]);
const T = id => r.dbiAccessorRes.tables.find(t => t.id === id)?.data_rows || [];
const by = id => Object.fromEntries(T(id).map(x => [x.id, x]));
const lessons = by('lessons'), subjects = by('subjects'), classes = by('classes'),
      rooms = by('classrooms'), teachers = by('teachers'), groups = by('groups');

const periods = T('periods').map(p => ({ n: +p.period, label: `${p.starttime}-${p.endtime}` })).sort((a, b) => a.n - b.n);
const weeksCount = T('weeks').length;
const name = (o, ...keys) => { for (const k of keys) if (o?.[k]) return String(o[k]).trim(); return ''; };

const out = [];
for (const c of T('cards')) {
  const l = lessons[c.lessonid]; if (!l) continue;
  const roomNames = (c.classroomids || []).map(id => name(rooms[id], 'short', 'name')).filter(Boolean);
  if (!roomNames.length || !c.days || !c.period) continue;
  // группа: класс + подгруппа, если урок не для всего класса
  const grp = (l.classids || []).map(cid => {
    const sub = (l.groupids || []).map(g => groups[g]).find(g => g && g.classid === cid && !g.entireclass);
    return name(classes[cid], 'short', 'name') + (sub ? ` (${sub.name})` : '');
  }).filter(Boolean).join(', ');
  const subject = name(subjects[l.subjectid], 'name', 'short');
  const teacher = (l.teacherids || []).map(id => name(teachers[id], 'short', 'name')).filter(Boolean).join(', ');
  // неделя (если в расписании их две: числитель/знаменатель)
  let week = '';
  if (weeksCount === 2 && c.weeks) week = c.weeks === '10' ? 'odd' : c.weeks === '01' ? 'even' : '';
  const dur = Math.max(1, +l.durationperiods || 1);
  [...c.days].forEach((bit, i) => {
    if (bit !== '1') return;
    const day = (i + 1) % 7;            // 0-я позиция = понедельник
    for (let k = 0; k < dur; k++) for (const room of roomNames)
      out.push({ day, pair: +c.period + k, room, group: grp, subject, teacher, week });
  });
}
// без дублей
const seen = new Set();
const lessonsOut = out.filter(x => { const k = JSON.stringify(x); if (seen.has(k)) return false; seen.add(k); return true; })
  .sort((a, b) => a.day - b.day || a.pair - b.pair || a.room.localeCompare(b.room));

const data = {
  source: BASE + '/timetable/',
  school: SCHOOL,
  timetable: current.text,
  updated: new Date().toISOString(),
  periods,
  rooms: Object.values(rooms).map(x => name(x, 'short', 'name')).filter(Boolean),
  lessons: lessonsOut
};
if (data.lessons.length < 10) throw new Error(`Слишком мало занятий (${data.lessons.length}) — что-то пошло не так, файл не перезаписываю`);
await mkdir(new URL('../data/', import.meta.url), { recursive: true });
await writeFile(OUT, JSON.stringify(data));
console.log(`OK: «${current.text}», занятий-часов: ${data.lessons.length}, кабинетов: ${data.rooms.length}, пар: ${periods.length}`);
