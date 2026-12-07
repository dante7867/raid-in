#!/usr/bin/env node
// Usage:
//   npm run cli -- <name> <realm> <region> [options]
//   npm run cli -- "Name/Realm/Region" "Name2/Realm/Region" [options]
import { parseArgs } from 'node:util';
import { createClient } from './wcl.js';
import { combineCVs, parseCharSpec } from '../public/cv-combine.js';
import { toMarkdown, toText } from '../public/cv-format.js';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  allowNegative: true,
  options: {
    markdown: { type: 'boolean', short: 'm', default: false },
    json: { type: 'boolean', default: false },
    summary: { type: 'boolean', short: 's', default: false },
    details: { type: 'boolean', default: true },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

let chars;
if (positionals.length === 3 && !positionals.some((p) => p.includes('/'))) {
  chars = [{ name: positionals[0], realm: positionals[1], region: positionals[2] }];
} else {
  chars = positionals.map(parseCharSpec);
}

if (values.help || !chars.length || chars.some((c) => !c)) {
  console.log('Usage: npm run cli -- <name> <realm> <region> [options]');
  console.log('       npm run cli -- "Name/Realm/Region" ["Name2/Realm/Region" ...] [options]');
  console.log('  --markdown    print the CV as Markdown');
  console.log('  --json        print raw JSON (combined)');
  console.log('  --summary     one line per raid tier (no boss list)');
  console.log('  --no-details  skip first-kill dates/guilds (fewer API points)');
  console.log('Example: npm run cli -- "Dâñtê/Ragnaros/EU" "Dáñté/Ragnaros/EU" --summary');
  process.exit(values.help ? 0 : 1);
}

try {
  const client = createClient({ clientId: process.env.WCL_CLIENT_ID, clientSecret: process.env.WCL_CLIENT_SECRET });
  const cvs = [];
  for (const c of chars) {
    try {
      cvs.push(await client.getRaidingCV({ ...c, details: values.details }));
    } catch (err) {
      console.error(`Skipping ${c.name}-${c.realm}: ${err.message}`);
    }
  }
  if (!cvs.length) throw new Error('No characters could be loaded.');
  const cv = combineCVs(cvs);

  if (values.json) console.log(JSON.stringify(cv, null, 2));
  else if (values.markdown) process.stdout.write(toMarkdown(cv));
  else {
    process.stdout.write(toText(cv, { bosses: !values.summary }));
    const rl = cvs.at(-1).rateLimit;
    if (rl) console.log(`\nAPI points: ${Math.round(rl.pointsSpentThisHour)}/${rl.limitPerHour} this hour`);
  }
} catch (err) {
  console.error(`Error: ${err.message}`);
  process.exit(1);
}
