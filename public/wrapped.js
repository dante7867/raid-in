// Spotify Wrapped-style Canvas 2D storyboard & GIF exporter for Raid[in].
// Pure ESM, zero external dependencies.

import { className, classColor, fmtDate, fmtPct, fmtScore, fmtTopPct, PROFILE_FIELDS, hasProfile } from './cv-format.js';
import { encodeGif } from './gif-encoder.js';

export const FORMATS = {
  landscape: { width: 800, height: 450, label: 'Landscape (800×450 · Discord)' },
  portrait: { width: 540, height: 960, label: 'Portrait (540×960 · Story)' },
};

const FONT = "'Cascadia Code', 'JetBrains Mono', 'Fira Code', Consolas, 'Courier New', monospace";

const C = {
  bg: '#080a08',
  card: '#0e120e',
  cardAlt: '#131913',
  border: '#2c3e2c',
  borderBright: '#496b49',
  text: '#d8e6d8',
  muted: '#768f76',
  accent: '#f8b700',
  term: '#4ade80',
  ce: '#ff8000',
  hof: '#e5cc80',
  medLine: '#3b82f6',
  hofLine: '#5c502c',
};

function parseColorHex(p) {
  if (p == null) return C.text;
  if (p >= 100) return '#e5cc80';
  if (p >= 99) return '#e268a8';
  if (p >= 95) return '#ff8000';
  if (p >= 75) return '#a335ee';
  if (p >= 50) return '#0070dd';
  if (p >= 25) return '#1eff00';
  return '#9d9d9d';
}

const clamp01 = (v) => Math.max(0, Math.min(1, v));
const easeOutCubic = (t) => 1 - (1 - clamp01(t)) ** 3;

function shortLabel(name, max = 11) {
  let s = String(name ?? '')
    .replace(/,\s*the\s+.*$/i, '')
    .replace(/^The\s+/i, '')
    .replace(/\s*\/\s*/g, '/')
    .trim();
  if (s.length <= max) return s;
  const words = s.split(/\s+/);
  if (words.length > 1) {
    const last = words[words.length - 1];
    if (last.length <= max && /^(Palace|Undermine|Omega|Incarnates|Domination|Ones|Sargeras|Citadel|Nighthold|Nightmare|Abyss)$/i.test(last)) {
      return last;
    }
  }
  return s.slice(0, max - 1) + '…';
}

function fitText(ctx, text, maxW) {
  const s = String(text ?? '');
  if (ctx.measureText(s).width <= maxW) return s;
  let lo = 0;
  let hi = s.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(s.slice(0, mid) + '…').width <= maxW) lo = mid;
    else hi = mid - 1;
  }
  return lo > 0 ? s.slice(0, lo) + '…' : '…';
}

function drawChrome(ctx, w, h, slideIdx, slideCount, slideProgress, sectionTitle) {
  // Background
  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, w, h);

  // Subtle CRT scanlines
  ctx.fillStyle = 'rgba(0, 0, 0, 0.22)';
  for (let y = 0; y < h; y += 3) ctx.fillRect(0, y, w, 1);

  const pad = w >= 700 ? 28 : 22;

  // Spotify Wrapped / Stories progress segments at top
  const barY = 14;
  const gap = 6;
  const segW = (w - pad * 2 - gap * (slideCount - 1)) / slideCount;
  for (let i = 0; i < slideCount; i++) {
    const x = pad + i * (segW + gap);
    ctx.fillStyle = C.border;
    ctx.fillRect(x, barY, segW, 3);
    if (i < slideIdx) {
      ctx.fillStyle = C.term;
      ctx.fillRect(x, barY, segW, 3);
    } else if (i === slideIdx) {
      ctx.fillStyle = C.accent;
      ctx.fillRect(x, barY, segW * clamp01(slideProgress), 3);
    }
  }

  // Main terminal frame
  const fx = pad;
  const fy = 30;
  const fw = w - pad * 2;
  const fh = h - fy - 28;

  ctx.fillStyle = C.card;
  ctx.fillRect(fx, fy, fw, fh);
  ctx.strokeStyle = C.borderBright;
  ctx.lineWidth = 1;
  ctx.strokeRect(fx + 0.5, fy + 0.5, fw - 1, fh - 1);

  // Corner '+' markers
  ctx.font = `700 14px ${FONT}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  for (const [cx, cy] of [[fx, fy], [fx + fw, fy + fh]]) {
    ctx.fillStyle = C.bg;
    ctx.fillRect(cx - 6, cy - 7, 12, 14);
    ctx.fillStyle = C.term;
    ctx.fillText('+', cx, cy);
  }

  // Header strip inside frame
  const headerY = fy + 24;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.font = `700 ${w >= 700 ? 14 : 13}px ${FONT}`;
  ctx.fillStyle = C.borderBright;
  ctx.fillText('┌─[ ', fx + 16, headerY);
  const p1 = ctx.measureText('┌─[ ').width;
  ctx.fillStyle = C.term;
  ctx.fillText(sectionTitle, fx + 16 + p1, headerY);
  const p2 = ctx.measureText(sectionTitle).width;
  ctx.fillStyle = C.borderBright;
  ctx.fillText(' ]', fx + 16 + p1 + p2, headerY);

  ctx.textAlign = 'right';
  ctx.font = `700 12px ${FONT}`;
  ctx.fillStyle = C.accent;
  ctx.fillText('RAID[IN] // WRAPPED', fx + fw - 16, headerY);

  // Dashed divider under header
  ctx.save();
  ctx.strokeStyle = C.border;
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(fx + 14, fy + 40);
  ctx.lineTo(fx + fw - 14, fy + 40);
  ctx.stroke();
  ctx.restore();

  // Footer
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `11px ${FONT}`;
  ctx.fillStyle = C.muted;
  ctx.fillText(`─── ${slideIdx + 1} / ${slideCount} // MYTHIC RAIDING & M+ RECAP ───`, w / 2, h - 14);

  return { x: fx + 20, y: fy + 52, w: fw - 40, h: fh - 64 };
}

function drawDashedBox(ctx, x, y, w, h, borderColor = C.borderBright, bg = C.bg) {
  ctx.fillStyle = bg;
  ctx.fillRect(x, y, w, h);
  ctx.save();
  ctx.strokeStyle = borderColor;
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 3]);
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  ctx.restore();
}

function getWrPoints(tiers) {
  return (tiers ?? [])
    .filter((t) => typeof t.ceWorldRank === 'number' && t.ceWorldRank > 0)
    .slice()
    .reverse()
    .map((t) => ({ name: t.name, wr: t.ceWorldRank, hof: Boolean(t.ceHallOfFame) }));
}

function getPerfPoints(tiers, { onlyCE = false } = {}) {
  return (tiers ?? [])
    .map((t) => {
      if (onlyCE && !t.cuttingEdge) return null;
      const pcs = (t.perChar ?? []).filter((pc) => pc && (!onlyCE || pc.cuttingEdge));
      const bests = pcs.map((pc) => pc.bestPerformanceAverage).filter((x) => typeof x === 'number');
      const meds = pcs.map((pc) => pc.medianPerformanceAverage).filter((x) => typeof x === 'number');
      const best = bests.length ? Math.max(...bests) : (typeof t.bestPerformanceAverage === 'number' ? t.bestPerformanceAverage : null);
      const med = meds.length ? Math.max(...meds) : (typeof t.medianPerformanceAverage === 'number' ? t.medianPerformanceAverage : null);
      if (best == null && med == null) return null;
      return { name: t.name, best, med };
    })
    .filter(Boolean)
    .reverse();
}

/**
 * Builds the ordered list of Wrapped slides for a combined CV.
 * Pure function — skips sections that have no data or are toggled off.
 */
export function buildSlides(cv, profile = null, options = {}) {
  const {
    showWR = true,
    showWrGraph = true,
    showPerfGraph = true,
    showMplus = true,
    showProfile = true,
    onlyCE = false,
    slideSeconds = null,
    slideEnabled = null,
    slideDurations = null,
  } = options;

  const chars = cv?.characters ?? [];
  const s = cv?.summary ?? {};
  const tiers = (cv?.tiers ?? []).filter((t) => !onlyCE || t.cuttingEdge);
  const slides = [];

  // 1. Intro
  slides.push({
    id: 'intro',
    title: 'RAIDER PROFILE',
    animateMs: 900,
    holdMs: 1700,
    draw(ctx, t, box, w, h) {
      const e = easeOutCubic(t);
      const isPortrait = h > w;
      const cx = box.x + box.w / 2;

      // Typewriter prompt
      const prompt = '$ raid-in --wrapped --mythic';
      const typed = prompt.slice(0, Math.max(1, Math.round(prompt.length * clamp01(t * 1.6))));
      const promptY = box.y + (isPortrait ? 38 : 20);
      const metaY = box.y + box.h - (isPortrait ? 105 : 68);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `13px ${FONT}`;
      ctx.fillStyle = C.muted;
      ctx.fillText(typed + (t < 0.7 ? '█' : ''), cx, promptY);

      // Auto-sized character names in class colors (all characters fit)
      const availTop = promptY + 22;
      const availBot = metaY - 22;
      const availH = Math.max(60, availBot - availTop);
      const useTwoCols = !isPortrait && chars.length > 7;
      const cols = useTwoCols ? 2 : 1;
      const rows = Math.max(1, Math.ceil(chars.length / cols));
      const colW = (box.w - (cols === 2 ? 28 : 16)) / cols;

      const maxCap = chars.length <= 2 ? (isPortrait ? 40 : 42) : chars.length <= 4 ? 34 : 30;
      let nameSize = Math.min(maxCap, Math.floor((availH / rows) * 0.72));
      nameSize = Math.max(12, nameSize);
      while (nameSize > 12) {
        ctx.font = `700 ${nameSize}px ${FONT}`;
        const tooWide = chars.some((c) => ctx.measureText(c.name).width > colW);
        if (!tooWide) break;
        nameSize--;
      }

      const lineH = Math.min(availH / rows, Math.round(nameSize * 1.32));
      const blockH = rows * lineH;
      const startY = availTop + (availH - blockH) / 2 + lineH / 2;

      ctx.save();
      ctx.globalAlpha = clamp01(e * 1.3);
      ctx.font = `700 ${nameSize}px ${FONT}`;
      chars.forEach((c, i) => {
        const col = useTwoCols ? i % 2 : 0;
        const row = useTwoCols ? Math.floor(i / 2) : i;
        const rowCount = useTwoCols && row === rows - 1 && chars.length % 2 === 1 ? 1 : cols;
        const x = rowCount === 1
          ? cx
          : box.x + (col === 0 ? colW / 2 + 4 : box.w - colW / 2 - 4);
        const y = startY + row * lineH + (1 - e) * 16;
        ctx.fillStyle = classColor(c.classID);
        ctx.fillText(fitText(ctx, c.name, colW), x, y);
      });

      // Guilds & realms
      const guilds = [...new Set(chars.map((c) => c.guild).filter(Boolean))];
      const realms = [...new Set(chars.map((c) => `${c.server}-${c.region}`))];

      if (guilds.length) {
        ctx.font = `700 ${isPortrait ? 18 : 16}px ${FONT}`;
        ctx.fillStyle = C.accent;
        ctx.fillText(fitText(ctx, guilds.map((g) => `<${g}>`).join(' · '), box.w - 20), cx, metaY);
      }

      ctx.font = `${isPortrait ? 14 : 13}px ${FONT}`;
      ctx.fillStyle = C.text;
      ctx.fillText(fitText(ctx, realms.join(' · '), box.w - 20), cx, metaY + 24);

      if (s.firstKillAt) {
        ctx.font = `12px ${FONT}`;
        ctx.fillStyle = C.muted;
        const span = `${fmtDate(s.firstKillAt)}  →  ${fmtDate(s.lastKillAt)}  ·  ${(s.expansions ?? []).length} expansion${(s.expansions ?? []).length === 1 ? '' : 's'}`;
        ctx.fillText(fitText(ctx, span, box.w - 20), cx, metaY + 48);
      }
      ctx.restore();
    },
  });

  // 2. Career Totals
  slides.push({
    id: 'totals',
    title: 'CAREER TOTALS',
    animateMs: 1100,
    holdMs: 1900,
    draw(ctx, t, box, w, h) {
      const e = easeOutCubic(t);
      const isPortrait = h > w;
      const cards = [
        { label: 'MYTHIC BOSSES', val: s.mythicBossesKilled ?? 0, fmt: (v) => String(Math.round(v)), color: C.text },
        { label: 'RAID TIERS', val: s.raidTiers ?? 0, fmt: (v) => String(Math.round(v)), color: C.text },
        { label: 'CUTTING EDGE', val: s.cuttingEdges ?? 0, fmt: (v) => String(Math.round(v)), color: C.ce },
        { label: 'TOTAL KILLS', val: s.totalKills ?? 0, fmt: (v) => Math.round(v).toLocaleString('en-US'), color: C.term },
      ];
      if ((s.hallOfFames ?? 0) > 0) {
        cards.push({ label: 'HALL OF FAME', val: s.hallOfFames, fmt: (v) => String(Math.round(v)), color: C.hof });
      }
      if (showWR && s.bestWorldRank != null) {
        cards.push({
          label: 'BEST WORLD RANK',
          val: s.bestWorldRank,
          fmt: (v) => `#${Math.max(1, Math.round(v))}`,
          color: s.bestWorldRank <= 200 ? C.hof : C.ce,
        });
      }
      if (s.bestAvg != null) {
        cards.push({
          label: 'BEST AVG PARSE',
          val: s.bestAvg,
          fmt: (v) => `${Math.floor(v)}%`,
          color: parseColorHex(s.bestAvg),
        });
      }
      if (showMplus && s.bestMplusScore != null) {
        cards.push({
          label: 'BEST M+ SCORE',
          val: s.bestMplusScore,
          fmt: (v) => fmtScore(v),
          color: parseColorHex(s.bestMplusTopPercent != null ? 100 - s.bestMplusTopPercent : 80),
        });
      }

      const shown = cards.slice(0, isPortrait ? 8 : 6);
      const cols = isPortrait ? 2 : 3;
      const rows = Math.ceil(shown.length / cols);
      const gap = isPortrait ? 14 : 16;
      const cellW = (box.w - gap * (cols - 1)) / cols;
      const cellH = Math.min(isPortrait ? 130 : 122, (box.h - gap * (rows - 1) - 16) / rows);
      const totalH = rows * cellH + (rows - 1) * gap;
      const startY = box.y + (box.h - totalH) / 2;

      shown.forEach((card, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        const x = box.x + col * (cellW + gap);
        const y = startY + row * (cellH + gap);

        const localT = clamp01((t - idx * 0.06) / 0.65);
        const localE = easeOutCubic(localT);

        drawDashedBox(ctx, x, y, cellW, cellH);

        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = `700 ${isPortrait ? 12 : 11}px ${FONT}`;
        ctx.fillStyle = C.muted;
        ctx.fillText(card.label, x + cellW / 2, y + cellH * 0.30);

        ctx.font = `700 ${isPortrait ? 34 : 36}px ${FONT}`;
        ctx.fillStyle = card.color;
        ctx.fillText(card.fmt(card.val * localE), x + cellW / 2, y + cellH * 0.66);
      });

      // Subtle expansion line at bottom if room
      if (isPortrait && s.expansions?.length) {
        ctx.textAlign = 'center';
        ctx.font = `12px ${FONT}`;
        ctx.fillStyle = C.muted;
        ctx.globalAlpha = e;
        ctx.fillText(fitText(ctx, s.expansions.join(' · '), box.w), box.x + box.w / 2, box.y + box.h - 14);
        ctx.globalAlpha = 1;
      }
    },
  });

  // 3. Character Roster Breakdown (if 2+ characters)
  if (chars.length > 1) {
    slides.push({
      id: 'roster',
      title: 'CHARACTER ROSTER',
      animateMs: 1000,
      holdMs: 2000,
      draw(ctx, t, box, w, h) {
        const isPortrait = h > w;
        const shown = chars.slice(0, isPortrait ? 7 : 5);
        const maxBosses = Math.max(1, ...shown.map((c) => c.summary?.mythicBossesKilled ?? 0));
        const rowH = Math.min(isPortrait ? 88 : 54, (box.h - 16) / shown.length);
        const startY = box.y + (box.h - rowH * shown.length) / 2;

        shown.forEach((c, i) => {
          const y = startY + i * rowH;
          const localE = easeOutCubic(clamp01((t - i * 0.08) / 0.7));
          const col = classColor(c.classID);
          const bosses = c.summary?.mythicBossesKilled ?? 0;
          const ce = c.summary?.cuttingEdges ?? 0;
          const bestAvg = c.stats?.bestAvg;

          // Name + class + stats line
          ctx.textBaseline = 'middle';
          ctx.textAlign = 'left';
          ctx.font = `700 ${isPortrait ? 16 : 15}px ${FONT}`;
          ctx.fillStyle = col;
          const nameY = y + (isPortrait ? 20 : 14);
          ctx.fillText(fitText(ctx, c.name, box.w * 0.45), box.x, nameY);

          const nameW = ctx.measureText(fitText(ctx, c.name, box.w * 0.45)).width;
          ctx.font = `12px ${FONT}`;
          ctx.fillStyle = C.muted;
          ctx.fillText(` ${className(c.classID)}`, box.x + nameW + 4, nameY);

          // Right-aligned stat summary
          ctx.textAlign = 'right';
          const parts = [`${bosses} bosses`, `${ce}× CE`];
          if (bestAvg != null) parts.push(`${fmtPct(bestAvg)}% avg`);
          ctx.font = `12px ${FONT}`;
          ctx.fillStyle = C.text;
          ctx.fillText(parts.join(' · '), box.x + box.w, nameY);

          // Progress bar
          const barY = y + (isPortrait ? 42 : 30);
          const barH = isPortrait ? 16 : 12;
          ctx.fillStyle = C.bg;
          ctx.fillRect(box.x, barY, box.w, barH);
          ctx.strokeStyle = C.border;
          ctx.strokeRect(box.x + 0.5, barY + 0.5, box.w - 1, barH - 1);

          const fillW = Math.max(4, (box.w - 2) * (bosses / maxBosses) * localE);
          ctx.fillStyle = col;
          ctx.fillRect(box.x + 1, barY + 1, fillW, barH - 2);
        });
      },
    });
  }

  // 4. Animated World Rank Progression Graph
  const wrPts = showWR && showWrGraph ? getWrPoints(tiers) : [];
  if (wrPts.length >= 2) {
    slides.push({
      id: 'wr-graph',
      title: 'WORLD RANK PROGRESSION',
      animateMs: 1200,
      holdMs: 2100,
      draw(ctx, t, box, w, h) {
        const e = easeOutCubic(t);
        const isPortrait = h > w;
        const pts = wrPts.slice(-(isPortrait ? 6 : 9));

        const padL = 56;
        const padR = 24;
        const padT = isPortrait ? 80 : 30;
        const padB = isPortrait ? 110 : 58;
        const gx = box.x + padL;
        const gy = box.y + padT;
        const gw = box.w - padL - padR;
        const gh = box.h - padT - padB;

        const ranks = pts.map((p) => p.wr);
        const minWR = Math.min(...ranks);
        const maxWR = Math.max(...ranks);
        const topWR = minWR <= 200 ? 1 : Math.max(1, Math.floor((minWR * 0.75) / 50) * 50);
        const botWR = Math.max(topWR + 100, Math.ceil((maxWR * 1.15) / 100) * 100);
        const yOf = (wr) => gy + ((wr - topWR) / (botWR - topWR)) * gh;
        const xOf = (i) => gx + (pts.length === 1 ? gw / 2 : (i / (pts.length - 1)) * gw);

        // Axes
        ctx.strokeStyle = C.borderBright;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(gx, gy);
        ctx.lineTo(gx, gy + gh);
        ctx.lineTo(gx + gw, gy + gh);
        ctx.stroke();

        // Y-axis labels
        ctx.font = `12px ${FONT}`;
        ctx.fillStyle = C.muted;
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        for (const [val, y] of [[topWR, gy], [Math.round((topWR + botWR) / 2), gy + gh / 2], [botWR, gy + gh]]) {
          ctx.fillText(`#${val}`, gx - 8, y);
        }

        // HoF #200 dashed reference line
        if (topWR <= 200 && botWR >= 200) {
          const hy = yOf(200);
          ctx.save();
          ctx.strokeStyle = C.hofLine;
          ctx.setLineDash([5, 5]);
          ctx.beginPath();
          ctx.moveTo(gx, hy);
          ctx.lineTo(gx + gw, hy);
          ctx.stroke();
          ctx.restore();
          ctx.textAlign = 'right';
          ctx.fillStyle = C.hof;
          ctx.font = `11px ${FONT}`;
          ctx.fillText('HoF #200', gx + gw, hy - 10);
        }

        const coords = pts.map((p, i) => ({ x: xOf(i), y: yOf(p.wr), ...p }));

        // Animated connecting line (reveal left-to-right)
        const revealX = gx + gw * e;
        ctx.save();
        ctx.beginPath();
        ctx.rect(gx - 2, gy - 30, (revealX - gx) + 4, gh + 60);
        ctx.clip();
        ctx.strokeStyle = C.term;
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        coords.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
        ctx.stroke();
        ctx.restore();

        // Points + labels
        coords.forEach((p, i) => {
          const show = i / Math.max(1, coords.length - 1) <= e + 0.02;
          // X-axis label
          ctx.textAlign = 'center';
          ctx.textBaseline = 'top';
          ctx.font = `11px ${FONT}`;
          ctx.fillStyle = C.muted;
          ctx.fillText(shortLabel(p.name, isPortrait ? 8 : 10), p.x, gy + gh + 10);

          if (!show) return;
          ctx.fillStyle = p.hof ? C.hof : C.ce;
          ctx.beginPath();
          ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2);
          ctx.fill();

          ctx.textBaseline = 'bottom';
          ctx.font = `700 12px ${FONT}`;
          ctx.fillText(`#${p.wr}`, p.x, p.y - 9);
        });

        // Legend
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.font = `12px ${FONT}`;
        ctx.fillStyle = C.muted;
        ctx.fillText('Higher is better · ● Cutting Edge · Gold = Hall of Fame', gx, box.y + box.h - 10);
      },
    });
  }

  // 5. Animated Performance Progression Graph
  const perfPts = showPerfGraph ? getPerfPoints(tiers, { onlyCE }) : [];
  if (perfPts.length >= 2) {
    slides.push({
      id: 'perf-graph',
      title: 'PERFORMANCE PROGRESSION',
      animateMs: 1200,
      holdMs: 2100,
      draw(ctx, t, box, w, h) {
        const e = easeOutCubic(t);
        const isPortrait = h > w;
        const pts = perfPts.slice(-(isPortrait ? 6 : 9));

        const padL = 48;
        const padR = 24;
        const padT = isPortrait ? 80 : 30;
        const padB = isPortrait ? 110 : 58;
        const gx = box.x + padL;
        const gy = box.y + padT;
        const gw = box.w - padL - padR;
        const gh = box.h - padT - padB;

        const allVals = pts.flatMap((p) => [p.best, p.med]).filter((x) => x != null);
        const botPct = Math.max(0, Math.min(50, Math.floor((Math.min(...allVals) - 10) / 10) * 10));
        const topPct = 100;
        const yOf = (pct) => gy + ((topPct - pct) / (topPct - botPct)) * gh;
        const xOf = (i) => gx + (pts.length === 1 ? gw / 2 : (i / (pts.length - 1)) * gw);

        // Axes
        ctx.strokeStyle = C.borderBright;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(gx, gy);
        ctx.lineTo(gx, gy + gh);
        ctx.lineTo(gx + gw, gy + gh);
        ctx.stroke();

        // Y labels
        ctx.font = `12px ${FONT}`;
        ctx.fillStyle = C.muted;
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        for (const [val, y] of [[topPct, gy], [Math.round((topPct + botPct) / 2), gy + gh / 2], [botPct, gy + gh]]) {
          ctx.fillText(`${val}%`, gx - 8, y);
        }

        const drawLine = (series, strokeColor) => {
          const valid = series.filter(Boolean);
          if (valid.length < 2) return;
          ctx.save();
          ctx.beginPath();
          ctx.rect(gx - 2, gy - 30, gw * e + 4, gh + 60);
          ctx.clip();
          ctx.strokeStyle = strokeColor;
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          valid.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
          ctx.stroke();
          ctx.restore();
        };

        const bestSeries = pts.map((p, i) => (p.best != null ? { x: xOf(i), y: yOf(p.best), val: p.best } : null));
        const medSeries = pts.map((p, i) => (p.med != null ? { x: xOf(i), y: yOf(p.med), val: p.med } : null));

        drawLine(medSeries, C.medLine);
        drawLine(bestSeries, C.term);

        pts.forEach((p, i) => {
          const x = xOf(i);
          ctx.textAlign = 'center';
          ctx.textBaseline = 'top';
          ctx.font = `11px ${FONT}`;
          ctx.fillStyle = C.muted;
          ctx.fillText(shortLabel(p.name, isPortrait ? 8 : 10), x, gy + gh + 10);

          const show = i / Math.max(1, pts.length - 1) <= e + 0.02;
          if (!show) return;

          const mp = medSeries[i];
          if (mp) {
            ctx.fillStyle = parseColorHex(mp.val);
            ctx.beginPath();
            ctx.moveTo(mp.x, mp.y - 4.5);
            ctx.lineTo(mp.x + 4.5, mp.y);
            ctx.lineTo(mp.x, mp.y + 4.5);
            ctx.lineTo(mp.x - 4.5, mp.y);
            ctx.closePath();
            ctx.fill();
            ctx.textBaseline = 'top';
            ctx.font = `11px ${FONT}`;
            ctx.fillText(fmtPct(mp.val), mp.x, mp.y + 7);
          }

          const bp = bestSeries[i];
          if (bp) {
            ctx.fillStyle = parseColorHex(bp.val);
            ctx.beginPath();
            ctx.arc(bp.x, bp.y, 4.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.textBaseline = 'bottom';
            ctx.font = `700 12px ${FONT}`;
            ctx.fillText(fmtPct(bp.val), bp.x, bp.y - 8);
          }
        });

        // Legend
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.font = `12px ${FONT}`;
        ctx.fillStyle = C.term;
        ctx.fillText('● Best avg %', gx, box.y + box.h - 10);
        ctx.fillStyle = C.medLine;
        ctx.fillText('◆ Median avg %', gx + 125, box.y + box.h - 10);
      },
    });
  }

  // 6. Mythic+ Highlight (if M+ data exists)
  if (showMplus && cv?.mythicPlus?.length) {
    slides.push({
      id: 'mplus',
      title: 'MYTHIC+ HIGHLIGHTS',
      animateMs: 1000,
      holdMs: 1900,
      draw(ctx, t, box, w, h) {
        const e = easeOutCubic(t);
        const isPortrait = h > w;
        const seasons = cv.mythicPlus.slice(0, isPortrait ? 6 : 4);
        const heroScore = s.bestMplusScore ?? seasons[0]?.bestScore ?? 0;
        const heroTop = s.bestMplusTopPercent;
        const heroColor = seasons.find((m) => m.bestScore === heroScore)?.bestColor
          || parseColorHex(heroTop != null ? 100 - heroTop : 85);

        const heroH = isPortrait ? 180 : 108;
        drawDashedBox(ctx, box.x, box.y + 6, box.w, heroH);

        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = `700 12px ${FONT}`;
        ctx.fillStyle = C.muted;
        ctx.fillText('PEAK MYTHIC+ RATING (RAIDER.IO)', box.x + box.w / 2, box.y + 6 + heroH * 0.24);

        ctx.font = `700 ${isPortrait ? 52 : 44}px ${FONT}`;
        ctx.fillStyle = heroColor;
        ctx.fillText(fmtScore(heroScore * e), box.x + box.w / 2, box.y + 6 + heroH * 0.60);

        if (heroTop != null) {
          ctx.font = `700 13px ${FONT}`;
          ctx.fillStyle = C.accent;
          ctx.fillText(fmtTopPct(heroTop), box.x + box.w / 2, box.y + 6 + heroH * 0.86);
        }

        // Season list
        const listY = box.y + heroH + 26;
        const rowH = Math.min(isPortrait ? 64 : 42, (box.y + box.h - listY - 8) / Math.max(1, seasons.length));
        seasons.forEach((m, i) => {
          const y = listY + i * rowH;
          const localE = easeOutCubic(clamp01((t - i * 0.08) / 0.7));
          ctx.save();
          ctx.globalAlpha = localE;
          ctx.textBaseline = 'middle';
          ctx.textAlign = 'left';
          ctx.font = `700 ${isPortrait ? 14 : 13}px ${FONT}`;
          ctx.fillStyle = C.text;
          ctx.fillText(fitText(ctx, m.name, box.w * 0.56), box.x + 6, y + rowH / 2);

          ctx.textAlign = 'right';
          const br = m.bestBracket ?? (m.bestTopPercent != null ? fmtTopPct(m.bestTopPercent) : '');
          ctx.fillStyle = m.bestColor || C.term;
          ctx.fillText(`${fmtScore(m.bestScore)}${br ? `  [${br}]` : ''}`, box.x + box.w - 6, y + rowH / 2);

          ctx.strokeStyle = C.border;
          ctx.beginPath();
          ctx.moveTo(box.x, y + rowH - 1);
          ctx.lineTo(box.x + box.w, y + rowH - 1);
          ctx.stroke();
          ctx.restore();
        });
      },
    });
  }

  // 7. Final Shareable Summary Card
  slides.push({
    id: 'summary',
    title: 'SUMMARY CARD',
    animateMs: 800,
    holdMs: 3200,
    draw(ctx, t, box, w, h) {
      const e = easeOutCubic(t);
      const isPortrait = h > w;

      ctx.save();
      ctx.globalAlpha = clamp01(e * 1.4);

      // Character names strip
      let curY = box.y + 14;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = `700 ${isPortrait ? 22 : 20}px ${FONT}`;
      let curX = box.x;
      chars.slice(0, 5).forEach((c, i) => {
        if (i > 0) {
          ctx.fillStyle = C.muted;
          const sep = ' & ';
          if (curX + ctx.measureText(sep + c.name).width > box.x + box.w) {
            curX = box.x;
            curY += 26;
          } else {
            ctx.fillText(sep, curX, curY);
            curX += ctx.measureText(sep).width;
          }
        }
        ctx.fillStyle = classColor(c.classID);
        ctx.fillText(c.name, curX, curY);
        curX += ctx.measureText(c.name).width;
      });

      curY += 26;

      // Key stat pills row
      const pills = [
        { k: 'CE', v: String(s.cuttingEdges ?? 0), c: C.ce },
        ...(s.hallOfFames > 0 ? [{ k: 'HoF', v: String(s.hallOfFames), c: C.hof }] : []),
        ...(showWR && s.bestWorldRank != null ? [{ k: 'BEST WR', v: `#${s.bestWorldRank}`, c: s.bestWorldRank <= 200 ? C.hof : C.ce }] : []),
        { k: 'BOSSES', v: String(s.mythicBossesKilled ?? 0), c: C.text },
        ...(s.bestAvg != null ? [{ k: 'BEST AVG', v: `${fmtPct(s.bestAvg)}%`, c: parseColorHex(s.bestAvg) }] : []),
        ...(showMplus && s.bestMplusScore != null ? [{ k: 'BEST M+', v: fmtScore(s.bestMplusScore), c: C.term }] : []),
      ];

      const pillCols = isPortrait ? Math.min(3, pills.length) : pills.length;
      const pillGap = 8;
      const pillW = (box.w - pillGap * (pillCols - 1)) / pillCols;
      const pillH = isPortrait ? 64 : 58;
      pills.forEach((p, idx) => {
        const col = idx % pillCols;
        const row = Math.floor(idx / pillCols);
        const px = box.x + col * (pillW + pillGap);
        const py = curY + row * (pillH + pillGap);
        drawDashedBox(ctx, px, py, pillW, pillH);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = `700 10px ${FONT}`;
        ctx.fillStyle = C.muted;
        ctx.fillText(p.k, px + pillW / 2, py + 18);
        ctx.font = `700 ${isPortrait ? 20 : 19}px ${FONT}`;
        ctx.fillStyle = p.c;
        ctx.fillText(p.v, px + pillW / 2, py + 41);
      });

      const pillRows = Math.ceil(pills.length / pillCols);
      curY += pillRows * pillH + (pillRows - 1) * pillGap + 18;

      // Recent tiers list (fill all available space; summarize overflow on last row)
      const hasProf = showProfile && hasProfile(profile);
      const profH = hasProf ? (isPortrait ? 90 : 54) : 0;
      const rowH = 22;
      const availH = box.y + box.h - curY - profH - 4;
      const maxRows = Math.max(1, Math.floor((availH - 18) / rowH));
      const overflow = tiers.length > maxRows;
      const shownTiers = overflow ? tiers.slice(0, maxRows - 1) : tiers;
      const restTiers = overflow ? tiers.slice(maxRows - 1) : [];

      ctx.textAlign = 'left';
      ctx.font = `700 11px ${FONT}`;
      ctx.fillStyle = C.term;
      ctx.fillText(overflow ? 'RECENT MYTHIC TIERS' : 'MYTHIC TIERS', box.x, curY);
      curY += 18;

      shownTiers.forEach((tier) => {
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';
        ctx.font = `12px ${FONT}`;
        ctx.fillStyle = C.text;
        ctx.fillText(fitText(ctx, tier.name, box.w * 0.58), box.x, curY);

        ctx.textAlign = 'right';
        const ceBit = tier.cuttingEdge
          ? ` CE${showWR && tier.ceWorldRank ? ` #${tier.ceWorldRank}` : ''}${tier.ceHallOfFame ? ' ★' : ''}`
          : '';
        ctx.fillStyle = tier.cuttingEdge ? (tier.ceHallOfFame ? C.hof : C.ce) : C.muted;
        ctx.fillText(`${tier.progress.killed}/${tier.progress.total}M${ceBit}`, box.x + box.w, curY);
        curY += rowH;
      });

      if (overflow) {
        const restBosses = restTiers.reduce((sum, t) => sum + (t.progress?.killed ?? 0), 0);
        const restCE = restTiers.filter((t) => t.cuttingEdge).length;
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';
        ctx.font = `italic 12px ${FONT}`;
        ctx.fillStyle = C.muted;
        ctx.fillText(`… +${restTiers.length} earlier tier${restTiers.length === 1 ? '' : 's'}`, box.x, curY);

        ctx.textAlign = 'right';
        ctx.font = `12px ${FONT}`;
        ctx.fillStyle = restCE > 0 ? C.ce : C.muted;
        ctx.fillText(`${restBosses}M bosses${restCE > 0 ? ` · ${restCE}× CE` : ''}`, box.x + box.w, curY);
      }

      // Applicant info footer
      if (hasProf) {
        const items = PROFILE_FIELDS
          .filter(([k]) => k !== 'links' && k !== 'notes')
          .map(([, label], idx, arr) => {
            const [k] = PROFILE_FIELDS.filter(([f]) => f !== 'links' && f !== 'notes')[idx];
            const v = String(profile[k] ?? '').trim();
            return v ? `${label}: ${v}` : null;
          })
          .filter(Boolean);
        if (items.length) {
          const py = box.y + box.h - profH;
          drawDashedBox(ctx, box.x, py, box.w, profH - 2, C.border, C.cardAlt);
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.font = `12px ${FONT}`;
          ctx.fillStyle = C.accent;
          if (isPortrait) {
            items.slice(0, 3).forEach((line, i) => {
              ctx.fillText(fitText(ctx, line, box.w - 20), box.x + 10, py + 22 + i * 24);
            });
          } else {
            ctx.fillText(fitText(ctx, items.join('  ·  '), box.w - 20), box.x + 12, py + (profH - 2) / 2);
          }
        }
      }

      ctx.restore();
    },
  });

  const filtered = slideEnabled
    ? slides.filter((slide) => slideEnabled[slide.id] !== false)
    : slides;

  for (const slide of filtered) {
    const customSec = slideDurations?.[slide.id] ?? slideSeconds;
    if (typeof customSec === 'number' && Number.isFinite(customSec) && customSec > 0) {
      const targetMs = Math.max(1000, Math.round(customSec * 1000));
      slide.animateMs = Math.min(slide.animateMs, Math.round(targetMs * 0.45));
      slide.holdMs = Math.max(200, targetMs - slide.animateMs);
    }
  }

  return filtered;
}

/**
 * Renders a single frame of a slide onto `ctx`.
 */
function renderSlideFrame(ctx, w, h, slides, slideIdx, t, slideProgress) {
  const slide = slides[slideIdx];
  const box = drawChrome(ctx, w, h, slideIdx, slides.length, slideProgress, slide.title);
  slide.draw(ctx, t, box, w, h);
}

/**
 * Interactive 60fps Canvas preview player for the modal.
 */
export function createWrappedPlayer(canvas, cv, profile = null, options = {}) {
  const fmt = FORMATS[options.format] ?? FORMATS.landscape;
  canvas.width = fmt.width;
  canvas.height = fmt.height;
  const ctx = canvas.getContext('2d');
  const slides = buildSlides(cv, profile, options);
  const totalMs = slides.reduce((sum, s) => sum + s.animateMs + s.holdMs, 0);

  let rafId = null;
  let playing = true;
  let elapsed = 0;
  let lastTs = null;

  function drawAt(ms) {
    if (!slides.length) return;
    let rem = totalMs > 0 ? ms % totalMs : 0;
    let idx = 0;
    for (let i = 0; i < slides.length; i++) {
      const dur = slides[i].animateMs + slides[i].holdMs;
      if (rem < dur || i === slides.length - 1) {
        idx = i;
        break;
      }
      rem -= dur;
    }
    const s = slides[idx];
    const dur = s.animateMs + s.holdMs;
    const t = s.animateMs > 0 ? clamp01(rem / s.animateMs) : 1;
    renderSlideFrame(ctx, fmt.width, fmt.height, slides, idx, t, clamp01(rem / dur));
  }

  function tick(ts) {
    if (lastTs != null && playing) elapsed += ts - lastTs;
    lastTs = ts;
    drawAt(elapsed);
    if (playing) rafId = requestAnimationFrame(tick);
  }

  if (slides.length) {
    drawAt(0);
    rafId = requestAnimationFrame(tick);
  }

  return {
    slides,
    isPlaying: () => playing,
    toggle() {
      playing = !playing;
      lastTs = null;
      if (playing) rafId = requestAnimationFrame(tick);
      else if (rafId) cancelAnimationFrame(rafId);
      return playing;
    },
    restart() {
      elapsed = 0;
      lastTs = null;
      playing = true;
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(tick);
    },
    destroy() {
      playing = false;
      if (rafId) cancelAnimationFrame(rafId);
    },
  };
}

/**
 * Renders the Wrapped animation to a GIF89a Blob using variable frame delays
 * (15fps during animations, single long-delay frame for static holds).
 */
export async function renderWrappedGif(cv, profile = null, options = {}, onProgress = null) {
  const fmt = FORMATS[options.format] ?? FORMATS.landscape;
  const fps = options.fps ?? 15;
  const frameMs = Math.round(1000 / fps);
  const slides = buildSlides(cv, profile, options);

  const canvas = document.createElement('canvas');
  canvas.width = fmt.width;
  canvas.height = fmt.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  const frames = [];
  for (let i = 0; i < slides.length; i++) {
    const s = slides[i];
    const animFrames = Math.max(1, Math.round(s.animateMs / frameMs));
    const dur = s.animateMs + s.holdMs;

    for (let f = 0; f < animFrames; f++) {
      const t = animFrames === 1 ? 1 : f / animFrames;
      const ms = t * s.animateMs;
      renderSlideFrame(ctx, fmt.width, fmt.height, slides, i, t, clamp01(ms / dur));
      frames.push({
        rgba: new Uint8ClampedArray(ctx.getImageData(0, 0, fmt.width, fmt.height).data),
        delayMs: frameMs,
      });
    }

    // Final settled frame with full hold delay (single frame = tiny file size!)
    renderSlideFrame(ctx, fmt.width, fmt.height, slides, i, 1, 1);
    frames.push({
      rgba: new Uint8ClampedArray(ctx.getImageData(0, 0, fmt.width, fmt.height).data),
      delayMs: s.holdMs,
    });
  }

  const bytes = await encodeGif(fmt.width, fmt.height, frames, {
    loop: 0,
    onProgress,
  });
  return new Blob([bytes], { type: 'image/gif' });
}
