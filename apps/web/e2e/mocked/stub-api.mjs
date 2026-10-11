// Minimal API double for the mocked e2e suite (`playwright.mocked.config.ts`).
//
// The dashboard layout resolves the session on the Next.js server
// (`requireSession()` -> GET /api/v1/me, then GET /api/v1/setup/status), and a
// server-side request never passes through the browser, so `page.route` cannot
// answer it. This process answers just those two calls; every call the browser
// itself makes is mocked per test with `page.route` (see `fixtures.ts`).
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';

const port = Number(process.env.MOCKED_API_PORT ?? 4107);
const me = readFileSync(new URL('./me.json', import.meta.url), 'utf8');

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(body);
}

createServer((req, res) => {
  const { pathname } = new URL(req.url ?? '/', 'http://stub.invalid');
  if (pathname === '/api/v1/me') return sendJson(res, 200, me);
  if (pathname === '/api/v1/setup/status') {
    return sendJson(res, 200, JSON.stringify({ setup_completed: true }));
  }
  return sendJson(res, 404, JSON.stringify({ error: 'not_mocked', path: pathname }));
}).listen(port, '127.0.0.1');
