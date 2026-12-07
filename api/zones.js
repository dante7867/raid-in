import { createDefaultCache } from '../src/cache.js';
import { createApiHandlers } from '../src/api.js';

const cache = createDefaultCache({ dir: '/tmp/raid-in-cache' });
const { handleZones } = createApiHandlers({ cache });

export default async function handler(req, res) {
  const url = new URL(req.url, `https://${req.headers.host || 'localhost'}`);
  return handleZones(req, res, url.searchParams);
}
