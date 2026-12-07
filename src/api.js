// Shared API handlers for both local Node server (src/server.js) and Vercel Functions (api/*).
// Supports Hybrid auth: server env credentials by default, or per-request BYOK via
// X-WCL-Client-Id / X-WCL-Client-Secret headers (never logged or persisted).

import { createClient, WclError } from './wcl.js';

export function sendJson(res, status, body, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(JSON.stringify(body));
}

export function extractByokCredentials(headers = {}) {
  const id = String(headers['x-wcl-client-id'] ?? '').trim();
  const secret = String(headers['x-wcl-client-secret'] ?? '').trim();
  if (!id && !secret) return null;
  if (!id || !secret) {
    throw new WclError('Provide both WCL Client ID and Client Secret.', 400);
  }
  return { clientId: id, clientSecret: secret };
}

const DEFAULT_REFRESH_COOLDOWN_MS = 10 * 60 * 1000; // 10 minutes

export function createApiHandlers({
  cache,
  env = process.env,
  createClientImpl = createClient,
  refreshCooldownMs = Number(env.REFRESH_COOLDOWN_MS ?? DEFAULT_REFRESH_COOLDOWN_MS),
} = {}) {
  let defaultClient = null;

  function resolveClient(headers) {
    const byok = extractByokCredentials(headers);
    if (byok) {
      // Stateless per-request client — never stored or shared across users.
      return {
        client: createClientImpl({ clientId: byok.clientId, clientSecret: byok.clientSecret, cache }),
        usingByok: true,
      };
    }
    defaultClient ??= createClientImpl({
      clientId: env.WCL_CLIENT_ID,
      clientSecret: env.WCL_CLIENT_SECRET,
      cache,
    });
    return { client: defaultClient, usingByok: false };
  }

  async function handleCv(req, res, searchParams) {
    if (req.method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed' });
    try {
      const p = Object.fromEntries(searchParams);
      const opts = { name: p.name, realm: p.realm, region: p.region, details: p.details !== '0' };
      const key = `cv:${opts.name ?? ''}:${opts.realm ?? ''}:${opts.region ?? ''}:${opts.details ? 1 : 0}`.toLowerCase();
      let refresh = p.refresh === '1';

      // Validate BYOK headers up front even on cache hit so users get immediate feedback.
      const byok = extractByokCredentials(req.headers);

      // Protect the shared server WCL quota from rapid refresh spam (BYOK bypasses cooldown).
      let refreshCooldownRemainingSec = 0;
      if (refresh && !byok && refreshCooldownMs > 0) {
        const hit = await cache.get(key);
        const ageMs = hit?.at ? Date.now() - hit.at : Infinity;
        if (hit && ageMs < refreshCooldownMs) {
          refresh = false;
          refreshCooldownRemainingSec = Math.ceil((refreshCooldownMs - ageMs) / 1000);
        }
      }

      let { value, cached, cachedAt } = await cache.getOrFetch(
        key,
        () => resolveClient(req.headers).client.getRaidingCV(opts),
        { refresh },
      );

      // Backfill Raider.IO M+ specs/ranks, current guild & CE world rank / HoF on older cached CVs.
      const needsRio = cached && (
        !('guild' in (value.character ?? {})) ||
        value.mythicPlus?.some((m) => !('spec' in m) || !m.specRanksChecked) ||
        value.tiers?.some((t) => t.cuttingEdge && !t.ceRankChecked)
      );
      if (needsRio) {
        value = await resolveClient(req.headers).client.enrichWithRaiderIo(value);
        await cache.set(key, value);
      }

      return sendJson(res, 200, {
        ...value,
        cached,
        cachedAt,
        usingByok: Boolean(byok),
        ...(refreshCooldownRemainingSec > 0 ? { refreshCooldownRemainingSec } : {}),
      });
    } catch (err) {
      const status = err instanceof WclError ? err.status : 500;
      if (status >= 500) console.error(err);
      return sendJson(res, status, { error: err.message });
    }
  }

  async function handleZones(req, res, searchParams) {
    if (req.method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed' });
    try {
      const refresh = searchParams.get('refresh') === '1';
      extractByokCredentials(req.headers);
      const { value } = await cache.getOrFetch(
        'zones',
        () => resolveClient(req.headers).client.getRaidZones(),
        { refresh },
      );
      return sendJson(res, 200, value);
    } catch (err) {
      const status = err instanceof WclError ? err.status : 500;
      if (status >= 500) console.error(err);
      return sendJson(res, status, { error: err.message });
    }
  }

  return { handleCv, handleZones };
}
