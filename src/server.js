import { readFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bookSlot, ensureTodaySlots, getState, openDb } from './db.js';

const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8' };
const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));
const BODY_LIMIT = 16 * 1024;

const STATIC_ROUTES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
};

function sendJson(res, status, payload) {
  res.writeHead(status, JSON_HEADERS);
  res.end(JSON.stringify(payload));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > BODY_LIMIT) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) {
        reject({ status: 413, error: 'Слишком большой запрос' });
        return;
      }
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', () => reject({ status: 400, error: 'Некорректный JSON' }));
  });
}

export function createServer(db) {
  return http.createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');

    if (req.method === 'GET' && pathname === '/api/state') {
      sendJson(res, 200, getState(db));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/slots/book') {
      let raw;
      try {
        raw = await readBody(req);
      } catch (error) {
        sendJson(res, error.status, { error: error.error });
        return;
      }

      let body;
      try {
        body = JSON.parse(raw);
      } catch {
        body = null;
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        sendJson(res, 400, { error: 'Некорректный JSON' });
        return;
      }

      const result = bookSlot(db, {
        slotTime: body.slotTime,
        employeeName: body.employeeName,
      });
      if (result.status === 409) {
        sendJson(res, 409, { error: result.error, state: result.state });
      } else if (result.status === 200) {
        sendJson(res, 200, result.state);
      } else {
        sendJson(res, result.status, { error: result.error });
      }
      return;
    }

    if (req.method === 'GET' && STATIC_ROUTES[pathname]) {
      const [file, contentType] = STATIC_ROUTES[pathname];
      let content;
      try {
        content = readFileSync(path.join(PUBLIC_DIR, file));
      } catch {
        sendJson(res, 404, { error: 'Не найдено' });
        return;
      }
      res.writeHead(200, { 'Content-Type': contentType });
      res.end(content);
      return;
    }

    sendJson(res, 404, { error: 'Не найдено' });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const db = openDb();
  ensureTodaySlots(db);
  const server = createServer(db);
  const port = Number(process.env.PORT) || 3000;

  server.listen(port, () => {
    console.log(`Сервер слушает http://localhost:${server.address().port}`);
  });

  const shutdown = () => {
    server.close(() => {
      db.close();
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
