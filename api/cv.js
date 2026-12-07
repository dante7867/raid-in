import { createDefaultCache } from '../src/cache.js';
import { createApiHandlers } from '../src/api.js';

const cache = createDefaultCache({ dir: '/tmp/raid-in-cache' });
const { handleCv } = createApiHandlers({ cache });

export default async function handler(req, res) {
  const url = new URL(req.url, `https://${req.headers.host || 'localhost'}`);
  return handleCv(req, res, url.searchParams);
}
