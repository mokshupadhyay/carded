#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { holes, renderJudge, runJudge } from './judge.js';

// carded-judge <order endpoint url> <baseline.json> [report.md]
const [endpoint, baselinePath, out] = process.argv.slice(2);
if (!endpoint || !baselinePath) {
  console.error('usage: carded-judge <order endpoint url> <baseline.json> [report.md]\nbaseline.json is ONE request body the merchant accepts (captured from a real flow). Each attack changes a copy of it.');
  process.exit(2);
}
const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
const report = await runJudge(endpoint, baseline);
const text = renderJudge(report);
console.log(text);
if (out) (await import('node:fs')).writeFileSync(out, `${text}\n`);
process.exit(!report.baseline.accepted || holes(report) > 0 || report.results.some((r) => r.verdict !== 'refused-correctly') ? 1 : 0);
