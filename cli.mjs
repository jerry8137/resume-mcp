#!/usr/bin/env node
// CLI wrapper for the resume renderer.
//   node cli.mjs render --json payload.json --out output/x.pdf [--max-pages 1|none] [--section-order education,skills,...] [--bold-author-name "Alex Example"]
//   node cli.mjs master [--cv cv.md] [--out output/master.pdf] [--max-pages none|N] [--bold-author-name "Alex Example"]
//   node cli.mjs pages file.pdf [--max-pages 1]
// Prints one JSON object. Exit code 0 = rendered within the page limit, 2 = overflow (draft saved as *.overflow.pdf), 1 = error.
import fs from 'node:fs';
import path from 'node:path';
import { renderResume, renderMaster, checkPages } from './render.mjs';

function args(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) { const k = a.slice(2); const v = argv[i + 1]; if (v === undefined || v.startsWith('--')) o[k] = true; else { o[k] = v; i++; } }
    else o._.push(a);
  }
  return o;
}
const pages = (v, dflt) => v === undefined ? dflt : (v === 'none' ? null : Number(v));

const o = args(process.argv.slice(2));
const cmd = o._[0];
try {
  let r;
  const authorOpt = {};
  if ('bold-author-name' in o) {
    if (typeof o['bold-author-name'] !== 'string') throw new Error('--bold-author-name requires a value');
    authorOpt.boldAuthorName = o['bold-author-name'].split(';').map(s => s.trim()).filter(Boolean);
  }
  if (cmd === 'render') {
    if (!o.json || !o.out) throw new Error('usage: render --json payload.json --out out.pdf [--max-pages 1|none]');
    const input = JSON.parse(fs.readFileSync(path.resolve(o.json), 'utf8'));
    const opts = { output_path: o.out, max_pages: pages(o['max-pages'], 1), ...authorOpt };
    if (typeof o['section-order'] === 'string') opts.section_order = o['section-order'].split(',').map(s => s.trim());
    r = await renderResume(input, opts);
  } else if (cmd === 'master') {
    r = await renderMaster({ cv_path: typeof o.cv === 'string' ? o.cv : undefined, output_path: typeof o.out === 'string' ? o.out : undefined, max_pages: pages(o['max-pages'], null), ...authorOpt });
  } else if (cmd === 'pages') {
    if (!o._[1]) throw new Error('usage: pages file.pdf [--max-pages 1]');
    r = checkPages(o._[1], pages(o['max-pages'], 1));
  } else {
    throw new Error('commands: render | master | pages');
  }
  console.log(JSON.stringify(r, null, 2));
  process.exit(r.overflow ? 2 : 0);
} catch (e) {
  console.error(JSON.stringify({ error: String(e && e.message || e) }));
  process.exit(1);
}
