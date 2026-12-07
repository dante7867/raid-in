import {
  className, classColor, fmtSpec, specIconUrl, fmtDate, fmtPct, fmtScore, fmtTopPct, fmtDuration,
  groupByExpansion, PROFILE_FIELDS, hasProfile, toMarkdown, toDiscord, buildWrGraph, buildPerfGraph,
} from './cv-format.js';
import { combineCVs, charKey, charSpec, parseCharSpec } from './cv-combine.js';
import { createWrappedPlayer, renderWrappedGif } from './wrapped.js';

// Characters shown when the page is opened for the first time (no saved list, no ?c= in the URL).
const DEFAULT_CHARACTERS = [
  { name: 'Dâñtê', realm: 'Ragnaros', region: 'EU' },
  { name: 'Dáñté', realm: 'Ragnaros', region: 'EU' },
];
const STORAGE_KEY = 'raidin.characters';
const PROFILE_KEY = 'raidin.profile';
const BYOK_KEY = 'raidin.wclKey';

function loadByok() {
  for (const store of [sessionStorage, localStorage]) {
    try {
      const raw = JSON.parse(store.getItem(BYOK_KEY));
      if (raw?.clientId && raw?.clientSecret) {
        return { clientId: raw.clientId, clientSecret: raw.clientSecret, remember: store === localStorage };
      }
    } catch { /* ignore */ }
  }
  return null;
}

let byok = loadByok();

function byokHeaders() {
  return byok ? { 'X-WCL-Client-Id': byok.clientId, 'X-WCL-Client-Secret': byok.clientSecret } : {};
}

function updateWclKeyBtn() {
  const btn = $('#wclKeyBtn');
  if (!btn) return;
  btn.textContent = byok ? 'WCL Key ✓' : 'WCL Key';
  btn.classList.toggle('key-active', Boolean(byok));
}

function loadProfile() {
  try {
    return JSON.parse(localStorage.getItem(PROFILE_KEY)) || {};
  } catch {
    return {};
  }
}
let profile = loadProfile();

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const capName = (s) => {
  const t = String(s ?? '').trim();
  return t ? t[0].toLocaleUpperCase() + t.slice(1).toLocaleLowerCase() : '';
};
const capRealm = (s) => String(s ?? '').trim().replace(/(^|[\s-])(\S)/g, (_, sep, ch) => sep + ch.toLocaleUpperCase());
const statusEl = $('#status');

let characters = initialCharacters();
const results = new Map(); // charKey -> { status: 'loading' | 'ok' | 'error', cv?, error? }
const openTiers = new Set();
let combined = null;
let firstRender = true;
let perfCharIndex = null; // null = best across characters, 'all' = split per character, or 0..n-1
let perfOnlyCE = false;
let perfShowBest = true;
let perfShowMed = true;
let showTableWR = true;
let showCharBestAvg = true;
let showCharMedAvg = true;
let showWrGraph = true;
let showPerfGraph = true;
let showMplusSpecs = true;
let showAllMplusSpecs = false;
let mplusClassBestOnly = true;
const hiddenMplusChars = new Set(); // character indices toggled off in M+ spec ranks table
const closedCards = new Set(); // tracks user-folded overview cards ('glance', 'mplus', 'wrGraph', 'perfGraph')

function initialCharacters() {
  const params = new URLSearchParams(location.search);
  const fromUrl = params.getAll('c').map(parseCharSpec).filter(Boolean);
  if (fromUrl.length) return fromUrl;
  if (params.get('name') && params.get('realm')) {
    return [{ name: params.get('name'), realm: params.get('realm'), region: (params.get('region') || 'EU').toUpperCase() }];
  }
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (Array.isArray(saved) && saved.length) return saved;
  } catch { /* ignore */ }
  return [...DEFAULT_CHARACTERS];
}

function saveCharacters() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(characters));
  const params = new URLSearchParams();
  for (const c of characters) params.append('c', charSpec(c));
  history.replaceState(null, '', characters.length ? '?' + params : location.pathname);
}

function parseClass(p) {
  if (p == null) return '';
  if (p >= 100) return 'p-gold'; if (p >= 99) return 'p-pink'; if (p >= 95) return 'p-orange';
  if (p >= 75) return 'p-purple'; if (p >= 50) return 'p-blue'; if (p >= 25) return 'p-green';
  return 'p-grey';
}

// ---------------------------------------------------------------------------
// Data loading
// ---------------------------------------------------------------------------

async function loadCharacter(c, { refresh = false } = {}) {
  const key = charKey(c);
  results.set(key, { status: 'loading' });
  renderCharList();
  updateStatus();
  try {
    const params = new URLSearchParams({ name: c.name, realm: c.realm, region: c.region });
    if (refresh) params.set('refresh', '1');
    const res = await fetch('/api/cv?' + params, { headers: byokHeaders() });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
    const entry = characters.find((x) => charKey(x) === key);
    if (!entry) return; // removed meanwhile
    if (body.character?.name) entry.name = body.character.name;
    if (body.character?.server) entry.realm = body.character.server;
    saveCharacters();
    results.set(key, { status: 'ok', cv: body });
  } catch (e) {
    results.set(key, { status: 'error', error: e.message });
  }
  renderAll();
}

function loadAll(opts) {
  return Promise.all(characters.map((c) => loadCharacter(c, opts)));
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function renderCharList() {
  const canDrag = characters.length > 1;
  $('#charList').innerHTML = characters.map((c, i) => {
    const r = results.get(charKey(c)) ?? {};
    const ch = r.cv?.character;
    const color = ch ? classColor(ch.classID) : 'inherit';
    const info = r.status === 'loading' ? '<span class="muted">loading…</span>'
      : r.status === 'error' ? `<span class="error" title="${esc(r.error)}">⚠ ${esc(r.error)}</span>`
      : ch ? `<span class="muted">${esc(className(ch.classID))} · ${r.cv.summary.mythicBossesKilled} bosses · ${r.cv.summary.cuttingEdges}× CE</span>`
      : '';
    return `
      <li class="chip${canDrag ? ' draggable' : ''}" draggable="${canDrag}" data-index="${i}"${canDrag ? ' title="Drag to reorder"' : ''}>
        ${canDrag ? '<span class="drag-handle" aria-hidden="true">⋮⋮</span>' : ''}
        <strong style="color:${color}">${esc(ch?.name ?? capName(c.name))}</strong>
        <span class="muted">${esc(ch?.server ?? capRealm(c.realm))}-${esc(c.region)}</span>
        ${info}
        <button type="button" class="icon" data-refresh="${i}" title="Refresh this character from API">↻</button>
        <button type="button" class="icon" data-remove="${i}" title="Remove">×</button>
      </li>`;
  }).join('') || '<li class="muted">No characters yet — add one below.</li>';
}

function updateStatus() {
  const all = characters.map((c) => results.get(charKey(c)));
  const loading = all.filter((r) => r?.status === 'loading').length;
  if (loading) {
    statusEl.textContent = `Loading CV for ${loading} character(s)…`;
    return;
  }
  const ok = all.filter((r) => r?.status === 'ok').map((r) => r.cv);
  if (!ok.length) {
    const hasQuotaErr = all.some((r) => r?.status === 'error' && /rate limit|WCL_CLIENT_ID|429/i.test(r.error ?? ''));
    statusEl.textContent = hasQuotaErr
      ? 'WCL quota/key error — click [ WCL KEY ] to use your own free Warcraft Logs API key.'
      : '';
    return;
  }
  const allCached = ok.every((cv) => cv.cached);
  const oldestAt = Math.min(...ok.map((cv) => cv.cachedAt || cv.generatedAt || Date.now()));
  const when = new Date(oldestAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  if (allCached) {
    const waitSec = Math.max(0, ...ok.map((cv) => cv.refreshCooldownRemainingSec || 0));
    if (waitSec > 0) {
      const mins = Math.max(1, Math.ceil(waitSec / 60));
      statusEl.textContent = `Recently refreshed (${when}) — next shared refresh in ~${mins} min (or use [ WCL KEY ] for instant refresh).`;
      return;
    }
    statusEl.textContent = `Loaded from cache (${when}) — 0 API points used. Click [ REFRESH ALL ] or ↻ to fetch latest.`;
    return;
  }
  const rl = ok.map((cv) => cv.rateLimit).filter(Boolean).sort((a, b) => b.pointsSpentThisHour - a.pointsSpentThisHour)[0];
  statusEl.textContent = rl
    ? `Fetched fresh data · API points: ${Math.round(rl.pointsSpentThisHour)} / ${rl.limitPerHour} this hour (saved to cache)`
    : 'Fetched fresh data (saved to cache)';
}

function renderAll() {
  renderCharList();
  updateStatus();
  const cvs = characters.map((c) => results.get(charKey(c))).filter((r) => r?.status === 'ok').map((r) => r.cv);
  combined = cvs.length ? combineCVs(cvs) : null;
  if (combined && firstRender && combined.tiers[0]) {
    openTiers.add(combined.tiers[0].zoneID); // newest tier open by default
    firstRender = false;
  }
  renderOverview();
  renderTiers();
}

function renderProfileCard() {
  if (!hasProfile(profile)) return '';
  const items = PROFILE_FIELDS
    .map(([k, label]) => [k, label, String(profile[k] ?? '').trim()])
    .filter(([, , v]) => v)
    .map(([k, label, v]) => {
      const val = k === 'links' && /^https?:\/\//i.test(v)
        ? `<a target="_blank" rel="noopener" href="${esc(v)}">${esc(v)} ↗</a>`
        : esc(v);
      return `<div><dt>${esc(label)}</dt><dd>${val}</dd></div>`;
    })
    .join('');
  return `<section class="card"><h3>Applicant info</h3><dl class="profile-dl">${items}</dl></section>`;
}

function renderOverview() {
  if (!combined) return ($('#overview').innerHTML = '');
  const { characters: chars, summary: s } = combined;
  $('#overview').innerHTML = `
    <section class="card">
      <div class="cv-head">
        <div>
          <h2>${chars.map((c) => `<span style="color:${classColor(c.classID)}">${esc(c.name)}</span>`).join(' <span class="muted">&amp;</span> ')}</h2>
          <p class="muted">Mythic raiding CV · ${s.expansions.map(esc).join(' · ')}</p>
          ${s.firstKillAt ? `<p class="muted small">First logged Mythic kill ${fmtDate(s.firstKillAt)} · latest ${fmtDate(s.lastKillAt)}</p>` : ''}
        </div>
        <dl class="stats">
          <div><dt>Mythic bosses</dt><dd>${s.mythicBossesKilled}</dd></div>
          <div><dt>Raid tiers</dt><dd>${s.raidTiers}</dd></div>
          <div><dt>Cutting Edge</dt><dd class="ce-text">${s.cuttingEdges}</dd></div>
          ${s.hallOfFames > 0 ? `<div><dt>Hall of Fame</dt><dd class="hof-text">${s.hallOfFames}</dd></div>` : ''}
          ${s.bestWorldRank != null ? `<div class="wr-best-only"><dt>Best WR</dt><dd class="${s.bestWorldRank <= 200 ? 'hof-text' : 'ce-text'}">#${s.bestWorldRank}</dd></div>` : ''}
          <div><dt>Total kills</dt><dd>${s.totalKills}</dd></div>
          ${s.bestMplusScore != null ? `<div><dt>Best M+</dt><dd class="${parseClass(s.bestMplusTopPercent != null ? 100 - s.bestMplusTopPercent : null)}">${fmtScore(s.bestMplusScore)}</dd>${s.bestMplusTopPercent != null ? `<div class="small muted">${fmtTopPct(s.bestMplusTopPercent)}</div>` : ''}</div>` : ''}
        </dl>
      </div>
    </section>

    ${renderProfileCard()}

    <section class="card">
      <div class="card-head">
        <h3>Characters</h3>
        <div class="card-controls no-print">
          <label class="inline" title="Average of best parses across all killed bosses"><input type="checkbox" data-local-toggle="charBestAvg" ${showCharBestAvg ? 'checked' : ''} /> Σ Best avg</label>
          <label class="inline" title="Average of median parses across all killed bosses"><input type="checkbox" data-local-toggle="charMedAvg" ${showCharMedAvg ? 'checked' : ''} /> Σ Med avg</label>
        </div>
      </div>
      <div class="table-wrap">
      <table>
        <thead><tr><th>Character</th><th>Class</th><th>Guild</th><th>Realm</th><th>Tiers</th><th>Bosses</th><th>CE</th><th>Kills</th><th class="char-best-avg-only" title="Average of best parses across all killed bosses">Σ Best avg</th><th class="char-med-avg-only" title="Average of median parses across all killed bosses">Σ Med avg</th></tr></thead>
        <tbody>${chars.map((c) => `
          <tr>
            <td><strong style="color:${classColor(c.classID)}">${esc(c.name)}</strong>
              <a class="small muted" target="_blank" rel="noopener" href="${c.url}">[WCL ↗]</a>
              ${c.raiderIoUrl ? `<a class="small muted" target="_blank" rel="noopener" href="${c.raiderIoUrl}">[RIO ↗]</a>` : ''}
              ${c.hidden ? '<span class="warn small">(hidden)</span>' : ''}</td>
            <td>${esc(className(c.classID))}</td>
            <td class="muted">${c.guild ? `&lt;${esc(c.guild)}&gt;` : '—'}</td>
            <td>${esc(c.server)}-${esc(c.region)}</td>
            <td>${c.summary.raidTiers}</td>
            <td>${c.summary.mythicBossesKilled}</td>
            <td class="ce-text">${c.summary.cuttingEdges}</td>
            <td>${c.stats?.totalKills ?? 0}</td>
            <td class="char-best-avg-only ${parseClass(c.stats?.bestAvg)}">${c.stats?.bestAvg != null ? `<strong>${fmtPct(c.stats.bestAvg)}%</strong>` : '<span class="muted">—</span>'}</td>
            <td class="char-med-avg-only ${parseClass(c.stats?.medianAvg)}">${c.stats?.medianAvg != null ? `<strong>${fmtPct(c.stats.medianAvg)}%</strong>` : '<span class="muted">—</span>'}</td>
          </tr>`).join('')}
        </tbody>
      </table>
      </div>
    </section>

    <details class="card fold-card" data-card="glance" ${closedCards.has('glance') ? '' : 'open'}>
      <summary class="graph-head">
        <h3>All tiers at a glance</h3>
        <div class="card-controls no-print" onclick="event.stopPropagation()">
          <label class="inline"><input type="checkbox" data-local-toggle="tableWR" ${showTableWR ? 'checked' : ''} /> WR each tier</label>
        </div>
      </summary>
      <div class="table-wrap">
      <table class="glance">
        <thead><tr><th>Raid</th><th>Expansion</th><th>Best</th>${chars.map((c) => `<th style="color:${classColor(c.classID)}">${esc(c.name)}</th>`).join('')}</tr></thead>
        <tbody>${combined.tiers.map((t) => `
          <tr>
            <td><a href="#tier-${t.zoneID}" data-open="${t.zoneID}">${esc(t.name)}</a></td>
            <td class="muted">${esc(t.expansion)}</td>
            <td>${progressCell(t.progress, t)}</td>
            ${t.perChar.map((pc, i) => `<td>${pc ? progressCell(pc.progress, pc, chars[i].classID, pc.specs?.[0]) : `<span class="muted">0/${t.progress.total}</span>`}</td>`).join('')}
          </tr>`).join('')}
        </tbody>
      </table>
      </div>
    </details>

    ${(() => {
      const graphVisControl = (key, shown) => `<span class="card-vis-wrap no-print">${
        shown
          ? `<button type="button" class="secondary card-vis-btn" data-graph-toggle="${key}" title="Hide from exports">× Hide</button>`
          : `<span class="muted small card-excluded-tag">(hidden)</span><button type="button" class="secondary card-vis-btn restore" data-graph-toggle="${key}" title="Show and include in exports">+ Show</button>`
      }</span>`;
      const g = buildWrGraph(combined.tiers);
      return g ? `
    <details class="card fold-card wr-graph-card${showWrGraph ? '' : ' card-excluded'}" data-card="wrGraph" ${closedCards.has('wrGraph') ? '' : 'open'}>
      <summary class="graph-head">
        <h3>World rank progression (season by season)</h3>
        ${graphVisControl('wrGraph', showWrGraph)}
      </summary>
      <pre class="wr-graph">${g.html}</pre>
      <p class="small muted">Higher is better · <span class="hof-text">★</span> Hall of Fame · <span class="ce-text">●</span> Cutting Edge</p>
    </details>` : '';
    })()}

    ${(() => {
      const graphVisControl = (key, shown) => `<span class="card-vis-wrap no-print">${
        shown
          ? `<button type="button" class="secondary card-vis-btn" data-graph-toggle="${key}" title="Hide from exports">× Hide</button>`
          : `<span class="muted small card-excluded-tag">(hidden)</span><button type="button" class="secondary card-vis-btn restore" data-graph-toggle="${key}" title="Show and include in exports">+ Show</button>`
      }</span>`;
      if (typeof perfCharIndex === 'number' && perfCharIndex >= chars.length) perfCharIndex = null;
      if (perfCharIndex === 'all' && chars.length <= 1) perfCharIndex = null;
      const isAll = perfCharIndex === 'all';
      const charTabs = chars.length > 1
        ? `<button type="button" class="secondary${perfCharIndex == null ? ' active' : ''}" data-perf-char="best">Best</button>
           <button type="button" class="secondary${isAll ? ' active' : ''}" data-perf-char="all">All</button>
           ${chars.map((c, i) => `<button type="button" class="secondary${perfCharIndex === i ? ' active' : ''}" data-perf-char="${i}" style="--c:${classColor(c.classID)}">${esc(c.name)}</button>`).join('')}`
        : '';
      const tabs = `<div class="perf-tabs no-print">
        ${charTabs}
        <button type="button" class="secondary${perfShowBest ? ' active' : ''}" data-perf-series="best" style="--c:var(--term)">● Best</button>
        <button type="button" class="secondary${perfShowMed ? ' active' : ''}" data-perf-series="med" style="--c:#3b82f6">◆ Med</button>
        <button type="button" class="secondary${perfOnlyCE ? ' active' : ''}" data-perf-ce="1">Only CE</button>
      </div>`;
      const legendParts = [
        perfShowBest && '<span class="wr-line">●</span> Best avg %',
        perfShowMed && '<span class="perf-med-line">◆</span> Median avg %',
      ].filter(Boolean).join(' · ');
      const perfOpts = { onlyCE: perfOnlyCE, showBest: perfShowBest, showMed: perfShowMed };

      if (isAll) {
        const blocks = chars.map((c, i) => {
          const g = buildPerfGraph(combined.tiers, { ...perfOpts, charIndex: i });
          return `
            <div class="perf-split-item">
              <div class="perf-split-head">
                <strong style="color:${classColor(c.classID)}">${esc(c.name)}</strong>
                <span class="muted small">${esc(className(c.classID))}</span>
              </div>
              ${g ? `<pre class="wr-graph">${g.html}</pre>` : '<p class="muted small">No parse averages matching this filter.</p>'}
            </div>`;
        }).join('');
        return `
    <details class="card fold-card perf-graph-card${showPerfGraph ? '' : ' card-excluded'}" data-card="perfGraph" ${closedCards.has('perfGraph') ? '' : 'open'}>
      <summary class="graph-head">
        <h3>Performance progression (tier by tier)</h3>
        ${graphVisControl('perfGraph', showPerfGraph)}
      </summary>
      ${tabs}
      <div class="perf-split-list">${blocks}</div>
      <p class="small muted">${legendParts} (per character${perfOnlyCE ? ', CE tiers only' : ''})</p>
    </details>`;
      }

      const g = buildPerfGraph(combined.tiers, { ...perfOpts, charIndex: perfCharIndex });
      const activeChar = typeof perfCharIndex === 'number' ? chars[perfCharIndex] : null;
      const who = (activeChar ? `<strong style="color:${classColor(activeChar.classID)}">${esc(activeChar.name)}</strong>` : 'best character per tier') + (perfOnlyCE ? ', CE tiers only' : '');
      return (g || chars.length > 1 || perfOnlyCE) ? `
    <details class="card fold-card perf-graph-card${showPerfGraph ? '' : ' card-excluded'}" data-card="perfGraph" ${closedCards.has('perfGraph') ? '' : 'open'}>
      <summary class="graph-head">
        <h3>Performance progression (tier by tier)</h3>
        ${graphVisControl('perfGraph', showPerfGraph)}
      </summary>
      ${tabs}
      ${g ? `<pre class="wr-graph">${g.html}</pre>` : '<p class="muted small">No parse averages matching this filter.</p>'}
      <p class="small muted">${legendParts} (${who})</p>
    </details>` : '';
    })()}

    ${combined.mythicPlus?.length ? `
    <details class="card fold-card" data-card="mplus" ${closedCards.has('mplus') ? '' : 'open'}>
      <summary><h3>Mythic+ seasons (Raider.IO)</h3></summary>
      <div class="table-wrap">
      <table class="glance">
        <thead><tr><th>Season</th><th>Expansion</th><th>Best</th>${chars.map((c) => `<th style="color:${classColor(c.classID)}">${esc(c.name)}</th>`).join('')}</tr></thead>
        <tbody>${combined.mythicPlus.map((m) => `
          <tr>
            <td><strong>${esc(m.name)}</strong></td>
            <td class="muted">${esc(m.expansion)}</td>
            <td>${mplusCell({ score: m.bestScore, color: m.bestColor, spec: m.bestSpec, specs: m.bestSpecs, topPercent: m.bestTopPercent, rankPercent: m.bestRankPercent, bracket: m.bestBracket, cutoffs: m.cutoffs }, m.bestClassID)}</td>
            ${m.perChar.map((pc, i) => `<td>${pc ? mplusCell(pc, chars[i].classID) : '<span class="muted">—</span>'}</td>`).join('')}
          </tr>`).join('')}
        </tbody>
      </table>
      </div>
    </details>` : ''}

    ${(() => {
      for (const idx of [...hiddenMplusChars]) {
        if (idx >= chars.length) hiddenMplusChars.delete(idx);
      }
      if (chars.length <= 1) mplusClassBestOnly = false;
      const fmtRank = (n) => (n != null && n > 0 ? `#${n.toLocaleString('en-US')}` : '<span class="muted">—</span>');
      let anyRanked = false;
      const rows = [];
      for (const m of combined.mythicPlus ?? []) {
        const charEntries = [];
        m.perChar.forEach((pc, ci) => {
          const rankedSpecs = (pc?.specs ?? [])
            .filter((sp) => sp.ranks?.world || sp.ranks?.region || sp.ranks?.realm)
            .sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
          if (rankedSpecs.length) {
            anyRanked = true;
            charEntries.push({ ci, c: chars[ci], rankedSpecs, topScore: rankedSpecs[0].score ?? 0 });
          }
        });
        const chosenChars = mplusClassBestOnly
          ? charEntries.sort((a, b) => b.topScore - a.topScore).slice(0, 1)
          : charEntries.filter((e) => !hiddenMplusChars.has(e.ci));
        const seasonRows = [];
        for (const { ci, c, rankedSpecs } of chosenChars) {
          rankedSpecs.forEach((sp, sIdx) => {
            seasonRows.push({ m, ci, c, sp, bestForChar: sIdx === 0 });
          });
        }
        seasonRows.sort((a, b) => (b.sp.score ?? 0) - (a.sp.score ?? 0));
        seasonRows.forEach((r, idx) => rows.push({ ...r, firstInSeason: idx === 0 }));
      }
      if (!anyRanked) return '';
      const multiChar = chars.length > 1;
      const charTabs = multiChar
        ? `<div class="perf-tabs no-print">
            <button type="button" class="secondary${mplusClassBestOnly ? ' active' : ''}" data-mplus-char="best">Best</button>
            ${chars.map((c, i) => `<button type="button" class="secondary${!mplusClassBestOnly && !hiddenMplusChars.has(i) ? ' active' : ''}" data-mplus-char="${i}" style="--c:${classColor(c.classID)}">${esc(c.name)}</button>`).join('')}
          </div>`
        : '';
      const specTabs = `<div class="perf-tabs no-print">
        <button type="button" class="secondary${!showAllMplusSpecs ? ' active' : ''}" data-mplus-spec-mode="best">Best spec</button>
        <button type="button" class="secondary${showAllMplusSpecs ? ' active' : ''}" data-mplus-spec-mode="all">All specs</button>
      </div>`;
      const activeCharCount = mplusClassBestOnly ? chars.length : chars.length - hiddenMplusChars.size;
      const showCharCol = multiChar && (mplusClassBestOnly || activeCharCount !== 1);
      return `
    <details class="card fold-card mplus-specs-card${showMplusSpecs ? '' : ' card-excluded'}" data-card="mplusSpecs" ${closedCards.has('mplusSpecs') ? '' : 'open'}>
      <summary class="graph-head">
        <h3>Mythic+ spec ranks (Raider.IO)</h3>
        <span class="card-vis-wrap no-print">${
          showMplusSpecs
            ? '<button type="button" class="secondary card-vis-btn" data-graph-toggle="mplusSpecs" title="Hide from exports">× Hide</button>'
            : '<span class="muted small card-excluded-tag">(hidden)</span><button type="button" class="secondary card-vis-btn restore" data-graph-toggle="mplusSpecs" title="Show and include in exports">+ Show</button>'
        }</span>
      </summary>
      ${charTabs}
      ${specTabs}
      ${rows.length ? `
      <div class="table-wrap">
      <table class="glance">
        <thead><tr><th>Season</th>${showCharCol ? '<th>Character</th>' : ''}<th>Spec</th><th>Score</th><th>World</th><th>Region</th><th>Realm</th></tr></thead>
        <tbody>${rows.map(({ m, c, sp, firstInSeason, bestForChar }) => {
          const pct = sp.rankPercent ?? (sp.topPercent != null ? 100 - sp.topPercent : null);
          const badge = sp.bracket ? ` <span class="badge ${parseClass(pct)}">${esc(sp.bracket)}</span>` : '';
          const scoreStyle = sp.color ? ` style="color:${esc(sp.color)}"` : '';
          return `
          <tr${bestForChar ? '' : ' class="mplus-extra-spec"'}>
            <td>${firstInSeason ? `<strong>${esc(m.name)}</strong>` : `<span class="muted">${esc(m.name)}</span>`}</td>
            ${showCharCol ? `<td style="color:${classColor(c.classID)}"><strong>${esc(c.name)}</strong></td>` : ''}
            <td>${specTag(c.classID, sp.spec)}</td>
            <td><span class="progress-label"${scoreStyle}>${fmtScore(sp.score)}</span>${badge}</td>
            <td>${fmtRank(sp.ranks?.world)}</td>
            <td>${fmtRank(sp.ranks?.region)}</td>
            <td>${fmtRank(sp.ranks?.realm)}</td>
          </tr>`;
        }).join('')}
        </tbody>
      </table>
      </div>` : `<p class="muted small">${activeCharCount === 0 ? 'Select at least one character to view spec rankings.' : 'No ranked Mythic+ seasons for the selected character(s).'}</p>`}
      <p class="small muted">Current &amp; previous season spec rankings from Raider.IO.</p>
    </details>`;
    })()}`;
  scrollGraphsToRight($('#overview'));
}

function scrollGraphsToRight(root = document) {
  for (const el of root.querySelectorAll('.wr-graph')) {
    el.scrollLeft = el.scrollWidth;
  }
}

function ceBadges(info) {
  if (!info?.cuttingEdge) return '';
  const tip = [info.ceGuild ? `<${info.ceGuild}>` : null, info.cuttingEdgeAt ? fmtDate(info.cuttingEdgeAt) : null].filter(Boolean).join(' · ');
  const wr = info.ceWorldRank ? `<span class="wr-table-only"> WR #${info.ceWorldRank}</span>` : '';
  const hof = info.ceHallOfFame ? ` <span class="badge hof" title="Hall of Fame${tip ? ' · ' + esc(tip) : ''}">HoF</span>` : '';
  return ` <span class="badge ce" title="${esc(tip)}">CE${wr}</span>${hof}`;
}

const progressCell = (p, info, classID = null, spec = null) =>
  `${classID && spec ? `${specTag(classID, spec)} ` : ''}<span class="progress-label">${p.killed}/${p.total}</span>${ceBadges(info)}`;

function formatCutoffsTip(cutoffs, specs) {
  const parts = [];
  if (specs?.length) {
    parts.push('Specs: ' + specs.map((s) => `${fmtSpec(s.spec)} ${fmtScore(s.score)}`).join(', '));
  }
  if (cutoffs) {
    const labels = [['p999', 'Top 0.1%'], ['p990', 'Top 1%'], ['p900', 'Top 10%'], ['p750', 'Top 25%'], ['p600', 'Top 40%']];
    const c = labels.filter(([k]) => cutoffs[k] != null).map(([k, l]) => `${l}: ${fmtScore(cutoffs[k])}`).join(' · ');
    if (c) parts.push(c);
  }
  return parts.join(' | ');
}

function mplusCell(m, classID = null) {
  const tip = formatCutoffsTip(m.cutoffs, m.specs);
  const pct = m.rankPercent ?? (m.topPercent != null ? 100 - m.topPercent : null);
  const badgeLabel = m.bracket ?? (m.topPercent != null ? fmtTopPct(m.topPercent) : null);
  const scoreStyle = m.color ? ` style="color:${esc(m.color)}"` : '';
  const spec = classID && m.spec ? `${specTag(classID, m.spec)} ` : '';
  return `${spec}<span class="progress-label"${scoreStyle} title="${esc(tip)}">${fmtScore(m.score)}</span>` +
    (badgeLabel ? ` <span class="badge ${parseClass(pct)}" title="${esc(tip)}">${esc(badgeLabel)}</span>` : '');
}

function asciiBar(killed, total, width = 16) {
  const filled = total ? Math.round((killed / total) * width) : 0;
  const pct = total ? Math.round((killed / total) * 100) : 0;
  return `<span class="ascii-bar">[${'█'.repeat(filled)}<span class="bar-empty">${'░'.repeat(width - filled)}</span>] ${pct}%</span>`;
}

function renderTiers() {
  if (!combined) {
    $('#browser').hidden = true;
    return;
  }
  $('#browser').hidden = false;
  const chars = combined.characters;
  const onlyCE = $('#onlyCE').checked;
  const tiers = combined.tiers.filter((t) => !onlyCE || t.cuttingEdge);
  if (!tiers.length) {
    $('#tiers').innerHTML = '<p class="card muted">No tiers to show.</p>';
    return;
  }

  $('#tiers').innerHTML = groupByExpansion(tiers).map((g) => `
    <section class="expansion">
      <h3>${esc(g.expansion)}</h3>
      ${g.tiers.map((t) => {
        const pct = Math.round((t.progress.killed / t.progress.total) * 100);
        return `
        <details class="card tier ${t.cuttingEdge ? 'is-ce' : ''}" id="tier-${t.zoneID}" data-zone="${t.zoneID}" ${openTiers.has(t.zoneID) ? 'open' : ''}>
          <summary>
            <span class="tier-name">${esc(t.name)}</span>
            <span class="progress-label">${t.progress.killed}/${t.progress.total} M</span>
            ${t.cuttingEdge ? `<span class="badge ce" title="${esc(t.ceGuild ? `<${t.ceGuild}>` : '')}">Cutting Edge${t.ceWorldRank ? `<span class="wr-table-only"> · WR #${t.ceWorldRank}</span>` : ''}${t.cuttingEdgeAt ? ` · ${fmtDate(t.cuttingEdgeAt)}` : ''}</span>` : ''}
            ${t.ceHallOfFame ? `<span class="badge hof" title="Hall of Fame${t.ceGuild ? ' · <' + esc(t.ceGuild) + '>' : ''}">★ Hall of Fame</span>` : ''}
            <span class="per-char">${chars.map((c, i) => {
              const pc = t.perChar[i];
              return `<span class="mini" style="--c:${classColor(c.classID)}" title="${esc(c.name)}">${esc(c.name)} ${pc ? `${pc.progress.killed}/${pc.progress.total}${pc.cuttingEdge ? ' ★' : ''}` : '—'}</span>`;
            }).join('')}</span>
            ${asciiBar(t.progress.killed, t.progress.total)}
          </summary>
          ${renderTierBody(t, chars)}
        </details>`;
      }).join('')}
    </section>`).join('');
}

function specTag(classID, spec) {
  const label = fmtSpec(spec);
  if (!label) return '';
  const fullLabel = `${label} ${className(classID)}`;
  const url = specIconUrl(classID, spec);
  if (!url) return `<span class="spec-tag" title="${esc(fullLabel)}">${esc(label)}</span>`;
  return `<span class="spec-tag" title="${esc(fullLabel)}"><img class="spec-icon" src="${esc(url)}" alt="" loading="lazy" onerror="this.replaceWith(document.createTextNode(${esc(JSON.stringify(label))}))" /></span>`;
}

function renderTierBody(t, chars) {
  const charInfo = chars.map((c, i) => {
    const pc = t.perChar[i];
    if (!pc) return `<div class="char-col"><strong style="color:${classColor(c.classID)}">${esc(c.name)}</strong><div class="muted small">No Mythic kills logged</div></div>`;
    return `
      <div class="char-col">
        <strong style="color:${classColor(c.classID)}">${esc(c.name)}</strong>
        ${(pc.specs ?? []).map((s) => specTag(c.classID, s)).join('')}
        <span class="progress-label">${pc.progress.killed}/${pc.progress.total} M</span>
        ${pc.cuttingEdge ? `<span class="badge ce" title="${esc(pc.ceGuild ? `<${pc.ceGuild}>` : '')}">CE${pc.ceWorldRank ? `<span class="wr-table-only"> WR #${pc.ceWorldRank}</span>` : ''}${pc.cuttingEdgeAt ? ` · ${fmtDate(pc.cuttingEdgeAt)}` : ''}</span>` : ''}
        ${pc.ceHallOfFame ? `<span class="badge hof" title="Hall of Fame">HoF</span>` : ''}
        ${pc.bestPerformanceAverage != null ? `<span class="badge ${parseClass(pc.bestPerformanceAverage)}" title="Best performance average">best avg ${fmtPct(pc.bestPerformanceAverage)}</span>` : ''}
        ${pc.medianPerformanceAverage != null ? `<span class="badge ${parseClass(pc.medianPerformanceAverage)}" title="Median performance average">med avg ${fmtPct(pc.medianPerformanceAverage)}</span>` : ''}
        <div class="muted small">${fmtDate(pc.firstKillAt)} – ${fmtDate(pc.lastKillAt)}</div>
      </div>`;
  }).join('');

  return `
    <div class="char-cols">${charInfo}</div>
    <div class="table-wrap">
    <table class="boss-table">
      <thead>
        <tr>
          <th rowspan="2">Boss</th>
          ${chars.map((c) => `<th colspan="3" class="char-group" style="color:${classColor(c.classID)}">${esc(c.name)}</th>`).join('')}
        </tr>
        <tr class="subhead">
          ${chars.map(() => '<th class="char-group-start">Spec</th><th>Best</th><th>Med</th>').join('')}
        </tr>
      </thead>
      <tbody>${t.bosses.map((b, idx) => `
        <tr class="${b.killed ? '' : 'not-killed'}${idx === t.bosses.length - 1 ? ' last-boss' : ''}">
          <td>${esc(b.name)}</td>
          ${chars.map((c, i) => bossCells(b.perChar[i], c.classID)).join('')}
        </tr>
        ${b.killed ? `<tr class="kill-details details-row"><td></td>${chars.map((c, i) => bossDetailCell(b.perChar[i])).join('')}</tr>` : ''}`).join('')}
      </tbody>
    </table>
    </div>`;
}

function bossCells(b, classID) {
  if (!b?.killed) return '<td class="char-group-start muted">·</td><td class="muted">·</td><td class="muted">·</td>';
  return `
    <td class="char-group-start">${b.spec ? specTag(classID, b.spec) : '<span class="muted">·</span>'}</td>
    <td class="${parseClass(b.bestPercent)}"><strong>${fmtPct(b.bestPercent)}</strong></td>
    <td class="${parseClass(b.medianPercent)}"><strong>${fmtPct(b.medianPercent)}</strong></td>`;
}

function bossDetailCell(b) {
  if (!b?.killed) return '<td colspan="3" class="char-group-start"></td>';
  const wr = b.bestRank
    ? `best WR #${b.bestRank.toLocaleString('en-US')}${b.bestRankOutOf ? ` / ${b.bestRankOutOf.toLocaleString('en-US')}` : ''}`
    : null;
  const info = [
    wr,
    `${b.kills} kill${b.kills === 1 ? '' : 's'}`,
    b.firstKillAt ? fmtDate(b.firstKillAt) : null,
    b.fastestKillMs ? fmtDuration(b.fastestKillMs) : null,
  ].filter(Boolean).join(' · ');
  return `<td colspan="3" class="char-group-start small muted">${info}</td>`;
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

$('#addChar').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target.elements;
  const c = { name: capName(f.name.value), realm: capRealm(f.realm.value), region: f.region.value };
  if (characters.some((x) => charKey(x) === charKey(c))) {
    statusEl.textContent = `${c.name} is already in the list.`;
    return;
  }
  characters.push(c);
  saveCharacters();
  f.name.value = '';
  loadCharacter(c);
});

$('#charList').addEventListener('click', (e) => {
  if (e.target.dataset.refresh != null) {
    const c = characters[Number(e.target.dataset.refresh)];
    if (c) loadCharacter(c, { refresh: true });
    return;
  }
  const idx = e.target.dataset.remove;
  if (idx == null) return;
  const [removed] = characters.splice(Number(idx), 1);
  results.delete(charKey(removed));
  saveCharacters();
  renderAll();
});

let dragIndex = null;
function clearDragStyles() {
  for (const el of document.querySelectorAll('#charList .chip')) {
    el.classList.remove('dragging', 'drag-over-before', 'drag-over-after');
  }
}

$('#charList').addEventListener('dragstart', (e) => {
  const li = e.target.closest('.chip[draggable="true"]');
  if (!li) return;
  dragIndex = Number(li.dataset.index);
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', String(dragIndex));
  requestAnimationFrame(() => li.classList.add('dragging'));
});

$('#charList').addEventListener('dragover', (e) => {
  if (dragIndex == null) return;
  const li = e.target.closest('.chip');
  if (!li) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  const targetIdx = Number(li.dataset.index);
  for (const el of document.querySelectorAll('#charList .chip')) {
    el.classList.remove('drag-over-before', 'drag-over-after');
  }
  if (targetIdx === dragIndex) return;
  const rect = li.getBoundingClientRect();
  const after = e.clientY > rect.top + rect.height / 2;
  li.classList.add(after ? 'drag-over-after' : 'drag-over-before');
});

$('#charList').addEventListener('dragleave', (e) => {
  if (!e.currentTarget.contains(e.relatedTarget)) {
    for (const el of document.querySelectorAll('#charList .chip')) {
      el.classList.remove('drag-over-before', 'drag-over-after');
    }
  }
});

$('#charList').addEventListener('drop', (e) => {
  if (dragIndex == null) return;
  const li = e.target.closest('.chip');
  if (!li) return;
  e.preventDefault();
  const rect = li.getBoundingClientRect();
  const after = e.clientY > rect.top + rect.height / 2;
  let to = Number(li.dataset.index) + (after ? 1 : 0);
  const from = dragIndex;
  dragIndex = null;
  clearDragStyles();
  if (from < to) to -= 1;
  if (from === to || from < 0 || to < 0 || from >= characters.length || to >= characters.length) return;

  const activePerfChar = typeof perfCharIndex === 'number' ? combined?.characters[perfCharIndex] : null;
  const activePerfKey = activePerfChar
    ? charKey({ name: activePerfChar.name, realm: activePerfChar.server, region: activePerfChar.region })
    : null;

  const [moved] = characters.splice(from, 1);
  characters.splice(to, 0, moved);
  saveCharacters();
  if (activePerfKey) {
    const okKeys = characters
      .filter((c) => results.get(charKey(c))?.status === 'ok')
      .map((c) => charKey(c));
    const nextIdx = okKeys.indexOf(activePerfKey);
    perfCharIndex = nextIdx >= 0 ? nextIdx : null;
  }
  renderAll();
});

$('#charList').addEventListener('dragend', () => {
  dragIndex = null;
  clearDragStyles();
});

$('#tiers').addEventListener('toggle', (e) => {
  const zone = Number(e.target.dataset.zone);
  if (!zone) return;
  if (e.target.open) openTiers.add(zone);
  else openTiers.delete(zone);
}, true);

$('#overview').addEventListener('toggle', (e) => {
  const key = e.target.dataset?.card;
  if (!key) return;
  if (e.target.open) {
    closedCards.delete(key);
    scrollGraphsToRight(e.target);
  } else {
    closedCards.add(key);
  }
}, true);

$('#overview').addEventListener('click', (e) => {
  const graphBtn = e.target.closest('[data-graph-toggle]');
  if (graphBtn) {
    e.preventDefault();
    e.stopPropagation();
    const key = graphBtn.dataset.graphToggle;
    if (key === 'wrGraph') {
      showWrGraph = !showWrGraph;
      document.body.classList.toggle('show-wr-graph', showWrGraph);
      if (showWrGraph) closedCards.delete('wrGraph');
      else closedCards.add('wrGraph');
    } else if (key === 'perfGraph') {
      showPerfGraph = !showPerfGraph;
      document.body.classList.toggle('show-perf-graph', showPerfGraph);
      if (showPerfGraph) closedCards.delete('perfGraph');
      else closedCards.add('perfGraph');
    } else if (key === 'mplusSpecs') {
      showMplusSpecs = !showMplusSpecs;
      document.body.classList.toggle('show-mplus-specs', showMplusSpecs);
      if (showMplusSpecs) closedCards.delete('mplusSpecs');
      else closedCards.add('mplusSpecs');
    }
    renderOverview();
    return;
  }
  if (e.target.closest('.card-controls')) {
    e.stopPropagation();
    return;
  }
  if (e.target.dataset.mplusChar != null) {
    e.preventDefault();
    const val = e.target.dataset.mplusChar;
    if (val === 'best') {
      mplusClassBestOnly = !mplusClassBestOnly;
      if (!mplusClassBestOnly && hiddenMplusChars.size >= (combined?.characters.length ?? 0)) {
        hiddenMplusChars.clear();
      }
    } else {
      const idx = Number(val);
      if (mplusClassBestOnly) {
        mplusClassBestOnly = false;
        hiddenMplusChars.clear();
        for (let i = 0; i < (combined?.characters.length ?? 0); i++) {
          if (i !== idx) hiddenMplusChars.add(i);
        }
      } else if (hiddenMplusChars.has(idx)) {
        hiddenMplusChars.delete(idx);
      } else {
        hiddenMplusChars.add(idx);
      }
    }
    renderOverview();
    return;
  }
  if (e.target.dataset.mplusSpecMode != null) {
    e.preventDefault();
    showAllMplusSpecs = e.target.dataset.mplusSpecMode === 'all';
    document.body.classList.toggle('show-all-mplus-specs', showAllMplusSpecs);
    renderOverview();
    return;
  }
  if (e.target.dataset.perfChar != null) {
    e.preventDefault();
    const val = e.target.dataset.perfChar;
    perfCharIndex = val === 'best' ? null : val === 'all' ? 'all' : Number(val);
    renderOverview();
    return;
  }
  if (e.target.dataset.perfSeries != null) {
    e.preventDefault();
    if (e.target.dataset.perfSeries === 'best' && (!perfShowBest || perfShowMed)) perfShowBest = !perfShowBest;
    if (e.target.dataset.perfSeries === 'med' && (!perfShowMed || perfShowBest)) perfShowMed = !perfShowMed;
    renderOverview();
    return;
  }
  if (e.target.dataset.perfCe != null) {
    e.preventDefault();
    perfOnlyCE = !perfOnlyCE;
    renderOverview();
    return;
  }
  const zone = Number(e.target.dataset.open);
  if (!zone) return;
  e.preventDefault();
  if ($('#onlyCE').checked && !combined.tiers.find((t) => t.zoneID === zone)?.cuttingEdge) {
    $('#onlyCE').checked = false;
  }
  openTiers.add(zone);
  const bd = $('#browserDetails');
  if (bd) bd.open = true;
  renderTiers();
  document.getElementById(`tier-${zone}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
});

$('#overview').addEventListener('change', (e) => {
  const key = e.target.dataset?.localToggle;
  if (!key) return;
  if (key === 'charBestAvg') {
    showCharBestAvg = e.target.checked;
    document.body.classList.toggle('hide-char-best-avg', !showCharBestAvg);
  } else if (key === 'charMedAvg') {
    showCharMedAvg = e.target.checked;
    document.body.classList.toggle('hide-char-med-avg', !showCharMedAvg);
  } else if (key === 'tableWR') {
    showTableWR = e.target.checked;
    document.body.classList.toggle('hide-table-wr', !showTableWR);
  }
});

$('.browser-controls').addEventListener('click', (e) => {
  if (e.target.closest('label')) e.stopPropagation();
});

$('#expandAll').addEventListener('click', (e) => {
  e.preventDefault();
  const bd = $('#browserDetails');
  if (bd) bd.open = true;
  combined?.tiers.forEach((t) => openTiers.add(t.zoneID));
  renderTiers();
});
$('#collapseAll').addEventListener('click', (e) => {
  e.preventDefault();
  openTiers.clear();
  renderTiers();
});
$('#onlyCE').addEventListener('change', renderTiers);
$('#showDetails').addEventListener('change', (e) => document.body.classList.toggle('show-details', e.target.checked));
$('#refresh').addEventListener('click', () => loadAll({ refresh: true }));
$('#print').addEventListener('click', () => window.print());
window.addEventListener('beforeprint', () => document.querySelectorAll('#tiers details').forEach((d) => (d.open = true)));
window.addEventListener('afterprint', renderTiers);

async function copy(btn, text, label) {
  await navigator.clipboard.writeText(text);
  btn.textContent = 'Copied!';
  setTimeout(() => (btn.textContent = label), 1500);
}
$('#copyDiscord').addEventListener('click', (e) => combined && copy(e.target, toDiscord(combined, profile, { showWR: showTableWR, showWrGraph, showPerfGraph, perfCharIndex, perfOnlyCE, perfShowBest, perfShowMed }), 'Discord'));
$('#copyMd').addEventListener('click', (e) => combined && copy(e.target, toMarkdown(combined, profile, { showWR: showTableWR, showWrGraph, showPerfGraph, perfCharIndex, perfOnlyCE, perfShowBest, perfShowMed }), 'Markdown'));
$('#share').addEventListener('click', (e) => copy(e.target, location.href, 'Share link'));

// Sync applicant profile inputs with localStorage and live-update overview.
for (const input of document.querySelectorAll('#profileEditor input')) {
  input.value = profile[input.name] ?? '';
  input.addEventListener('input', () => {
    profile[input.name] = input.value;
    localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
    renderOverview();
  });
}

let cachedCss = null;
async function exportStandaloneHtml() {
  if (!combined) return;
  cachedCss ??= await (await fetch('/styles.css')).text();
  const names = combined.characters.map((c) => c.name).join(', ');
  const slug = combined.characters.map((c) => c.name).join('-').toLowerCase().replace(/[^a-z0-9-]+/g, '') || 'cv';
  const banner = document.querySelector('header .ascii-banner')?.outerHTML ?? '';
  const overviewHtml = $('#overview').innerHTML;
  const tiersHtml = $('#tiers').innerHTML;
  const generated = new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });

  const perfSnapshot = {
    chars: combined.characters.map((c) => ({ name: c.name, cls: className(c.classID), color: classColor(c.classID) })),
    tiers: combined.tiers.map((t) => ({
      name: t.name,
      cuttingEdge: Boolean(t.cuttingEdge),
      perChar: (t.perChar ?? []).map((pc) => pc ? {
        bestPerformanceAverage: pc.bestPerformanceAverage,
        medianPerformanceAverage: pc.medianPerformanceAverage,
        cuttingEdge: Boolean(pc.cuttingEdge),
      } : null),
    })),
    state: { charIndex: perfCharIndex, onlyCE: perfOnlyCE, showBest: perfShowBest, showMed: perfShowMed },
  };
  const safeJson = (obj) => JSON.stringify(obj).replace(/</g, '\\u003c');

  const inlineScript = `
    const tiers = () => [...document.querySelectorAll('#tiers details.tier')];
    const bd = document.getElementById('browserDetails');
    const scrollGraphs = (root = document) => root.querySelectorAll('.wr-graph').forEach((el) => (el.scrollLeft = el.scrollWidth));
    document.querySelector('.browser-controls')?.addEventListener('click', (e) => { if (e.target.closest('label')) e.stopPropagation(); });
    document.getElementById('expandAll')?.addEventListener('click', (e) => { e.preventDefault(); if (bd) bd.open = true; tiers().forEach((d) => (d.open = true)); });
    document.getElementById('collapseAll')?.addEventListener('click', (e) => { e.preventDefault(); tiers().forEach((d) => (d.open = false)); });
    document.getElementById('onlyCE')?.addEventListener('change', (e) => {
      const only = e.target.checked;
      for (const d of tiers()) d.hidden = only && !d.classList.contains('is-ce');
      for (const exp of document.querySelectorAll('#tiers .expansion')) {
        exp.hidden = ![...exp.querySelectorAll('details.tier')].some((d) => !d.hidden);
      }
    });
    document.getElementById('showDetails')?.addEventListener('change', (e) => document.body.classList.toggle('show-details', e.target.checked));

    const toggleMap = { charBestAvg: ['hide-char-best-avg', true], charMedAvg: ['hide-char-med-avg', true], tableWR: ['hide-table-wr', true], mplusAllSpecs: ['show-all-mplus-specs', false] };
    for (const cb of document.querySelectorAll('[data-local-toggle]')) {
      const entry = toggleMap[cb.dataset.localToggle];
      if (entry) cb.checked = entry[1] ? !document.body.classList.contains(entry[0]) : document.body.classList.contains(entry[0]);
    }
    document.getElementById('overview')?.addEventListener('change', (e) => {
      const entry = toggleMap[e.target.dataset?.localToggle];
      if (entry) document.body.classList.toggle(entry[0], entry[1] ? !e.target.checked : e.target.checked);
    });
    document.getElementById('overview')?.addEventListener('toggle', (e) => {
      if (e.target.open) scrollGraphs(e.target);
    }, true);

    const PERF = ${safeJson(perfSnapshot)};
    const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
    const shortTierLabel = (name, max = 11) => {
      let s = String(name ?? '').replace(/,\\s*the\\s+.*$/i, '').replace(/^The\\s+/i, '').replace(/\\s*\\/\\s*/g, '/').trim();
      if (s.length <= max) return s;
      const w = s.split(/\\s+/);
      const last = w[w.length - 1];
      if (w.length > 1 && last.length <= max && /^(Palace|Undermine|Omega|Incarnates|Domination|Ones|Sargeras|Citadel|Nighthold|Nightmare|Abyss)$/i.test(last)) return last;
      return s.slice(0, max - 1) + '…';
    };
    const parseColorClass = (p) => p == null ? '' : p >= 100 ? 'p-gold' : p >= 99 ? 'p-pink' : p >= 95 ? 'p-orange' : p >= 75 ? 'p-purple' : p >= 50 ? 'p-blue' : p >= 25 ? 'p-green' : 'p-grey';
    const buildPerfGraph = ${buildPerfGraph.toString()};

    function renderPerfCard() {
      const card = document.querySelector('.perf-graph-card');
      if (!card) return;
      const { chars, tiers: pTiers, state } = PERF;
      const isAll = state.charIndex === 'all' && chars.length > 1;
      const charTabs = chars.length > 1
        ? '<button type="button" class="secondary' + (state.charIndex == null ? ' active' : '') + '" data-perf-char="best">Best</button>' +
          '<button type="button" class="secondary' + (isAll ? ' active' : '') + '" data-perf-char="all">All</button>' +
          chars.map((c, i) => '<button type="button" class="secondary' + (state.charIndex === i ? ' active' : '') + '" data-perf-char="' + i + '" style="--c:' + c.color + '">' + escHtml(c.name) + '</button>').join('')
        : '';
      const tabs = '<div class="perf-tabs no-print">' + charTabs +
        '<button type="button" class="secondary' + (state.showBest ? ' active' : '') + '" data-perf-series="best" style="--c:var(--term)">● Best</button>' +
        '<button type="button" class="secondary' + (state.showMed ? ' active' : '') + '" data-perf-series="med" style="--c:#3b82f6">◆ Med</button>' +
        '<button type="button" class="secondary' + (state.onlyCE ? ' active' : '') + '" data-perf-ce="1">Only CE</button></div>';
      const legend = [
        state.showBest && '<span class="wr-line">●</span> Best avg %',
        state.showMed && '<span class="perf-med-line">◆</span> Median avg %',
      ].filter(Boolean).join(' · ');
      const opts = { onlyCE: state.onlyCE, showBest: state.showBest, showMed: state.showMed };
      let body = '';
      if (isAll) {
        const blocks = chars.map((c, i) => {
          const g = buildPerfGraph(pTiers, { ...opts, charIndex: i });
          return '<div class="perf-split-item"><div class="perf-split-head"><strong style="color:' + c.color + '">' + escHtml(c.name) + '</strong><span class="muted small">' + escHtml(c.cls) + '</span></div>' +
            (g ? '<pre class="wr-graph">' + g.html + '</pre>' : '<p class="muted small">No parse averages matching this filter.</p>') + '</div>';
        }).join('');
        body = tabs + '<div class="perf-split-list">' + blocks + '</div><p class="small muted">' + legend + ' (per character' + (state.onlyCE ? ', CE tiers only' : '') + ')</p>';
      } else {
        const g = buildPerfGraph(pTiers, { ...opts, charIndex: state.charIndex });
        const ac = typeof state.charIndex === 'number' ? chars[state.charIndex] : null;
        const who = (ac ? '<strong style="color:' + ac.color + '">' + escHtml(ac.name) + '</strong>' : 'best character per tier') + (state.onlyCE ? ', CE tiers only' : '');
        body = tabs + (g ? '<pre class="wr-graph">' + g.html + '</pre>' : '<p class="muted small">No parse averages matching this filter.</p>') +
          '<p class="small muted">' + legend + ' (' + who + ')</p>';
      }
      card.innerHTML = '<summary><h3>Performance progression (tier by tier)</h3></summary>' + body;
      scrollGraphs(card);
    }

    document.getElementById('overview')?.addEventListener('click', (e) => {
      if (e.target.dataset?.perfChar != null) {
        e.preventDefault();
        const v = e.target.dataset.perfChar;
        PERF.state.charIndex = v === 'best' ? null : v === 'all' ? 'all' : Number(v);
        renderPerfCard();
        return;
      }
      if (e.target.dataset?.perfSeries != null) {
        e.preventDefault();
        const s = PERF.state;
        if (e.target.dataset.perfSeries === 'best' && (!s.showBest || s.showMed)) s.showBest = !s.showBest;
        if (e.target.dataset.perfSeries === 'med' && (!s.showMed || s.showBest)) s.showMed = !s.showMed;
        renderPerfCard();
        return;
      }
      if (e.target.dataset?.perfCe != null) {
        e.preventDefault();
        PERF.state.onlyCE = !PERF.state.onlyCE;
        renderPerfCard();
        return;
      }
      const id = e.target.dataset?.open;
      if (!id) return;
      e.preventDefault();
      if (bd) bd.open = true;
      const el = document.getElementById('tier-' + id);
      if (!el) return;
      el.hidden = false;
      el.open = true;
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    window.addEventListener('beforeprint', () => { if (bd) bd.open = true; tiers().forEach((d) => (d.open = true)); });
    scrollGraphs();
  `;

  const bodyClasses = [
    'standalone-export',
    showWrGraph && 'show-wr-graph',
    showPerfGraph && 'show-perf-graph',
    showMplusSpecs && 'show-mplus-specs',
    showAllMplusSpecs && 'show-all-mplus-specs',
    !showTableWR && 'hide-table-wr',
    !showCharBestAvg && 'hide-char-best-avg',
    !showCharMedAvg && 'hide-char-med-avg',
  ].filter(Boolean);
  const bodyClass = bodyClasses.length ? ` class="${bodyClasses.join(' ')}"` : '';
  const doc = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Raid[in] — ${esc(names)}</title>
  <style>${cachedCss}</style>
</head>
<body${bodyClass}>
  <header><div class="header-inner">${banner}</div></header>
  <main>
    <section id="overview">${overviewHtml}</section>
    <section id="browser">
      <details id="browserDetails" class="browser-details" ${$('#browserDetails')?.open ? 'open' : ''}>
        <summary class="browser-head">
          <h2>Tier by tier</h2>
          <div class="no-print browser-controls">
            <label class="inline"><input type="checkbox" id="onlyCE" /> Only Cutting Edge</label>
            <label class="inline"><input type="checkbox" id="showDetails" /> Kill details</label>
            <button type="button" id="expandAll" class="secondary">Expand all</button>
            <button type="button" id="collapseAll" class="secondary">Collapse all</button>
          </div>
        </summary>
        <div id="tiers">${tiersHtml}</div>
      </details>
    </section>
  </main>
  <footer><span>─── RAID[IN] SNAPSHOT (${esc(generated)}) ───</span></footer>
  <script>${inlineScript}</script>
</body>
</html>`;

  const blob = new Blob([doc], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `raid-in-${slug}.html`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

$('#exportHtml').addEventListener('click', async (e) => {
  if (!combined) return;
  const btn = e.target;
  btn.disabled = true;
  try {
    await exportStandaloneHtml();
    btn.textContent = 'Exported!';
    setTimeout(() => (btn.textContent = 'HTML'), 1500);
  } finally {
    btn.disabled = false;
  }
});

// ---------------------------------------------------------------------------
// Wrapped GIF preview & export modal
// ---------------------------------------------------------------------------

const wrappedModal = $('#wrappedModal');
const wrappedCanvas = $('#wrappedCanvas');
const gifProgressEl = $('#gifProgress');
let wrappedPlayer = null;

function getGifOptions() {
  const slideEnabled = {};
  const slideDurations = {};
  for (const cb of wrappedModal.querySelectorAll('[data-slide-toggle]')) {
    const id = cb.dataset.slideToggle;
    slideEnabled[id] = cb.checked;
    const opt = cb.closest('.slide-opt');
    opt?.classList.toggle('off', !cb.checked);
    const num = opt?.querySelector('[data-slide-sec]');
    if (num) {
      num.disabled = !cb.checked;
      const v = Number(num.value);
      if (Number.isFinite(v) && v >= 1 && v <= 9) slideDurations[id] = v;
    }
  }
  return {
    format: $('#gifFormat').value,
    showWR: $('#gifShowWR').checked,
    showWrGraph: slideEnabled['wr-graph'] !== false,
    showPerfGraph: slideEnabled['perf-graph'] !== false,
    showMplus: slideEnabled.mplus !== false,
    showProfile: $('#gifShowProfile').checked,
    onlyCE: $('#gifOnlyCE').checked,
    slideEnabled,
    slideDurations,
    fps: $('#gifHighQuality').checked ? 33 : 15,
  };
}

function startWrappedPreview() {
  if (!combined) return;
  wrappedPlayer?.destroy();
  wrappedPlayer = null;
  const opts = getGifOptions();
  const player = createWrappedPlayer(wrappedCanvas, combined, profile, opts);
  if (!player.slides.length) {
    player.destroy();
    const ctx = wrappedCanvas.getContext('2d');
    ctx.clearRect(0, 0, wrappedCanvas.width, wrappedCanvas.height);
    gifProgressEl.textContent = 'Enable at least one slide to preview.';
    $('#gifDownload').disabled = true;
    return;
  }
  $('#gifDownload').disabled = false;
  wrappedPlayer = player;
  $('#gifPause').textContent = 'Pause';
  const totalSec = Math.round(player.slides.reduce((sum, s) => sum + s.animateMs + s.holdMs, 0) / 100) / 10;
  gifProgressEl.textContent = `${player.slides.length} slides · ${totalSec}s · ${opts.fps} fps${opts.fps > 20 ? ' (HQ)' : ''}`;
}

$('#exportGif').addEventListener('click', () => {
  if (!combined) return;
  $('#gifShowWR').checked = true;
  const wrToggle = wrappedModal.querySelector('[data-slide-toggle="wr-graph"]');
  const perfToggle = wrappedModal.querySelector('[data-slide-toggle="perf-graph"]');
  if (wrToggle) wrToggle.checked = showWrGraph;
  if (perfToggle) perfToggle.checked = showPerfGraph;
  $('#gifOnlyCE').checked = $('#onlyCE').checked;
  if (!wrappedModal.open) wrappedModal.showModal();
  startWrappedPreview();
});

$('#gifClose').addEventListener('click', () => wrappedModal.close());
wrappedModal.addEventListener('click', (e) => {
  if (e.target === wrappedModal) wrappedModal.close();
});
wrappedModal.addEventListener('close', () => {
  wrappedPlayer?.destroy();
  wrappedPlayer = null;
});

const applyAllSlideSec = (e) => {
  const raw = e.target.value.trim();
  if (!raw) return;
  const v = Number(raw);
  if (!Number.isFinite(v) || v < 1 || v > 9) return;
  for (const num of wrappedModal.querySelectorAll('[data-slide-sec]')) {
    num.value = String(v);
  }
  startWrappedPreview();
};
$('#gifAllSlideSec').addEventListener('input', applyAllSlideSec);
$('#gifAllSlideSec').addEventListener('change', applyAllSlideSec);

for (const el of wrappedModal.querySelectorAll('select, input')) {
  if (el.id === 'gifAllSlideSec') continue;
  const handler = () => {
    if (el.dataset.slideSec != null) {
      const v = Number(el.value);
      if (!Number.isFinite(v) || v < 1 || v > 9) return;
      $('#gifAllSlideSec').value = '';
    }
    startWrappedPreview();
  };
  el.addEventListener(el.type === 'number' ? 'input' : 'change', handler);
}

$('#gifReplay').addEventListener('click', () => {
  wrappedPlayer?.restart();
  $('#gifPause').textContent = 'Pause';
});

$('#gifPause').addEventListener('click', (e) => {
  if (!wrappedPlayer) return;
  const playing = wrappedPlayer.toggle();
  e.target.textContent = playing ? 'Pause' : 'Play';
});

$('#gifDownload').addEventListener('click', async (e) => {
  if (!combined) return;
  const btn = e.target;
  btn.disabled = true;
  btn.textContent = 'Encoding…';
  gifProgressEl.textContent = 'Rendering frames…';
  try {
    const blob = await renderWrappedGif(combined, profile, getGifOptions(), (done, total) => {
      gifProgressEl.textContent = `Encoding frame ${done} / ${total}…`;
    });
    const slug = combined.characters.map((c) => c.name).join('-').toLowerCase().replace(/[^a-z0-9-]+/g, '') || 'cv';
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `raid-in-wrapped-${slug}.gif`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    const kb = Math.round(blob.size / 1024);
    gifProgressEl.textContent = `Downloaded (${kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${kb} KB`})`;
    btn.textContent = 'Downloaded!';
    setTimeout(() => (btn.textContent = 'Download GIF'), 1500);
  } catch (err) {
    gifProgressEl.textContent = `Error: ${err.message}`;
    btn.textContent = 'Download GIF';
  } finally {
    btn.disabled = false;
  }
});

// ---------------------------------------------------------------------------
// Optional Bring-Your-Own WCL API Key modal
// ---------------------------------------------------------------------------

const wclKeyModal = $('#wclKeyModal');
const wclKeyForm = $('#wclKeyForm');

$('#wclKeyBtn').addEventListener('click', () => {
  wclKeyForm.elements.clientId.value = byok?.clientId ?? '';
  wclKeyForm.elements.clientSecret.value = byok?.clientSecret ?? '';
  wclKeyForm.elements.remember.checked = Boolean(byok?.remember);
  wclKeyModal.showModal();
});
$('#wclKeyClose').addEventListener('click', () => wclKeyModal.close());
wclKeyModal.addEventListener('click', (e) => {
  if (e.target === wclKeyModal) wclKeyModal.close();
});

wclKeyForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const clientId = wclKeyForm.elements.clientId.value.trim();
  const clientSecret = wclKeyForm.elements.clientSecret.value.trim();
  const remember = wclKeyForm.elements.remember.checked;
  if (!clientId || !clientSecret) return;
  sessionStorage.removeItem(BYOK_KEY);
  localStorage.removeItem(BYOK_KEY);
  (remember ? localStorage : sessionStorage).setItem(BYOK_KEY, JSON.stringify({ clientId, clientSecret }));
  byok = { clientId, clientSecret, remember };
  updateWclKeyBtn();
  wclKeyModal.close();
  statusEl.textContent = `Using your WCL API key (${remember ? 'saved in browser' : 'this tab only'}).`;
  if (characters.some((c) => results.get(charKey(c))?.status === 'error')) {
    loadAll();
  }
});

$('#wclKeyClear').addEventListener('click', () => {
  sessionStorage.removeItem(BYOK_KEY);
  localStorage.removeItem(BYOK_KEY);
  byok = null;
  wclKeyForm.reset();
  updateWclKeyBtn();
  wclKeyModal.close();
  statusEl.textContent = 'Cleared custom WCL API key — back to shared server key.';
});

// ---------------------------------------------------------------------------

updateWclKeyBtn();
document.body.classList.toggle('show-wr-graph', showWrGraph);
document.body.classList.toggle('show-perf-graph', showPerfGraph);
document.body.classList.toggle('show-mplus-specs', showMplusSpecs);
document.body.classList.toggle('show-all-mplus-specs', showAllMplusSpecs);
document.body.classList.toggle('hide-table-wr', !showTableWR);
document.body.classList.toggle('hide-char-best-avg', !showCharBestAvg);
document.body.classList.toggle('hide-char-med-avg', !showCharMedAvg);
saveCharacters();
renderAll();
loadAll();
