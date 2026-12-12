import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { getMoscowDate, getState, openDb } from '../src/db.js';
import { createServer } from '../src/server.js';

const dir = mkdtempSync(path.join(os.tmpdir(), 'boris-stage3-'));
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

function feed(base, body, rawBody) {
  return fetch(`${base}/api/feedings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: rawBody ?? JSON.stringify(body),
  });
}

function countFeedings(db) {
  return db.prepare('SELECT COUNT(*) AS n FROM feedings').get().n;
}

test('пустое состояние: lastFeeding null и карточка кормления в HTML', async () => {
  const db = openDb(':memory:');
  const { server, base } = await startServer(db);

  try {
    const state = await (await fetch(`${base}/api/state`)).json();
    assert.equal(state.lastFeeding, null);

    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.ok(html.includes('Последнее кормление'));
    assert.ok(html.includes('id="feeding-form"'));
    assert.ok(html.includes('id="feeding-info"'));
  } finally {
    await stopServer(server);
    db.close();
  }
});

test('успешная отметка: ФИО с пробелами, ISO fed_at и обновление /api/state', async () => {
  const db = openDb(':memory:');
  const { server, base } = await startServer(db);

  try {
    const response = await feed(base, { employeeName: '  Илья Примеров  ' });
    assert.equal(response.status, 201);
    const state = await response.json();
    assert.equal(state.date, getMoscowDate());
    assert.equal(state.lastFeeding.employee_name, 'Илья Примеров');
    assert.match(state.lastFeeding.fed_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

    const stored = await (await fetch(`${base}/api/state`)).json();
    assert.equal(stored.lastFeeding.employee_name, 'Илья Примеров');
    assert.equal(stored.lastFeeding.fed_at, state.lastFeeding.fed_at);
  } finally {
    await stopServer(server);
    db.close();
  }
});

test('отказ 400: пустое ФИО, длинное ФИО и невалидный JSON не пишут в feedings', async () => {
  const db = openDb(':memory:');
  const { server, base } = await startServer(db);

  try {
    for (const employeeName of ['', '   ']) {
      const response = await feed(base, { employeeName });
      assert.equal(response.status, 400);
      assert.deepEqual(await response.json(), { error: 'Введите ФИО' });
    }

    const longName = await feed(base, { employeeName: 'А'.repeat(121) });
    assert.equal(longName.status, 400);
    assert.deepEqual(await longName.json(), { error: 'ФИО слишком длинное (до 120 символов)' });

    for (const rawBody of ['{', 'null', '[]']) {
      const invalid = await feed(base, null, rawBody);
      assert.equal(invalid.status, 400);
      assert.deepEqual(await invalid.json(), { error: 'Некорректный JSON' });
    }

    assert.equal(countFeedings(db), 0);
    assert.equal((await (await fetch(`${base}/api/state`)).json()).lastFeeding, null);
  } finally {
    await stopServer(server);
    db.close();
  }
});

test('несколько отметок: lastFeeding - именно последняя запись', async () => {
  const db = openDb(':memory:');
  const { server, base } = await startServer(db);

  try {
    for (const employeeName of ['Анна Тестова', 'Илья Примеров', 'Пётр Синтетиков']) {
      const response = await feed(base, { employeeName });
      assert.equal(response.status, 201);
    }

    const state = await (await fetch(`${base}/api/state`)).json();
    assert.equal(state.lastFeeding.employee_name, 'Пётр Синтетиков');
    assert.equal(countFeedings(db), 3);
  } finally {
    await stopServer(server);
    db.close();
  }
});

test('последнее кормление сохраняется после повторного открытия файла БД', async () => {
  const dbPath = newDbFile();
  let db = openDb(dbPath);
  const { server, base } = await startServer(db);

  const response = await feed(base, { employeeName: 'Илья Примеров' });
  assert.equal(response.status, 201);
  const fedAt = (await response.json()).lastFeeding.fed_at;
  await stopServer(server);
  db.close();

  db = openDb(dbPath);
  const state = getState(db, getMoscowDate());
  assert.equal(state.lastFeeding.employee_name, 'Илья Примеров');
  assert.equal(state.lastFeeding.fed_at, fedAt);
  db.close();
});
