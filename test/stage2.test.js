import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { SLOT_TIMES, getMoscowDate, getState, openDb } from '../src/db.js';
import { createServer } from '../src/server.js';

const dir = mkdtempSync(path.join(os.tmpdir(), 'boris-stage2-'));
let fileCount = 0;
const newDbFile = () => path.join(dir, `test-${++fileCount}.sqlite`);

after(() => rmSync(dir, { recursive: true, force: true }));

async function startServer(db) {
  const server = createServer(db);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

async function stopServer(server) {
  await new Promise((resolve) => server.close(resolve));
}

function book(base, body, rawBody) {
  return fetch(`${base}/api/slots/book`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: rawBody ?? JSON.stringify(body),
  });
}

function findSlot(state, slotTime) {
  return state.slots.find((slot) => slot.slot_time === slotTime);
}

test('статические файлы: страница, стили и скрипт с типами содержимого', async () => {
  const db = openDb(':memory:');
  const { server, base } = await startServer(db);

  try {
    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('content-type'), 'text/html; charset=utf-8');
    const html = await page.text();
    assert.ok(html.includes('Кто выгуливает Бориса'));
    assert.ok(html.includes('id="current-date"'));
    assert.ok(html.includes('id="slots"'));

    const styles = await fetch(`${base}/styles.css`);
    assert.equal(styles.status, 200);
    assert.equal(styles.headers.get('content-type'), 'text/css; charset=utf-8');
    assert.ok((await styles.text()).includes('#faf8f5'));

    const script = await fetch(`${base}/app.js`);
    assert.equal(script.status, 200);
    assert.equal(script.headers.get('content-type'), 'text/javascript; charset=utf-8');
    assert.ok((await script.text()).includes('/api/slots/book'));
  } finally {
    await stopServer(server);
    db.close();
  }
});

test('успешная запись: ФИО с пробелами, booked_at и обновление /api/state', async () => {
  const db = openDb(':memory:');
  const { server, base } = await startServer(db);

  try {
    const response = await book(base, { slotTime: '09:00', employeeName: '  Анна Тестова  ' });
    assert.equal(response.status, 200);
    const state = await response.json();
    assert.equal(state.date, getMoscowDate());
    assert.equal(state.slots.length, SLOT_TIMES.length);

    const slot = findSlot(state, '09:00');
    assert.equal(slot.booked_by, 'Анна Тестова');
    assert.match(slot.booked_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

    const updated = await (await fetch(`${base}/api/state`)).json();
    assert.equal(findSlot(updated, '09:00').booked_by, 'Анна Тестова');
    assert.equal(findSlot(updated, '09:00').booked_at, slot.booked_at);
  } finally {
    await stopServer(server);
    db.close();
  }
});

test('отказ 400: пустое ФИО, неизвестный слот, длинное ФИО и невалидный JSON', async () => {
  const db = openDb(':memory:');
  const { server, base } = await startServer(db);

  try {
    for (const employeeName of ['', '   ']) {
      const response = await book(base, { slotTime: '09:00', employeeName });
      assert.equal(response.status, 400);
      assert.deepEqual(await response.json(), { error: 'Введите ФИО' });
    }

    const unknown = await book(base, { slotTime: '10:00', employeeName: 'Анна Тестова' });
    assert.equal(unknown.status, 400);
    assert.deepEqual(await unknown.json(), { error: 'Некорректный слот прогулки' });

    const longName = await book(base, { slotTime: '09:00', employeeName: 'А'.repeat(121) });
    assert.equal(longName.status, 400);
    assert.deepEqual(await longName.json(), { error: 'ФИО слишком длинное (до 120 символов)' });

    for (const rawBody of ['{', 'null', '[]']) {
      const invalid = await book(base, null, rawBody);
      assert.equal(invalid.status, 400);
      assert.deepEqual(await invalid.json(), { error: 'Некорректный JSON' });
    }

    const state = await (await fetch(`${base}/api/state`)).json();
    assert.ok(state.slots.every((slot) => slot.booked_by === null));
  } finally {
    await stopServer(server);
    db.close();
  }
});

test('409 Conflict: повторная запись не перезаписывает ФИО и booked_at', async () => {
  const db = openDb(':memory:');
  const { server, base } = await startServer(db);

  try {
    const first = await book(base, { slotTime: '11:00', employeeName: 'Анна Тестова' });
    assert.equal(first.status, 200);
    const bookedAt = findSlot(await first.json(), '11:00').booked_at;

    const second = await book(base, { slotTime: '11:00', employeeName: 'Илья Примеров' });
    assert.equal(second.status, 409);
    const payload = await second.json();
    assert.ok(payload.error.includes('11:00'));
    assert.ok(payload.error.includes('Анна Тестова'));
    assert.equal(findSlot(payload.state, '11:00').booked_by, 'Анна Тестова');
    assert.equal(findSlot(payload.state, '11:00').booked_at, bookedAt);

    const stored = await (await fetch(`${base}/api/state`)).json();
    assert.equal(findSlot(stored, '11:00').booked_by, 'Анна Тестова');
    assert.equal(findSlot(stored, '11:00').booked_at, bookedAt);
  } finally {
    await stopServer(server);
    db.close();
  }
});

test('конкурентная запись: ровно один 200 и один 409, в БД победитель', async () => {
  const db = openDb(':memory:');
  const { server, base } = await startServer(db);

  try {
    const names = ['Анна Тестова', 'Илья Примеров'];
    const responses = await Promise.all(
      names.map((employeeName) => book(base, { slotTime: '13:00', employeeName }))
    );
    assert.deepEqual(
      responses.map((response) => response.status).sort(),
      [200, 409]
    );

    const winnerIndex = responses.findIndex((response) => response.status === 200);
    const state = await (await fetch(`${base}/api/state`)).json();
    assert.equal(findSlot(state, '13:00').booked_by, names[winnerIndex]);
  } finally {
    await stopServer(server);
    db.close();
  }
});

test('запись сохраняется после закрытия и повторного открытия файла БД', async () => {
  const dbPath = newDbFile();
  let db = openDb(dbPath);
  const { server, base } = await startServer(db);

  const response = await book(base, { slotTime: '15:00', employeeName: 'Анна Тестова' });
  assert.equal(response.status, 200);
  const bookedAt = findSlot(await response.json(), '15:00').booked_at;
  await stopServer(server);
  db.close();

  db = openDb(dbPath);
  const state = getState(db, getMoscowDate());
  assert.equal(findSlot(state, '15:00').booked_by, 'Анна Тестова');
  assert.equal(findSlot(state, '15:00').booked_at, bookedAt);
  db.close();
});

test('XSS: спецсимволы хранятся как текст, app.js без HTML-вставок', async () => {
  const payload = '<img src=x onerror=alert(1)>';
  const db = openDb(':memory:');
  const { server, base } = await startServer(db);

  try {
    const response = await book(base, { slotTime: '17:00', employeeName: payload });
    assert.equal(response.status, 200);
    assert.equal(findSlot(await response.json(), '17:00').booked_by, payload);

    const stored = getState(db);
    assert.equal(findSlot(stored, '17:00').booked_by, payload);

    const appSource = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
    assert.ok(!appSource.includes('innerHTML'));
    assert.ok(!appSource.includes('outerHTML'));
    assert.ok(!appSource.includes('insertAdjacentHTML'));
  } finally {
    await stopServer(server);
    db.close();
  }
});
