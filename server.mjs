import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import { handle } from './app.mjs';

// Some sites connect slower than Node's 250ms happy-eyeballs default.
setDefaultAutoSelectFamilyAttemptTimeout(3000);

const PORT = Number(process.env.PORT) || 4791;
const HOST = process.env.HOST || '127.0.0.1';
const page = new URL('./index.html', import.meta.url);

function origin(req) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/$/, '');
  const proto = req.headers['x-forwarded-proto']?.split(',')[0] || 'http';
  return `${proto}://${req.headers['x-forwarded-host'] || req.headers.host}`;
}

createServer(async (req, res) => {
  const o = origin(req);
  const response = await handle(new Request(new URL(req.url, o)), { page: await readFile(page, 'utf8'), origin: o, env: process.env });
  res.writeHead(response.status, Object.fromEntries(response.headers)).end(Buffer.from(await response.arrayBuffer()));
}).listen(PORT, HOST, () => console.log(`SEO sniffer on http://${HOST}:${PORT}`));
