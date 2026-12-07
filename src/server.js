import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDefaultCache } from './cache.js';
import { createApiHandlers, sendJson } from './api.js';

const PORT = Number(process.env.PORT) || 3000;
const ROOT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const cache = createDefaultCache({ dir: path.join(ROOT_DIR, '.cache') });
const api = createApiHandlers({ cache });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
};

async function serveStatic(res, pathname) {
  const file = path.normalize(path.join(PUBLIC_DIR, pathname === '/' ? 'index.html' : pathname));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return sendJson(res, 403, { error: 'Forbidden' });
  try {
    const content = await readFile(file);
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(content);
  } catch {
    sendJson(res, 404, { error: 'Not found' });
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname === '/api/cv') return api.handleCv(req, res, url.searchParams);
  if (url.pathname === '/api/zones') return api.handleZones(req, res, url.searchParams);
  if (req.method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed' });
  return serveStatic(res, url.pathname);
});

server.listen(PORT, () => {
  console.log(`Raid[in] running at http://localhost:${PORT}`);
  if (!process.env.WCL_CLIENT_ID) console.warn('Warning: WCL_CLIENT_ID is not set (users can still supply their own key via [ WCL KEY ])');
});
