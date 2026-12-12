import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

export const SLOT_TIMES = ['09:00', '11:00', '13:00', '15:00', '17:00'];

const DEFAULT_DB_PATH = fileURLToPath(new URL('../data/boris.sqlite', import.meta.url));

const SCHEMA = `
CREATE TABLE IF NOT EXISTS walk_slots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  walk_date TEXT NOT NULL,
  slot_time TEXT NOT NULL,
  booked_by TEXT,
  booked_at TEXT,
  UNIQUE (walk_date, slot_time),
  CHECK (
    (booked_by IS NULL AND booked_at IS NULL)
    OR
    (booked_by IS NOT NULL AND booked_at IS NOT NULL)
  )
);

CREATE TABLE IF NOT EXISTS feedings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_name TEXT NOT NULL,
  fed_at TEXT NOT NULL
);
`;

export function getMoscowDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Moscow',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const part = (type) => parts.find((item) => item.type === type).value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

export function openDb(dbPath = process.env.DB_PATH || DEFAULT_DB_PATH) {
  if (dbPath !== ':memory:') {
    mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec(SCHEMA);
  return db;
}

export function ensureTodaySlots(db, walkDate = getMoscowDate()) {
  const insert = db.prepare(
    'INSERT OR IGNORE INTO walk_slots (walk_date, slot_time) VALUES (?, ?)'
  );
  for (const slotTime of SLOT_TIMES) {
    insert.run(walkDate, slotTime);
  }
}

function validateEmployeeName(employeeName) {
  const name = typeof employeeName === 'string' ? employeeName.trim() : '';
  if (!name) {
    return { ok: false, status: 400, error: 'Введите ФИО' };
  }
  if (name.length > 120) {
    return { ok: false, status: 400, error: 'ФИО слишком длинное (до 120 символов)' };
  }
  return { ok: true, name };
}

export function bookSlot(db, {
  slotTime,
  employeeName,
  walkDate = getMoscowDate(),
  now = new Date(),
}) {
  if (!SLOT_TIMES.includes(slotTime)) {
    return { ok: false, status: 400, error: 'Некорректный слот прогулки' };
  }
  const checked = validateEmployeeName(employeeName);
  if (!checked.ok) {
    return checked;
  }
  const name = checked.name;

  ensureTodaySlots(db, walkDate);
  const result = db
    .prepare(
      'UPDATE walk_slots SET booked_by = ?, booked_at = ? WHERE walk_date = ? AND slot_time = ? AND booked_by IS NULL'
    )
    .run(name, now.toISOString(), walkDate, slotTime);

  if (result.changes === 1) {
    return { ok: true, status: 200, state: getState(db, walkDate) };
  }

  const current = db
    .prepare('SELECT booked_by FROM walk_slots WHERE walk_date = ? AND slot_time = ?')
    .get(walkDate, slotTime);
  return {
    ok: false,
    status: 409,
    error: 'Слот ' + slotTime + ' уже занят (' + current.booked_by + ')',
    state: getState(db, walkDate),
  };
}

export function recordFeeding(db, {
  employeeName,
  walkDate = getMoscowDate(),
  now = new Date(),
}) {
  const checked = validateEmployeeName(employeeName);
  if (!checked.ok) {
    return checked;
  }
  db.prepare('INSERT INTO feedings (employee_name, fed_at) VALUES (?, ?)').run(
    checked.name,
    now.toISOString()
  );
  return { ok: true, status: 201, state: getState(db, walkDate) };
}

export function getState(db, walkDate = getMoscowDate()) {
  ensureTodaySlots(db, walkDate);
  const slots = db
    .prepare(
      'SELECT id, walk_date, slot_time, booked_by, booked_at FROM walk_slots WHERE walk_date = ? ORDER BY slot_time ASC'
    )
    .all(walkDate);
  const lastFeeding = db
    .prepare('SELECT id, employee_name, fed_at FROM feedings ORDER BY id DESC LIMIT 1')
    .get();
  return { date: walkDate, slots, lastFeeding: lastFeeding ?? null };
}
