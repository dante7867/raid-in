// Shared (browser + Node) CV formatting helpers. Formatters take a combined CV (see cv-combine.js).

export const CLASSES = {
  1: ['Death Knight', '#C41E3A'], 2: ['Druid', '#FF7C0A'], 3: ['Hunter', '#AAD372'], 4: ['Mage', '#3FC7EB'],
  5: ['Monk', '#00FF98'], 6: ['Paladin', '#F48CBA'], 7: ['Priest', '#FFFFFF'], 8: ['Rogue', '#FFF468'],
  9: ['Shaman', '#0070DD'], 10: ['Warlock', '#8788EE'], 11: ['Warrior', '#C69B6D'], 12: ['Demon Hunter', '#A330C9'],
  13: ['Evoker', '#33937F'],
};

export const className = (id) => CLASSES[id]?.[0] ?? 'Unknown';
export const classColor = (id) => CLASSES[id]?.[1] ?? '#ccc';
export const fmtSpec = (spec) => (spec ? String(spec).replace(/([a-z])([A-Z])/g, '$1 $2').trim() : null);
export function specIconUrl(classID, spec) {
  const cls = CLASSES[classID]?.[0];
  if (!cls || !spec) return null;
  return `https://assets.rpglogs.com/img/warcraft/icons/${cls.replace(/\s+/g, '')}-${String(spec).replace(/\s+/g, '')}.jpg`;
}
export const fmtDate = (ts) =>
  ts ? new Date(ts).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';
export const fmtMonth = (ts) => (ts ? new Date(ts).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' }) : '?');
export const fmtPct = (p) => (p == null ? '—' : Math.floor(p).toString());
export const fmtScore = (s) => (s == null ? '—' : Math.round(s).toLocaleString('en-US'));
export function fmtTopPct(top) {
  if (top == null) return '—';
  if (top < 1) return `Top ${top.toFixed(2).replace(/0$/, '')}%`;
  if (top < 10) return `Top ${top.toFixed(1)}%`;
  return `Top ${Math.round(top)}%`;
}
export const fmtDuration = (ms) =>
  ms ? `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}` : '—';

export function groupByExpansion(tiers) {
  const groups = [];
  for (const t of tiers) {
    let g = groups.find((x) => x.expansion === t.expansion);
    if (!g) groups.push((g = { expansion: t.expansion, tiers: [] }));
    g.tiers.push(t);
  }
  return groups;
}

/** "8/8M CE" style progress for one character in a tier (null = no kills). */
export const charProgress = (pc, total) =>
  pc ? `${pc.progress.killed}/${pc.progress.total}M${pc.cuttingEdge ? ' CE' : ''}` : `0/${total}M`;

export const PROFILE_FIELDS = [
  ['discord', 'Discord'],
  ['btag', 'BattleTag'],
  ['availability', 'Availability'],
  ['role', 'Role / Specs'],
  ['links', 'UI / VODs'],
  ['notes', 'Notes'],
];

export function hasProfile(profile) {
  return Boolean(profile && PROFILE_FIELDS.some(([k]) => String(profile[k] ?? '').trim()));
}

export function toMarkdown(cv, profile = null, { showWR = true, showWrGraph = false, showPerfGraph = false, perfCharIndex = null, perfOnlyCE = false, perfShowBest = true, perfShowMed = true } = {}) {
  const { characters, summary: s, tiers } = cv;
  const multi = characters.length > 1;
  const out = [];
  out.push(`# Mythic raiding CV — ${characters.map((c) => c.name).join(', ')}`);
  out.push('');
  out.push(`**${s.mythicBossesKilled}** Mythic bosses killed across **${s.raidTiers}** raid tiers` +
    ` · **${s.cuttingEdges}×** Cutting Edge · ${s.expansions.length} expansions`);
  if (hasProfile(profile)) {
    out.push('', '## Applicant info');
    for (const [k, label] of PROFILE_FIELDS) {
      const val = String(profile[k] ?? '').trim();
      if (val) out.push(`- **${label}:** ${val}`);
    }
  }
  out.push('', '## Characters');
  for (const c of characters) {
    const guild = c.guild ? ` · <${c.guild}>` : '';
    const rio = c.raiderIoUrl ? ` · [Raider.IO](${c.raiderIoUrl})` : '';
    out.push(`- **${c.name}** — ${className(c.classID)}, ${c.server} (${c.region})${guild} · ` +
      `${c.summary.mythicBossesKilled} Mythic bosses · ${c.summary.cuttingEdges}× CE · [Warcraft Logs](${c.url})${rio}`);
  }
  out.push('', '## Raid progression');
  for (const group of groupByExpansion(tiers)) {
    out.push('', `### ${group.expansion}`);
    for (const t of group.tiers) {
      const ceParts = [
        showWR && t.ceWorldRank ? `WR #${t.ceWorldRank}` : null,
        t.ceHallOfFame ? 'Hall of Fame' : null,
        t.cuttingEdgeAt ? fmtDate(t.cuttingEdgeAt) : null,
      ].filter(Boolean);
      const ce = t.cuttingEdge ? ` · **Cutting Edge**${ceParts.length ? ` (${ceParts.join(', ')})` : ''}` : '';
      const per = multi
        ? ` · ${characters.map((c, i) => `${c.name} ${charProgress(t.perChar[i], t.progress.total)}`).join(', ')}`
        : '';
      out.push(`- **${t.name}** — ${t.progress.killed}/${t.progress.total}M${ce}${per}`);
    }
  }
  if (showWrGraph) {
    const graph = buildWrGraph(tiers);
    if (graph) out.push('', '## World rank progression', '', '```', graph.text, '```');
  }
  if (showPerfGraph) {
    const perfOpts = { onlyCE: perfOnlyCE, showBest: perfShowBest, showMed: perfShowMed };
    if (perfCharIndex === 'all' && characters.length > 1) {
      const blocks = characters
        .map((c, i) => ({ c, g: buildPerfGraph(tiers, { ...perfOpts, charIndex: i }) }))
        .filter((x) => x.g);
      if (blocks.length) {
        out.push('', '## Performance progression');
        for (const { c, g } of blocks) {
          out.push('', `### ${c.name} (${className(c.classID)})`, '', '```', g.text, '```');
        }
      }
    } else {
      const graph = buildPerfGraph(tiers, { ...perfOpts, charIndex: perfCharIndex });
      if (graph) out.push('', '## Performance progression', '', '```', graph.text, '```');
    }
  }

  if (cv.mythicPlus?.length) {
    out.push('', '## Mythic+ seasons');
    for (const m of cv.mythicPlus) {
      const top = m.bestBracket ?? (m.bestTopPercent != null ? fmtTopPct(m.bestTopPercent) : null);
      const per = multi
        ? ` · ${characters.map((c, i) => {
          const pc = m.perChar[i];
          if (!pc) return `${c.name} —`;
          const sp = pc.spec ? ` ${fmtSpec(pc.spec)}` : '';
          const br = pc.bracket ?? (pc.topPercent != null ? fmtTopPct(pc.topPercent) : null);
          return `${c.name}${sp} ${fmtScore(pc.score)}${br ? ` (${br})` : ''}`;
        }).join(', ')}`
        : '';
      out.push(`- **${m.name}** (${m.expansion}) — **${fmtScore(m.bestScore)}**${top ? ` (${top})` : ''}${per}`);
    }
  }
  return out.join('\n') + '\n';
}

/** Compact ASCII code-block summary + clickable links, ready to paste into Discord. */
export function toDiscord(cv, profile = null, { showWR = true, showWrGraph = false, showPerfGraph = false, perfCharIndex = null, perfOnlyCE = false, perfShowBest = true, perfShowMed = true } = {}) {
  const { characters, summary: s, tiers } = cv;
  const box = [];
  box.push(`=== RAID[IN]: ${characters.map((c) => `${c.name} (${className(c.classID)})`).join(' & ')} ===`);
  const mplusBit = s.bestMplusScore != null
    ? ` | Best M+: ${fmtScore(s.bestMplusScore)}${s.bestMplusTopPercent != null ? ` (${fmtTopPct(s.bestMplusTopPercent)})` : ''}`
    : '';
  box.push(`Summary: ${s.mythicBossesKilled}M bosses | ${s.raidTiers} tiers | ${s.cuttingEdges}x CE${mplusBit}`);

  if (hasProfile(profile)) {
    box.push('');
    for (const [k, label] of PROFILE_FIELDS) {
      if (k === 'links') continue;
      const val = String(profile[k] ?? '').trim();
      if (val) box.push(`${(label + ':').padEnd(14)} ${val}`);
    }
  }

  if (tiers.length) {
    box.push('', '-- MYTHIC RAIDS --');
    const nameW = Math.min(28, Math.max(...tiers.map((t) => t.name.length)));
    for (const t of tiers) {
      const prog = `${t.progress.killed}/${t.progress.total}M`.padStart(6);
      const ce = t.cuttingEdge
        ? `  CE${showWR && t.ceWorldRank ? ` WR #${t.ceWorldRank}` : ''}${t.ceHallOfFame ? ' [HoF]' : ''}${t.cuttingEdgeAt ? ` (${fmtDate(t.cuttingEdgeAt)})` : ''}`
        : '';
      box.push(`${t.name.slice(0, nameW).padEnd(nameW)}  ${prog}${ce}`);
    }
  }

  if (showWrGraph) {
    const graph = buildWrGraph(tiers);
    if (graph) box.push('', '-- WORLD RANK PROGRESSION --', graph.text);
  }
  if (showPerfGraph) {
    const perfOpts = { onlyCE: perfOnlyCE, showBest: perfShowBest, showMed: perfShowMed };
    if (perfCharIndex === 'all' && characters.length > 1) {
      const blocks = characters
        .map((c, i) => ({ c, g: buildPerfGraph(tiers, { ...perfOpts, charIndex: i }) }))
        .filter((x) => x.g);
      for (const { c, g } of blocks) {
        box.push('', `-- PERFORMANCE: ${c.name} (${className(c.classID)}) --`, g.text);
      }
    } else {
      const graph = buildPerfGraph(tiers, { ...perfOpts, charIndex: perfCharIndex });
      if (graph) box.push('', '-- PERFORMANCE PROGRESSION --', graph.text);
    }
  }

  if (cv.mythicPlus?.length) {
    box.push('', '-- MYTHIC+ SEASONS --');
    const nameW = Math.min(24, Math.max(...cv.mythicPlus.map((m) => m.name.length)));
    for (const m of cv.mythicPlus) {
      const br = m.bestBracket ?? (m.bestTopPercent != null ? fmtTopPct(m.bestTopPercent) : '');
      box.push(`${m.name.slice(0, nameW).padEnd(nameW)}  ${fmtScore(m.bestScore).padStart(6)}  ${br}`);
    }
  }

  const links = characters.map((c) => {
    const parts = [`[WCL](<${c.url}>)`];
    if (c.raiderIoUrl) parts.push(`[RIO](<${c.raiderIoUrl}>)`);
    return `**${c.name}**: ${parts.join(' · ')}`;
  });
  const extraLink = String(profile?.links ?? '').trim();
  if (extraLink) links.push(`**UI / VODs**: ${extraLink}`);

  return '```\n' + box.join('\n') + '\n```\n' + links.join('  |  ') + '\n';
}

function shortTierLabel(name, max = 11) {
  let s = String(name ?? '')
    .replace(/,\s*the\s+.*$/i, '')
    .replace(/^The\s+/i, '')
    .replace(/\s*\/\s*/g, '/')
    .trim();
  if (s.length <= max) return s;
  const words = s.split(/\s+/);
  if (words.length > 1 && words[0].length <= max) {
    const last = words[words.length - 1];
    if (last.length <= max && /^(Palace|Undermine|Omega|Incarnates|Domination|Ones|Sargeras|Citadel|Nighthold|Nightmare|Abyss)$/i.test(last)) {
      return last;
    }
  }
  return s.slice(0, max - 1) + '…';
}

const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * Builds an ASCII World Rank progression graph (X = chronological raid tiers,
 * Y = World Rank with better/lower ranks higher up). Returns `{ text, html }` or null.
 */
export function buildWrGraph(tiers) {
  const pts = (tiers ?? []).filter((t) => typeof t.ceWorldRank === 'number' && t.ceWorldRank > 0).slice().reverse();
  if (!pts.length) return null;

  const ROWS = 9;
  const STEP = 12;
  const LEFT = 5;
  const W = LEFT + Math.max(0, pts.length - 1) * STEP + 7;

  const ranks = pts.map((p) => p.ceWorldRank);
  const minWR = Math.min(...ranks);
  const maxWR = Math.max(...ranks);
  const topWR = minWR <= 200 ? 1 : Math.max(1, Math.floor((minWR * 0.75) / 50) * 50);
  const botWR = Math.max(topWR + 100, Math.ceil((maxWR * 1.15) / 100) * 100);
  const rowOf = (wr) => Math.max(0, Math.min(ROWS - 1, Math.round(((wr - topWR) / (botWR - topWR)) * (ROWS - 1))));

  // Grid of { ch, cls }
  const grid = Array.from({ length: ROWS }, () => Array.from({ length: W }, () => ({ ch: ' ', cls: '' })));
  const setCell = (r, c, ch, cls = '') => {
    if (r >= 0 && r < ROWS && c >= 0 && c < W) grid[r][c] = { ch, cls };
  };

  // Optional Hall of Fame (#200) dashed reference line.
  const hofRow = topWR <= 200 && botWR >= 200 ? rowOf(200) : -1;
  if (hofRow >= 0) {
    for (let c = 0; c < W; c++) setCell(hofRow, c, '┄', 'wr-hof-line');
  }

  const coords = pts.map((p, i) => ({
    x: LEFT + i * STEP,
    y: rowOf(p.ceWorldRank),
    wr: p.ceWorldRank,
    hof: Boolean(p.ceHallOfFame),
    label: shortTierLabel(p.name, STEP - 1),
  }));

  // Connect consecutive points.
  for (let i = 0; i < coords.length - 1; i++) {
    const a = coords[i];
    const b = coords[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    for (let s = 1; s < dx; s++) {
      const x = a.x + s;
      const y = Math.round(a.y + (dy * s) / dx);
      const prevY = Math.round(a.y + (dy * (s - 1)) / dx);
      const ch = y === prevY ? '─' : y < prevY ? '╱' : '╲';
      setCell(y, x, ch, 'wr-line');
    }
  }

  // Plot point markers and #NNN labels.
  for (const p of coords) {
    const tag = `#${p.wr}`;
    const labelRow = p.y > 0 ? p.y - 1 : Math.min(ROWS - 1, p.y + 1);
    const startX = Math.max(0, Math.min(W - tag.length, p.x - Math.floor(tag.length / 2)));
    for (let k = 0; k < tag.length; k++) {
      if (grid[labelRow][startX + k].ch === ' ' || grid[labelRow][startX + k].ch === '┄') {
        setCell(labelRow, startX + k, tag[k], p.hof ? 'hof-text' : 'ce-text');
      }
    }
    setCell(p.y, p.x, p.hof ? '★' : '●', p.hof ? 'hof-text' : 'ce-text');
  }

  const yAxisW = Math.max(5, `#${botWR}`.length + 1);
  const yLabel = (r) => {
    if (r === 0) return `#${topWR}`.padStart(yAxisW);
    if (r === Math.floor(ROWS / 2)) return `#${Math.round((topWR + botWR) / 2)}`.padStart(yAxisW);
    if (r === ROWS - 1) return `#${botWR}`.padStart(yAxisW);
    return ' '.repeat(yAxisW);
  };

  const textLines = [];
  const htmlLines = [];
  for (let r = 0; r < ROWS; r++) {
    const lbl = yLabel(r);
    const tick = lbl.trim() ? '┤' : '│';
    const hofSuffix = r === hofRow ? ' HoF #200' : '';
    textLines.push(`${lbl} ${tick}${grid[r].map((c) => c.ch).join('')}${hofSuffix}`);
    const rowHtml = grid[r]
      .map((c) => (c.cls ? `<span class="${c.cls}">${escHtml(c.ch)}</span>` : escHtml(c.ch)))
      .join('');
    htmlLines.push(
      `<span class="muted">${escHtml(lbl)} ${tick}</span>${rowHtml}` +
      (hofSuffix ? `<span class="hof-text small">${escHtml(hofSuffix)}</span>` : ''),
    );
  }

  // X-axis line with ticks.
  const axisChars = Array(W).fill('─');
  for (const p of coords) axisChars[p.x] = '┴';
  const axisStr = `${' '.repeat(yAxisW)} └${axisChars.join('')}`;
  textLines.push(axisStr);
  htmlLines.push(`<span class="muted">${escHtml(axisStr)}</span>`);

  // Season labels centered under each tick.
  const labelRowChars = Array(W + 4).fill(' ');
  for (const p of coords) {
    const start = Math.max(0, p.x - Math.floor(p.label.length / 2));
    for (let k = 0; k < p.label.length; k++) labelRowChars[start + k] = p.label[k];
  }
  const xLabelStr = `${' '.repeat(yAxisW + 2)}${labelRowChars.join('').trimEnd()}`;
  textLines.push(xLabelStr);
  htmlLines.push(`<span class="muted">${escHtml(xLabelStr)}</span>`);

  return { text: textLines.join('\n'), html: htmlLines.join('\n') };
}

function parseColorClass(p) {
  if (p == null) return '';
  if (p >= 100) return 'p-gold';
  if (p >= 99) return 'p-pink';
  if (p >= 95) return 'p-orange';
  if (p >= 75) return 'p-purple';
  if (p >= 50) return 'p-blue';
  if (p >= 25) return 'p-green';
  return 'p-grey';
}

/**
 * Builds an ASCII performance progression graph (X = chronological raid tiers,
 * Y = Best avg % and Median avg % parses, 0–100%). Returns `{ text, html }` or null.
 */
export function buildPerfGraph(tiers, { charIndex = null, onlyCE = false, showBest = true, showMed = true } = {}) {
  if (!showBest && !showMed) return null;
  const pts = (tiers ?? [])
    .map((t) => {
      if (charIndex != null) {
        const pc = t.perChar?.[charIndex];
        if (!pc) return null;
        if (onlyCE && !pc.cuttingEdge) return null;
        const best = showBest && typeof pc.bestPerformanceAverage === 'number' ? pc.bestPerformanceAverage : null;
        const med = showMed && typeof pc.medianPerformanceAverage === 'number' ? pc.medianPerformanceAverage : null;
        if (best == null && med == null) return null;
        return { name: t.name, best, med };
      }
      if (onlyCE && !t.cuttingEdge) return null;
      const pcs = (t.perChar ?? []).filter((pc) => pc && (!onlyCE || pc.cuttingEdge));
      const bests = pcs.map((pc) => pc.bestPerformanceAverage).filter((x) => typeof x === 'number');
      const meds = pcs.map((pc) => pc.medianPerformanceAverage).filter((x) => typeof x === 'number');
      const best = showBest
        ? (bests.length ? Math.max(...bests) : (typeof t.bestPerformanceAverage === 'number' ? t.bestPerformanceAverage : null))
        : null;
      const med = showMed
        ? (meds.length ? Math.max(...meds) : (typeof t.medianPerformanceAverage === 'number' ? t.medianPerformanceAverage : null))
        : null;
      if (best == null && med == null) return null;
      return { name: t.name, best, med };
    })
    .filter(Boolean)
    .reverse();
  if (!pts.length) return null;

  const ROWS = 9;
  const STEP = 12;
  const LEFT = 5;
  const W = LEFT + Math.max(0, pts.length - 1) * STEP + 7;

  const allVals = pts.flatMap((p) => [p.best, p.med]).filter((x) => x != null);
  const minVal = Math.min(...allVals);
  const botPct = Math.max(0, Math.min(50, Math.floor((minVal - 10) / 10) * 10));
  const topPct = 100;
  const rowOf = (pct) => Math.max(0, Math.min(ROWS - 1, Math.round(((topPct - pct) / (topPct - botPct)) * (ROWS - 1))));

  const grid = Array.from({ length: ROWS }, () => Array.from({ length: W }, () => ({ ch: ' ', cls: '' })));
  const setCell = (r, c, ch, cls = '') => {
    if (r >= 0 && r < ROWS && c >= 0 && c < W) grid[r][c] = { ch, cls };
  };

  const drawSeries = (coords, lineCls, dotCh, { labelAbove = true } = {}) => {
    for (let i = 0; i < coords.length - 1; i++) {
      const a = coords[i];
      const b = coords[i + 1];
      if (!a || !b) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      for (let s = 1; s < dx; s++) {
        const x = a.x + s;
        const y = Math.round(a.y + (dy * s) / dx);
        const prevY = Math.round(a.y + (dy * (s - 1)) / dx);
        const ch = y === prevY ? '─' : y < prevY ? '╱' : '╲';
        if (grid[y][x].ch === ' ') setCell(y, x, ch, lineCls);
      }
    }
    for (const p of coords) {
      if (!p) continue;
      const cls = parseColorClass(p.val);
      const tag = `${Math.floor(p.val)}`;
      const labelRow = labelAbove
        ? (p.y > 0 ? p.y - 1 : Math.min(ROWS - 1, p.y + 1))
        : (p.y < ROWS - 1 ? p.y + 1 : Math.max(0, p.y - 1));
      const startX = Math.max(0, Math.min(W - tag.length, p.x - Math.floor(tag.length / 2)));
      for (let k = 0; k < tag.length; k++) {
        if (grid[labelRow][startX + k].ch === ' ') setCell(labelRow, startX + k, tag[k], cls);
      }
      setCell(p.y, p.x, dotCh, cls);
    }
  };

  const bestCoords = pts.map((p, i) => (p.best != null ? { x: LEFT + i * STEP, y: rowOf(p.best), val: p.best } : null));
  const medCoords = pts.map((p, i) => (p.med != null ? { x: LEFT + i * STEP, y: rowOf(p.med), val: p.med } : null));

  // Draw median first so best sits cleanly on top when overlapping.
  drawSeries(medCoords, 'perf-med-line', '◆', { labelAbove: false });
  drawSeries(bestCoords, 'wr-line', '●', { labelAbove: true });

  const yAxisW = 5;
  const yLabel = (r) => {
    if (r === 0) return `${topPct}%`.padStart(yAxisW);
    if (r === Math.floor(ROWS / 2)) return `${Math.round((topPct + botPct) / 2)}%`.padStart(yAxisW);
    if (r === ROWS - 1) return `${botPct}%`.padStart(yAxisW);
    return ' '.repeat(yAxisW);
  };

  const textLines = [];
  const htmlLines = [];
  for (let r = 0; r < ROWS; r++) {
    const lbl = yLabel(r);
    const tick = lbl.trim() ? '┤' : '│';
    textLines.push(`${lbl} ${tick}${grid[r].map((c) => c.ch).join('')}`);
    const rowHtml = grid[r]
      .map((c) => (c.cls ? `<span class="${c.cls}">${escHtml(c.ch)}</span>` : escHtml(c.ch)))
      .join('');
    htmlLines.push(`<span class="muted">${escHtml(lbl)} ${tick}</span>${rowHtml}`);
  }

  const axisChars = Array(W).fill('─');
  pts.forEach((_, i) => (axisChars[LEFT + i * STEP] = '┴'));
  const axisStr = `${' '.repeat(yAxisW)} └${axisChars.join('')}`;
  textLines.push(axisStr);
  htmlLines.push(`<span class="muted">${escHtml(axisStr)}</span>`);

  const labelRowChars = Array(W + 4).fill(' ');
  pts.forEach((p, i) => {
    const lbl = shortTierLabel(p.name, STEP - 1);
    const start = Math.max(0, LEFT + i * STEP - Math.floor(lbl.length / 2));
    for (let k = 0; k < lbl.length; k++) labelRowChars[start + k] = lbl[k];
  });
  const xLabelStr = `${' '.repeat(yAxisW + 2)}${labelRowChars.join('').trimEnd()}`;
  textLines.push(xLabelStr);
  htmlLines.push(`<span class="muted">${escHtml(xLabelStr)}</span>`);

  return { text: textLines.join('\n'), html: htmlLines.join('\n') };
}

export function toText(cv, { bosses = true } = {}) {
  const { characters, summary: s, tiers } = cv;
  const out = [];
  out.push(`Mythic raiding CV — ${characters.map((c) => c.name).join(', ')}`);
  out.push(`${s.mythicBossesKilled} Mythic bosses · ${s.raidTiers} raid tiers · ${s.cuttingEdges}x Cutting Edge`);
  out.push('', 'Characters:');
  characters.forEach((c, i) => {
    out.push(`  [${i + 1}] ${c.name.padEnd(14)} ${className(c.classID).padEnd(13)} ${c.server}-${c.region}  ` +
      `${c.summary.mythicBossesKilled} bosses, ${c.summary.cuttingEdges}x CE${c.hidden ? ' (hidden)' : ''}`);
  });
  for (const group of groupByExpansion(tiers)) {
    out.push('', `== ${group.expansion} ==`);
    for (const t of group.tiers) {
      const ce = t.cuttingEdge ? `  CE ${fmtDate(t.cuttingEdgeAt)}` : '';
      const per = characters.map((c, i) => `[${i + 1}] ${charProgress(t.perChar[i], t.progress.total)}`).join('  ');
      out.push(`  ${t.name.padEnd(34)} ${`${t.progress.killed}/${t.progress.total}M`.padStart(6)}${ce}   ${per}`);
      if (!bosses) continue;
      for (const b of t.bosses) {
        const marks = characters.map((c, i) => (b.perChar[i]?.killed ? '✔' : '·')).join('');
        const info = b.killed
          ? `${fmtDate(b.firstKillAt).padEnd(12)} best: ${fmtPct(b.bestPercent).padStart(3)}  med: ${fmtPct(b.medianPercent).padStart(3)}`
          : '';
        out.push(`      ${marks.padEnd(characters.length + 1)} ${b.name.padEnd(32)} ${info}`);
      }
    }
  }
  if (cv.mythicPlus?.length) {
    out.push('', '== Mythic+ Seasons ==');
    for (const m of cv.mythicPlus) {
      const top = m.bestTopPercent != null ? fmtTopPct(m.bestTopPercent).padStart(10) : ''.padStart(10);
      const per = characters.map((c, i) => {
        const pc = m.perChar[i];
        return `[${i + 1}] ${pc ? `${fmtScore(pc.score)}${pc.topPercent != null ? ` (${fmtTopPct(pc.topPercent)})` : ''}` : '—'}`;
      }).join('  ');
      out.push(`  ${m.name.padEnd(34)} ${fmtScore(m.bestScore).padStart(6)} ${top}   ${per}`);
    }
  }
  return out.join('\n') + '\n';
}
