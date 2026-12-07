import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createClient, slugifyRealm, buildTiers, finalizeTier, summarize, WclError } from '../src/wcl.js';
import { evaluateBracket, selectSeasons, extractMplusSpecs, extractMplusSpecRanks, matchGuildTierRank } from '../src/raiderio.js';
import { createDiskCache, createRestRedisCache } from '../src/cache.js';
import { createApiHandlers, extractByokCredentials } from '../src/api.js';
import { toMarkdown, toText, toDiscord, buildWrGraph, buildPerfGraph, fmtSpec, specIconUrl, fmtScore, fmtTopPct } from '../public/cv-format.js';
import { combineCVs, parseCharSpec, charKey } from '../public/cv-combine.js';
import { encodeGif, buildPalette } from '../public/gif-encoder.js';
import { buildSlides } from '../public/wrapped.js';

test('slugifyRealm', () => {
  assert.equal(slugifyRealm('Tarren Mill'), 'tarren-mill');
  assert.equal(slugifyRealm("Kel'Thuzad"), 'kelthuzad');
});

const expansions = [
  {
    id: 10, name: 'The War Within',
    zones: [{ id: 38, name: 'Nerub-ar Palace', frozen: false, difficulties: [{ id: 3 }, { id: 4 }, { id: 5 }],
      encounters: [{ id: 1, name: 'Ulgrax' }, { id: 2, name: 'Bloodbound Horror' }, { id: 3, name: 'Queen Ansurek' }] }],
  },
  {
    id: 9, name: 'Dragonflight',
    zones: [
      { id: 35, name: 'Amirdrassil', frozen: true, difficulties: [{ id: 5 }],
        encounters: [{ id: 10, name: 'Gnarlroot' }, { id: 11, name: 'Fyrakk' }] },
      { id: 34, name: 'Mythic+ Season', difficulties: [{ id: 10 }], encounters: [{ id: 99, name: 'Dungeon' }] },
      { id: 33, name: 'Aberrus', frozen: true, difficulties: [{ id: 5 }], encounters: [{ id: 20, name: 'Kazzara' }] },
    ],
  },
];

const zoneRankings = {
  38: { bestPerformanceAverage: 91.2, rankings: [
    { encounter: { id: 1 }, totalKills: 4, rankPercent: 95.5 },
    { encounter: { id: 2 }, totalKills: 2, rankPercent: 80 },
    { encounter: { id: 3 }, totalKills: 0 },
  ] },
  35: { bestPerformanceAverage: 70, rankings: [
    { encounter: { id: 10 }, totalKills: 8, rankPercent: 60 },
    { encounter: { id: 11 }, totalKills: 3, rankPercent: 77, fastestKill: 400000 },
  ] },
  33: { rankings: [{ encounter: { id: 20 }, totalKills: 0 }] },
};

const encounterRankings = {
  1: { totalKills: 4, ranks: [
    { startTime: 1_726_000_000_000, rank: 42, outOf: 12000, report: { code: 'B', fightID: 9, startTime: 1 }, guild: { name: 'New Guild' } },
    { startTime: 1_725_000_000_000, rank: 150, outOf: 12000, report: { code: 'A', fightID: 3 }, guild: { name: 'New Guild' } },
  ] },
  2: { ranks: [{ startTime: 1_727_000_000_000, report: { code: 'C', fightID: 5 } }] }, // guild via report lookup
  10: { ranks: [{ startTime: 1_700_000_000_000, report: { code: 'D', fightID: 1 }, guild: { name: 'Old Guild' } }] },
  11: { ranks: [{ startTime: 1_701_000_000_000, report: { code: 'E', fightID: 2 }, guild: { name: 'Old Guild' } }] },
};

function fakeApi({ rejectPartition = false, character = true } = {}) {
  const queries = [];
  const impl = async (url, init) => {
    if (url.startsWith('https://raider.io/')) {
      if (url.includes('/static-data?expansion_id=10')) {
        return Response.json({
          seasons: [
            { slug: 'season-tww-1', name: 'TWW Season 1', is_main_season: true, starts: { us: '2024-09-17T15:00:00Z' } },
          ],
        });
      }
      if (url.includes('/static-data')) return Response.json({ seasons: [] });
      if (url.includes('/guilds/profile')) {
        return Response.json({
          name: 'Old Guild',
          raid_rankings: {
            'amirdrassil-the-dreams-hope': { mythic: { world: 142, region: 75, hall_of_fame: { rank: 142 } } },
          },
        });
      }
      if (url.includes('/characters/profile')) {
        if (!character) return new Response('Not Found', { status: 404 });
        return Response.json({
          class: 'Mage',
          guild: { name: 'Current Guild' },
          profile_url: 'https://raider.io/characters/eu/tarren-mill/Hero',
          mythic_plus_ranks: {
            spec_62: { world: 8263, region: 1958, realm: 59 },
            spec_63: { world: 0, region: 0, realm: 0 },
            spec_64: { world: 62075, region: 21248, realm: 441 },
          },
          mythic_plus_scores_by_season: [
            { season: 'season-tww-1', scores: { all: 3420.5, spec_0: 3420.5, spec_1: 0, spec_2: 1200 }, segments: { all: { color: '#ff8000' }, spec_0: { color: '#ff8000' }, spec_2: { color: '#1873da' } } },
          ],
        });
      }
      if (url.includes('/season-cutoffs')) {
        return Response.json({
          cutoffs: {
            p999: { all: { quantileMinValue: 3750 } },
            p990: { all: { quantileMinValue: 3310 } },
            p900: { all: { quantileMinValue: 2780 } },
            p750: { all: { quantileMinValue: 2350 } },
            p600: { all: { quantileMinValue: 2010 } },
          },
        });
      }
    }
    if (url.endsWith('/oauth/token')) return Response.json({ access_token: 'tok', expires_in: 3600 });
    const { query } = JSON.parse(init.body);
    queries.push(query);
    if (query.includes('worldData')) return Response.json({ data: { worldData: { expansions } } });
    if (rejectPartition && query.includes('partition: -1')) {
      return Response.json({ errors: [{ message: 'Invalid partition specified' }], data: null });
    }
    if (query.includes('reportData')) {
      return Response.json({ data: { reportData: { r0: { code: 'C', guild: { name: 'New Guild' } } } } });
    }
    if (!character) return Response.json({ data: { characterData: { character: null } } });
    const c = { id: 1, name: 'Hero', classID: 4, hidden: false, server: { name: 'Tarren Mill', region: { slug: 'eu' } } };
    for (const [, alias, id] of query.matchAll(/([ze])(\d+): /g)) {
      c[alias + id] = alias === 'z' ? zoneRankings[id] : encounterRankings[id];
    }
    return Response.json({ data: { rateLimitData: { limitPerHour: 3600, pointsSpentThisHour: 10 }, characterData: { character: c } } });
  };
  return { impl, queries };
}

const client = (opts) => {
  const api = fakeApi(opts);
  return { api, c: createClient({ clientId: 'id', clientSecret: 's', fetchImpl: api.impl }) };
};

test('getRaidZones keeps only Mythic raid zones, newest first', async () => {
  const { c } = client();
  const zones = await c.getRaidZones();
  assert.deepEqual(zones.map((e) => e.zones.map((z) => z.id)), [[38], [35, 33]]);
});

test('getRaidingCV builds tiers with progress, CE, first kills and guilds', async () => {
  const { c, api } = client();
  const cv = await c.getRaidingCV({ name: 'Hero', realm: 'Tarren Mill', region: 'eu' });

  assert.ok(api.queries.some((q) => q.includes('z38: zoneRankings(zoneID: 38, difficulty: 5, partition: -1)')));
  assert.deepEqual(cv.tiers.map((t) => t.name), ['Nerub-ar Palace', 'Amirdrassil']); // Aberrus: no kills

  const [nerubar, amir] = cv.tiers;
  assert.deepEqual(nerubar.progress, { killed: 2, total: 3 });
  assert.equal(nerubar.cuttingEdge, false);
  assert.equal(nerubar.bosses[0].firstKillAt, 1_725_000_000_000); // earliest rank wins
  assert.equal(nerubar.bosses[0].firstKillUrl, 'https://www.warcraftlogs.com/reports/A#fight=3');
  assert.equal(nerubar.bosses[0].bestRank, 42);
  assert.equal(nerubar.bosses[0].bestRankOutOf, 12000);
  assert.equal(cv.character.guild, 'Current Guild');

  assert.equal(amir.cuttingEdge, true);
  assert.equal(amir.cuttingEdgeAt, 1_701_000_000_000);
  assert.equal(amir.ceGuild, 'Old Guild');
  assert.equal(amir.ceWorldRank, 142);
  assert.equal(amir.ceHallOfFame, true);
  assert.equal(amir.bosses[1].fastestKillMs, 400000);

  assert.equal(cv.summary.mythicBossesKilled, 4);
  assert.equal(cv.summary.cuttingEdges, 1);
  assert.equal(cv.summary.hallOfFames, 1);
  assert.equal(cv.summary.bestWorldRank, 142);
  assert.equal(cv.summary.mplusSeasons, 1);
  assert.equal(cv.summary.bestMplusScore, 3420.5);
  assert.equal(cv.summary.bestMplusTopPercent, 1);
  assert.equal(cv.mythicPlus[0].bracket, 'Top 1%');
  assert.equal(cv.mythicPlus[0].spec, 'Arcane');
  assert.equal(cv.mythicPlus[0].specs.length, 2);
  assert.equal(cv.character.raiderIoUrl, 'https://raider.io/characters/eu/tarren-mill/Hero');
  assert.deepEqual(cv.summary.guilds.map((g) => g.name), ['New Guild', 'Old Guild']);
  assert.equal(cv.character.region, 'EU');
});

test('falls back to default partition if partition -1 is rejected', async () => {
  const { c, api } = client({ rejectPartition: true });
  const cv = await c.getRaidingCV({ name: 'Hero', realm: 'Tarren Mill', region: 'EU' });
  assert.equal(cv.tiers.length, 2);
  assert.ok(api.queries.some((q) => q.includes('zoneRankings(zoneID: 38, difficulty: 5)')));
});

test('details=false skips encounter lookups', async () => {
  const { c, api } = client();
  const cv = await c.getRaidingCV({ name: 'Hero', realm: 'x', region: 'EU', details: false });
  assert.ok(!api.queries.some((q) => q.includes('encounterRankings')));
  assert.equal(cv.tiers[0].bosses[0].firstKillAt, null);
});

test('unknown character -> 404, bad region -> error', async () => {
  const { c } = client({ character: false });
  await assert.rejects(c.getRaidingCV({ name: 'Nope', realm: 'x', region: 'US' }), (e) => e instanceof WclError && e.status === 404);
  await assert.rejects(c.getRaidingCV({ name: 'a', realm: 'b', region: 'XX' }), /region/);
});

test('formatters render markdown and text', async () => {
  const { c } = client();
  const cv = combineCVs([await c.getRaidingCV({ name: 'Hero', realm: 'Tarren Mill', region: 'EU' })]);
  const md = toMarkdown(cv);
  assert.match(md, /# Mythic raiding CV — Hero/);
  assert.match(md, /- \*\*Hero\*\* — Mage, Tarren Mill \(EU\)/);
  assert.match(md, /\*\*Amirdrassil\*\* — 2\/2M · \*\*Cutting Edge\*\*/);
  assert.match(md, /### Dragonflight/);
  const txt = toText(cv);
  assert.match(txt, /✔ +Ulgrax/);
  assert.match(txt, /· +Queen Ansurek/);
});

test('parseCharSpec / charKey', () => {
  assert.deepEqual(parseCharSpec('Dâñtê/Ragnaros/eu'), { name: 'Dâñtê', realm: 'Ragnaros', region: 'EU' });
  assert.equal(parseCharSpec('bad'), null);
  assert.notEqual(charKey({ name: 'Dâñtê', realm: 'Ragnaros', region: 'EU' }), charKey({ name: 'Dáñté', realm: 'Ragnaros', region: 'EU' }));
});

test('combineCVs merges characters per tier and boss', () => {
  const boss = (id, killed, firstKillAt, extra = {}) => ({ encounterID: id, name: `B${id}`, killed, kills: killed ? 1 : 0, firstKillAt, bestPercent: null, ...extra });
  const tier = (zoneID, expansionId, bosses, extra = {}) => ({
    zoneID, name: `Z${zoneID}`, expansion: `E${expansionId}`, expansionId, bosses,
    progress: { killed: bosses.filter((b) => b.killed).length, total: bosses.length },
    cuttingEdge: bosses.at(-1).killed, cuttingEdgeAt: bosses.at(-1).killed ? bosses.at(-1).firstKillAt : null,
    guilds: [], ...extra,
  });
  const a = {
    character: { name: 'A', classID: 1 },
    summary: { guilds: [{ name: 'G1', from: 100, to: 200, kills: 2, tiers: ['Z2'] }] },
    tiers: [tier(2, 9, [boss(1, true, 100, { bestPercent: 50, medianPercent: 45 }), boss(2, true, 200)], { bestPerformanceAverage: 72, medianPerformanceAverage: 65 })],
  };
  const b = {
    character: { name: 'B', classID: 2 },
    summary: { guilds: [{ name: 'G1', from: 50, to: 60, kills: 1, tiers: ['Z2'] }, { name: 'G2', from: 300, to: 300, kills: 1, tiers: ['Z3'] }] },
    tiers: [
      tier(3, 10, [boss(5, true, 300), boss(6, false, null)]),
      tier(2, 9, [boss(1, true, 50, { bestPercent: 90, medianPercent: 80 }), boss(2, false, null)]),
    ],
  };
  const cv = combineCVs([a, b]);
  assert.deepEqual(cv.tiers.map((t) => t.zoneID), [3, 2]); // newest expansion first
  const z2 = cv.tiers[1];
  assert.deepEqual(z2.progress, { killed: 2, total: 2 });
  assert.equal(z2.cuttingEdge, true);
  assert.deepEqual(z2.ceBy, [0]);
  assert.equal(z2.bosses[0].firstKillAt, 50);
  assert.equal(z2.bosses[0].firstKillBy, 1);
  assert.equal(z2.bosses[0].bestPercent, 90);
  assert.equal(z2.bosses[0].medianPercent, 80);
  assert.equal(z2.perChar[0].medianPerformanceAverage, 65);
  assert.deepEqual(z2.bosses[0].killedBy, [0, 1]);
  assert.equal(z2.perChar[1].progress.killed, 1);
  const z3 = cv.tiers[0];
  assert.equal(z3.perChar[0], null); // A has no kills there
  assert.equal(z3.bosses[0].perChar[0], null);
  assert.equal(cv.summary.mythicBossesKilled, 3);
  assert.equal(cv.summary.cuttingEdges, 1);
  assert.equal(cv.characters[0].stats.bestAvg, 50);
  assert.equal(cv.characters[0].stats.medianAvg, 45);
  assert.equal(cv.characters[1].stats.bestAvg, 90);
  assert.equal(cv.characters[1].stats.medianAvg, 80);
  assert.equal(cv.summary.bestAvg, 90);
  assert.equal(cv.summary.medianAvg, 80);
  const g1 = cv.summary.guilds.find((g) => g.name === 'G1');
  assert.deepEqual([g1.from, g1.to, g1.kills, g1.characters], [50, 200, 3, ['A', 'B']]);
});

test('fmtSpec and specIconUrl', () => {
  assert.equal(fmtSpec('Frost'), 'Frost');
  assert.equal(fmtSpec('BeastMastery'), 'Beast Mastery');
  assert.equal(specIconUrl(4, 'Frost'), 'https://assets.rpglogs.com/img/warcraft/icons/Mage-Frost.jpg');
  assert.equal(specIconUrl(12, 'Havoc'), 'https://assets.rpglogs.com/img/warcraft/icons/DemonHunter-Havoc.jpg');
  assert.equal(specIconUrl(3, 'Beast Mastery'), 'https://assets.rpglogs.com/img/warcraft/icons/Hunter-BeastMastery.jpg');
  assert.equal(specIconUrl(4, null), null);
  assert.equal(fmtScore(3250.4), '3,250');
  assert.equal(fmtTopPct(0.8), 'Top 0.8%');
  assert.equal(fmtTopPct(0.05), 'Top 0.05%');
  assert.equal(fmtTopPct(4.23), 'Top 4.2%');
  assert.equal(fmtTopPct(15.6), 'Top 16%');
});

test('selectSeasons excludes "With Pre Patch" and keeps the clean season', () => {
  const picked = selectSeasons([
    { slug: 'season-tww-3-post', name: 'TWW Season 3 • With Pre Patch', is_main_season: true, starts: { us: '2026-01-20T00:00:00Z' } },
    { slug: 'season-tww-3', name: 'TWW Season 3 • With Pre Patch', is_main_season: true, starts: { us: '2025-08-12T00:00:00Z' } },
    { slug: 'season-tww-3-cutoffs', name: 'TWW Season 3', is_main_season: false, starts: { us: '2025-08-12T00:00:00Z' } },
    { slug: 'season-tww-2', name: 'TWW Season 2', is_main_season: true, starts: { us: '2025-03-04T00:00:00Z' } },
    { slug: 'season-tww-1-timewalking', name: 'Timewalking', is_main_season: false },
  ], { id: 10, name: 'The War Within' });
  assert.deepEqual(picked.map((s) => s.slug), ['season-tww-3-cutoffs', 'season-tww-2']);
});

test('evaluateBracket maps score to Raider.IO regional cutoff tiers', () => {
  const cutoffs = {
    p999: { all: { quantileMinValue: 3750 } },
    p990: { all: { quantileMinValue: 3310 } },
    p900: { all: { quantileMinValue: 2780 } },
    p750: { all: { quantileMinValue: 2350 } },
    p600: { all: { quantileMinValue: 2010 } },
  };
  assert.equal(evaluateBracket(3800, cutoffs).bracket, 'Top 0.1%');
  assert.equal(evaluateBracket(3400, cutoffs).bracket, 'Top 1%');
  assert.equal(evaluateBracket(2900, cutoffs).bracket, 'Top 10%');
  assert.equal(evaluateBracket(2400, cutoffs).bracket, 'Top 25%');
  assert.equal(evaluateBracket(2100, cutoffs).bracket, 'Top 40%');
  assert.equal(evaluateBracket(1500, cutoffs).bracket, 'Below Top 40%');
});

test('createDiskCache persists across instances and refreshes only on demand', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'raid-in-cache-'));
  try {
    let calls = 0;
    const fetchFn = async () => ({ v: ++calls });
    const c1 = createDiskCache(dir);
    const r1 = await c1.getOrFetch('cv:dâñtê:ragnaros:eu', fetchFn);
    assert.equal(r1.cached, false);
    assert.equal(r1.value.v, 1);

    // Fresh instance simulates server restart: reads from disk without calling fetchFn.
    const c2 = createDiskCache(dir);
    const r2 = await c2.getOrFetch('cv:dâñtê:ragnaros:eu', fetchFn);
    assert.equal(r2.cached, true);
    assert.equal(r2.value.v, 1);
    assert.equal(calls, 1);

    // Explicit refresh calls fetchFn and overwrites disk cache.
    const r3 = await c2.getOrFetch('cv:dâñtê:ragnaros:eu', fetchFn, { refresh: true });
    assert.equal(r3.cached, false);
    assert.equal(r3.value.v, 2);
    assert.equal(calls, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('extractMplusSpecs and matchGuildTierRank', () => {
  assert.deepEqual(extractMplusSpecs('Mage', { spec_0: 3597.6, spec_1: 0, spec_2: 1389.3 }), [
    { spec: 'Arcane', score: 3597.6 },
    { spec: 'Frost', score: 1389.3 },
  ]);
  assert.deepEqual(extractMplusSpecs('Demon Hunter', { spec_0: 3100, spec_2: 3400 }), [
    { spec: 'Devourer', score: 3400 },
    { spec: 'Havoc', score: 3100 },
  ]);
  assert.deepEqual(extractMplusSpecRanks('Mage', {
    spec_62: { world: 8263, region: 1958, realm: 59 },
    spec_63: { world: 0, region: 0, realm: 0 },
    spec_64: { world: 62075, region: 21248, realm: 441 },
  }), {
    Arcane: { world: 8263, region: 1958, realm: 59 },
    Frost: { world: 62075, region: 21248, realm: 441 },
  });
  const rankings = {
    'nerubar-palace': { mythic: { world: 88, region: 42, hall_of_fame: { rank: 88 } } },
    'liberation-of-undermine': { mythic: { world: 540, region: 290 } },
    'tier-mn-1': { mythic: { world: 175, region: 90 } },
  };
  assert.deepEqual(matchGuildTierRank('Nerub-ar Palace', 10, rankings), { worldRank: 88, regionRank: 42, hallOfFame: true });
  assert.deepEqual(matchGuildTierRank('Liberation of Undermine', 10, rankings), { worldRank: 540, regionRank: 290, hallOfFame: false });
  assert.deepEqual(matchGuildTierRank('VS / DR / MQD', 11, rankings), { worldRank: 175, regionRank: 90, hallOfFame: true });
  assert.equal(matchGuildTierRank('Unknown Raid', 10, rankings), null);
});

test('toDiscord and toMarkdown include applicant profile and links', async () => {
  const { c } = client();
  const cv = combineCVs([await c.getRaidingCV({ name: 'Hero', realm: 'Tarren Mill', region: 'EU' })]);
  const profile = { discord: '@hero', availability: 'Wed/Sun 20:00', links: 'https://example.com/vods' };
  const discord = toDiscord(cv, profile);
  assert.match(discord, /```/);
  assert.match(discord, /Discord:\s+@hero/);
  assert.match(discord, /-- MYTHIC RAIDS --/);
  assert.match(discord, /-- MYTHIC\+ SEASONS --/);
  assert.match(discord, /\[WCL\]\(<https:\/\/www\.warcraftlogs\.com\/character\/id\/1>\)/);
  assert.match(discord, /\[RIO\]\(<https:\/\/raider\.io\/characters\/eu\/tarren-mill\/Hero>\)/);
  const md = toMarkdown(cv, profile);
  assert.match(md, /## Applicant info/);
  assert.match(md, /\*\*Discord:\*\* @hero/);
});

test('buildWrGraph renders chronological ASCII WR chart', () => {
  assert.equal(buildWrGraph([]), null);
  const g = buildWrGraph([
    { name: 'VS / DR / MQD', ceWorldRank: 171, ceHallOfFame: true },
    { name: 'Manaforge Omega', ceWorldRank: 222, ceHallOfFame: false },
    { name: 'Liberation of Undermine', ceWorldRank: 450, ceHallOfFame: false },
    { name: 'Nerub-ar Palace', ceWorldRank: 900, ceHallOfFame: false },
    { name: "Amirdrassil, the Dream's Hope", ceWorldRank: 1200, ceHallOfFame: false },
  ]);
  assert.ok(g.text.includes('★'));
  assert.ok(g.text.includes('●'));
  assert.ok(g.text.includes('#171'));
  assert.ok(g.text.includes('#1200'));
  assert.ok(g.text.includes('HoF #200'));
  assert.ok(g.text.indexOf('Amirdrassil') < g.text.indexOf('VS/DR/MQD')); // chronological left-to-right
});

test('buildPerfGraph renders chronological ASCII best/median parse chart', () => {
  assert.equal(buildPerfGraph([]), null);
  const sampleTiers = [
    { name: 'The Venomous Abyss', cuttingEdge: false, perChar: [{ bestPerformanceAverage: 91, medianPerformanceAverage: 71, cuttingEdge: false }, { bestPerformanceAverage: 80, medianPerformanceAverage: 60, cuttingEdge: false }] },
    { name: 'Manaforge Omega', cuttingEdge: true, perChar: [{ bestPerformanceAverage: 86, medianPerformanceAverage: 68, cuttingEdge: true }, null] },
    { name: 'Nerub-ar Palace', cuttingEdge: true, perChar: [{ bestPerformanceAverage: 78, medianPerformanceAverage: 62, cuttingEdge: true }, { bestPerformanceAverage: 95, medianPerformanceAverage: 85, cuttingEdge: false }] },
  ];
  const g = buildPerfGraph(sampleTiers);
  assert.ok(g.text.includes('●'));
  assert.ok(g.text.includes('◆'));
  assert.ok(g.text.includes('100%'));
  assert.ok(g.text.indexOf('Palace') < g.text.indexOf('Abyss'));
  const gChar1 = buildPerfGraph(sampleTiers, { charIndex: 1 });
  assert.ok(gChar1.text.includes('95'));
  assert.ok(!gChar1.text.includes('Omega')); // char 1 has no parses in Omega
  const gOnlyCE = buildPerfGraph(sampleTiers, { onlyCE: true });
  assert.ok(!gOnlyCE.text.includes('Abyss')); // Abyss has no CE
  assert.ok(gOnlyCE.text.includes('Omega'));
  assert.ok(!gOnlyCE.text.includes('95')); // char 1 did not get CE on Palace
  assert.equal(buildPerfGraph(sampleTiers, { charIndex: 1, onlyCE: true }), null);
});

test('summarize/finalizeTier on empty input', () => {
  assert.deepEqual(buildTiers([], {}), []);
  const s = summarize([].map(finalizeTier));
  assert.equal(s.mythicBossesKilled, 0);
});

test('encodeGif produces valid GIF89a with Netscape loop and multiple frames', async () => {
  const w = 32;
  const h = 24;
  const makeFrame = (r, g, b, delayMs) => {
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      rgba[i * 4] = (r + (i % 17) * 7) & 0xff;
      rgba[i * 4 + 1] = g;
      rgba[i * 4 + 2] = b;
      rgba[i * 4 + 3] = 255;
    }
    return { rgba, delayMs };
  };
  const frames = [makeFrame(8, 10, 8, 66), makeFrame(248, 183, 0, 1500)];
  const palette = buildPalette(frames);
  assert.equal(palette.length, 768);

  const progress = [];
  const bytes = await encodeGif(w, h, frames, {
    loop: 0,
    onProgress: (done, total) => progress.push([done, total]),
  });
  assert.equal(Buffer.from(bytes.subarray(0, 6)).toString('ascii'), 'GIF89a');
  assert.equal(bytes[6] | (bytes[7] << 8), w);
  assert.equal(bytes[8] | (bytes[9] << 8), h);
  assert.ok(Buffer.from(bytes).includes(Buffer.from('NETSCAPE2.0', 'ascii')));
  assert.equal(bytes[bytes.length - 1], 0x3b);
  assert.deepEqual(progress, [[1, 2], [2, 2]]);
});

test('buildSlides adapts to available CV data and options', () => {
  const baseCv = {
    characters: [
      { name: 'Anyroth', classID: 1, server: 'Burning Legion', region: 'EU', guild: 'Blight', summary: { mythicBossesKilled: 40, cuttingEdges: 4 }, stats: { bestAvg: 91, medianAvg: 78 } },
    ],
    summary: { mythicBossesKilled: 40, raidTiers: 4, cuttingEdges: 4, totalKills: 200, hallOfFames: 1, bestWorldRank: 171, bestAvg: 91, expansions: ['The War Within'] },
    tiers: [
      { name: 'Tier 2', progress: { killed: 8, total: 8 }, cuttingEdge: true, ceWorldRank: 171, ceHallOfFame: true, perChar: [{ bestPerformanceAverage: 92, medianPerformanceAverage: 80, cuttingEdge: true }] },
      { name: 'Tier 1', progress: { killed: 8, total: 8 }, cuttingEdge: true, ceWorldRank: 350, ceHallOfFame: false, perChar: [{ bestPerformanceAverage: 86, medianPerformanceAverage: 72, cuttingEdge: true }] },
    ],
    mythicPlus: [],
  };

  const singleIds = buildSlides(baseCv, null, { showWR: true, showWrGraph: true, showPerfGraph: true, showMplus: true }).map((s) => s.id);
  assert.deepEqual(singleIds, ['intro', 'totals', 'wr-graph', 'perf-graph', 'summary']);

  const multiCv = {
    ...baseCv,
    characters: [...baseCv.characters, { name: 'Enaveria', classID: 5, server: 'Burning Legion', region: 'EU', summary: { mythicBossesKilled: 20, cuttingEdges: 2 }, stats: { bestAvg: 84 } }],
    mythicPlus: [{ name: 'TWW S2', bestScore: 3420, bestTopPercent: 0.4, bestBracket: 'Top 1%' }],
  };
  const multiIds = buildSlides(multiCv, null, { showWR: true, showWrGraph: true, showPerfGraph: true, showMplus: true }).map((s) => s.id);
  assert.deepEqual(multiIds, ['intro', 'totals', 'roster', 'wr-graph', 'perf-graph', 'mplus', 'summary']);

  const minimalIds = buildSlides(multiCv, null, { showWR: false, showWrGraph: true, showPerfGraph: false, showMplus: false }).map((s) => s.id);
  assert.deepEqual(minimalIds, ['intro', 'totals', 'roster', 'summary']);
});

test('extractByokCredentials and createApiHandlers support hybrid server + BYOK headers', async () => {
  assert.equal(extractByokCredentials({}), null);
  assert.throws(() => extractByokCredentials({ 'x-wcl-client-id': 'only-id' }), /Provide both/);
  assert.deepEqual(
    extractByokCredentials({ 'x-wcl-client-id': 'u-id', 'x-wcl-client-secret': 'u-sec' }),
    { clientId: 'u-id', clientSecret: 'u-sec' },
  );

  const usedCreds = [];
  const mem = new Map();
  const fakeCache = {
    async get(k) { return mem.get(k) ?? null; },
    async set(k, v) { const e = { key: k, at: Date.now(), value: v }; mem.set(k, e); return e; },
    async getOrFetch(k, fn, { refresh = false } = {}) {
      if (!refresh && mem.has(k)) return { value: mem.get(k).value, cached: true, cachedAt: mem.get(k).at };
      const value = await fn();
      const e = await this.set(k, value);
      return { value, cached: false, cachedAt: e.at };
    },
  };

  const api = createApiHandlers({
    cache: fakeCache,
    env: { WCL_CLIENT_ID: 'srv-id', WCL_CLIENT_SECRET: 'srv-sec' },
    createClientImpl: ({ clientId, clientSecret }) => {
      usedCreds.push(`${clientId}:${clientSecret}`);
      return {
        async getRaidingCV({ name }) {
          return { character: { name, guild: 'G' }, tiers: [], mythicPlus: [] };
        },
        async getRaidZones() { return []; },
      };
    },
  });

  const makeRes = () => {
    const r = { status: 0, headers: {}, body: '' };
    r.writeHead = (s, h) => { r.status = s; r.headers = h; };
    r.end = (b) => { r.body = b; };
    return r;
  };

  // 1. Default server credentials
  const r1 = makeRes();
  await api.handleCv({ method: 'GET', headers: {} }, r1, new URLSearchParams({ name: 'A', realm: 'R', region: 'EU' }));
  assert.equal(r1.status, 200);
  assert.equal(r1.headers['Cache-Control'], 'no-store');
  assert.equal(JSON.parse(r1.body).usingByok, false);

  // 2. Per-request BYOK headers
  const r2 = makeRes();
  await api.handleCv(
    { method: 'GET', headers: { 'x-wcl-client-id': 'user-id', 'x-wcl-client-secret': 'user-sec' } },
    r2,
    new URLSearchParams({ name: 'B', realm: 'R', region: 'EU' }),
  );
  assert.equal(r2.status, 200);
  assert.equal(JSON.parse(r2.body).usingByok, true);

  // 3. Partial BYOK header -> 400
  const r3 = makeRes();
  await api.handleCv(
    { method: 'GET', headers: { 'x-wcl-client-id': 'user-id' } },
    r3,
    new URLSearchParams({ name: 'B', realm: 'R', region: 'EU' }),
  );
  assert.equal(r3.status, 400);

  // 4. Refresh within cooldown without BYOK serves cache without hitting WCL again
  const r4 = makeRes();
  await api.handleCv(
    { method: 'GET', headers: {} },
    r4,
    new URLSearchParams({ name: 'A', realm: 'R', region: 'EU', refresh: '1' }),
  );
  const b4 = JSON.parse(r4.body);
  assert.equal(r4.status, 200);
  assert.equal(b4.cached, true);
  assert.ok(b4.refreshCooldownRemainingSec > 0);

  // 5. Refresh within cooldown WITH BYOK bypasses cooldown and fetches fresh data
  const r5 = makeRes();
  await api.handleCv(
    { method: 'GET', headers: { 'x-wcl-client-id': 'user-id', 'x-wcl-client-secret': 'user-sec' } },
    r5,
    new URLSearchParams({ name: 'A', realm: 'R', region: 'EU', refresh: '1' }),
  );
  const b5 = JSON.parse(r5.body);
  assert.equal(r5.status, 200);
  assert.equal(b5.cached, false);
  assert.equal(b5.refreshCooldownRemainingSec, undefined);

  assert.deepEqual(usedCreds, ['srv-id:srv-sec', 'user-id:user-sec', 'user-id:user-sec']);
});

test('createRestRedisCache reads and writes via Upstash REST API', async () => {
  const store = new Map();
  const cache = createRestRedisCache({
    url: 'https://redis.example.com',
    token: 'tok',
    fetchImpl: async (_url, { body }) => {
      const [cmd, key, val] = JSON.parse(body);
      if (cmd === 'SET') { store.set(key, val); return { ok: true, json: async () => ({ result: 'OK' }) }; }
      if (cmd === 'GET') return { ok: true, json: async () => ({ result: store.get(key) ?? null }) };
      if (cmd === 'DEL') { store.delete(key); return { ok: true, json: async () => ({ result: 1 }) }; }
      throw new Error('unexpected cmd');
    },
  });
  let fetches = 0;
  const r1 = await cache.getOrFetch('k1', async () => ({ n: ++fetches }));
  assert.equal(r1.cached, false);
  assert.equal(r1.value.n, 1);

  // New instance backed by same Redis store hits remote cache
  const cache2 = createRestRedisCache({
    url: 'https://redis.example.com',
    token: 'tok',
    fetchImpl: async (_url, { body }) => {
      const [cmd, key] = JSON.parse(body);
      if (cmd === 'GET') return { ok: true, json: async () => ({ result: store.get(key) ?? null }) };
      return { ok: true, json: async () => ({ result: 'OK' }) };
    },
  });
  const r2 = await cache2.getOrFetch('k1', async () => ({ n: ++fetches }));
  assert.equal(r2.cached, true);
  assert.equal(r2.value.n, 1);
  assert.equal(fetches, 1);
});
