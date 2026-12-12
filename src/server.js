import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureTodaySlots, getState, openDb } from './db.js';

const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8' };

export function createServer(db) {
  return http.createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');

    if (req.method === 'GET' && pathname === '/api/state') {
      res.writeHead(200, JSON_HEADERS);
      res.end(JSON.stringify(getState(db)));
      return;
    }

    res.writeHead(404, JSON_HEADERS);
    res.end(JSON.stringify({ error: 'Не найдено' }));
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
