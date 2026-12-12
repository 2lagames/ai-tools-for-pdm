import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { SLOT_TIMES, ensureTodaySlots, getMoscowDate, getState, openDb } from '../src/db.js';
import { createServer } from '../src/server.js';

const dir = mkdtempSync(path.join(os.tmpdir(), 'boris-test-'));
let fileCount = 0;
const newDbFile = () => path.join(dir, `test-${++fileCount}.sqlite`);

after(() => rmSync(dir, { recursive: true, force: true }));

test('схема: таблицы и ограничения SQLite', () => {
  const db = openDb(':memory:');
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((row) => row.name);

  assert.ok(tables.includes('walk_slots'));
  assert.ok(tables.includes('feedings'));

  db.prepare('INSERT INTO walk_slots (walk_date, slot_time) VALUES (?, ?)').run(
    '2026-06-15',
    '09:00'
  );
  assert.throws(
    () =>
      db.prepare('INSERT INTO walk_slots (walk_date, slot_time) VALUES (?, ?)').run(
        '2026-06-15',
        '09:00'
      ),
    /UNIQUE/
  );
  assert.throws(
    () =>
      db
        .prepare('INSERT INTO walk_slots (walk_date, slot_time, booked_by) VALUES (?, ?, ?)')
        .run('2026-06-15', '11:00', 'Анна Тестова'),
    /CHECK/
  );
  assert.throws(
    () =>
      db
        .prepare('INSERT INTO walk_slots (walk_date, slot_time, booked_at) VALUES (?, ?, ?)')
        .run('2026-06-15', '11:00', '2026-06-15T06:00:00.000Z'),
    /CHECK/
  );
  db.close();
});

test('getMoscowDate: граница суток UTC', () => {
  assert.equal(getMoscowDate(new Date('2026-06-15T20:59:59Z')), '2026-06-15');
  assert.equal(getMoscowDate(new Date('2026-06-15T21:00:00Z')), '2026-06-16');
});

test('ensureTodaySlots: пять свободных слотов идемпотентно', () => {
  const db = openDb(':memory:');
  ensureTodaySlots(db, '2026-06-16');
  ensureTodaySlots(db, '2026-06-16');

  const slots = db
    .prepare('SELECT slot_time, booked_by, booked_at FROM walk_slots WHERE walk_date = ?')
    .all('2026-06-16');

  assert.equal(slots.length, 5);
  assert.deepEqual(
    slots.map((slot) => slot.slot_time),
    SLOT_TIMES
  );
  assert.ok(slots.every((slot) => slot.booked_by === null && slot.booked_at === null));
  db.close();
});

test('файл БД сохраняет данные после повторного открытия', () => {
  const dbPath = newDbFile();

  let db = openDb(dbPath);
  ensureTodaySlots(db, '2026-06-16');
  db.prepare(
    'UPDATE walk_slots SET booked_by = ?, booked_at = ? WHERE walk_date = ? AND slot_time = ?'
  ).run('Анна Тестова', '2026-06-16T06:00:00.000Z', '2026-06-16', '09:00');
  db.close();

  db = openDb(dbPath);
  const state = getState(db, '2026-06-16');
  assert.equal(state.slots.length, 5);
  assert.equal(state.slots[0].booked_by, 'Анна Тестова');
  assert.equal(state.slots[0].booked_at, '2026-06-16T06:00:00.000Z');
  assert.equal(state.lastFeeding, null);
  db.close();
});

test('HTTP: GET /api/state и 404 на неизвестный маршрут', async () => {
  const db = openDb(newDbFile());
  const server = createServer(db);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    const response = await fetch(`${base}/api/state?ignore=1`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8');

    const state = await response.json();
    assert.equal(state.date, getMoscowDate());
    assert.equal(state.slots.length, 5);
    assert.deepEqual(
      state.slots.map((slot) => slot.slot_time),
      SLOT_TIMES
    );
    assert.ok(state.slots.every((slot) => slot.booked_by === null));
    assert.equal(state.lastFeeding, null);

    const missing = await fetch(`${base}/api/unknown`);
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { error: 'Не найдено' });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});
