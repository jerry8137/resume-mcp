#!/usr/bin/env node
// resume-mcp core: lays out structured resume data as a Word-style resume.
// It only lays out what it is given. It never adds, rewrites, or drops content silently:
// anything it cannot place is reported in "warnings".
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = process.cwd();

// ---------- text helpers ----------
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Inline markup that may appear in the input: **bold**, *italic*, [text](url). Nothing else is interpreted.
function inline(s) {
  let t = esc(s);
  t = t.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2">$1</a>');
  t = t.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  t = t.replace(/(^|[^*])\*([^*\s][^*]*?)\*(?!\*)/g, '$1<em>$2</em>');
  return t;
}
const stripMd = (s) => String(s ?? '').replace(/\*\*/g, '').trim();
const linkify = (display, url) => {
  const d = String(display ?? '').trim();
  if (!d) return '';
  let href = url || '';
  if (!href) {
    if (/@/.test(d) && !/^https?:/.test(d)) href = 'mailto:' + d;
    else if (/^https?:\/\//.test(d)) href = d;
    else if (/^[\w.-]+\.[a-z]{2,}/i.test(d)) href = 'https://' + d;
  }
  return href ? '<a href="' + esc(href) + '">' + esc(d) + '</a>' : esc(d);
};
const disp = (v) => (v && typeof v === 'object') ? { display: v.display || v.url || '', url: v.url || '' } : { display: v || '', url: '' };

// ---------- cv.md parser ----------
export function parseCvMarkdown(md) {
  const lines = md.replace(/\r/g, '').split('\n');
  const data = { contact: {}, education: [], skills: [], projects: [], experience: [], publications: [], section_order: [] };
  const warnings = [];
  let section = null, entry = null, pending = [];
  const splitHead = (h) => {
    const m = h.match(/^(.*?)\s+(?:—|–|--)\s+(.*)$/);
    return m ? { left: m[1].trim(), right: m[2].trim() } : { left: h.trim(), right: '' };
  };
  const kindOf = (title) => {
    const t = title.toLowerCase();
    if (/education/.test(t)) return 'education';
    if (/skill/.test(t)) return 'skills';
    if (/project/.test(t)) return 'projects';
    if (/experience|employment/.test(t)) return 'experience';
    if (/publication|award|patent/.test(t)) return 'publications';
    return 'other';
  };
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (/^#\s/.test(line)) { data.contact.name = line.replace(/^#\s*/, '').replace(/^CV\s*--\s*/i, '').trim(); continue; }
    if (/^##\s/.test(line)) {
      const title = line.replace(/^##\s*/, '').trim();
      section = { title, kind: kindOf(title) };
      data.section_order.push(section.kind === 'other' ? title : section.kind);
      entry = null; pending = [];
      if (section.kind === 'other') warnings.push('cv.md section "' + title + '" is not a known resume section; it was not rendered');
      if (section.kind === 'publications') data.publications_title = title;
      continue;
    }
    if (/^###\s/.test(line)) {
      const h = splitHead(line.replace(/^###\s*/, '').trim());
      pending = [];
      if (!section) { warnings.push('entry outside a section: ' + h.left); continue; }
      if (section.kind === 'education') { entry = { org: h.left, location: h.right, title: '', year: '' }; data.education.push(entry); }
      else if (section.kind === 'projects') { entry = { name: h.left, location: h.right, subtitle: '', dates: '', bullets: [] }; data.projects.push(entry); }
      else if (section.kind === 'experience') { entry = { company: h.left, location: h.right, role: '', dates: '', bullets: [] }; data.experience.push(entry); }
      else { entry = null; warnings.push('unexpected entry heading under ' + section.title + ': ' + h.left); }
      continue;
    }
    const meta = line.match(/^\*\*(Location|Email|Phone|LinkedIn|GitHub|Portfolio|Website):\*\*\s*(.*)$/i);
    if (!section && meta) { data.contact[meta[1].toLowerCase()] = meta[2].trim(); continue; }
    if (!line.trim()) continue;
    if (/^<!--/.test(line.trim())) continue;
    if (/^[-*]\s+/.test(line.trim())) {
      const b = line.trim().replace(/^[-*]\s+/, '');
      if (section?.kind === 'skills') {
        const m = b.match(/^\*\*(.+?):?\*\*:?\s*(.*)$/);
        if (m) data.skills.push({ category: m[1].replace(/:$/, ''), items: m[2] });
        else data.skills.push({ category: '', items: b });
      } else if (section?.kind === 'publications') data.publications.push(b);
      else if (entry && entry.bullets) entry.bullets.push(b);
      else warnings.push('bullet with no entry: ' + b);
      continue;
    }
    const bold = line.trim().match(/^\*\*(.+)\*\*$/);
    if (entry && bold) { pending.push(stripMd(bold[1])); if (section.kind === 'education') entry.title = pending[0]; else if (section.kind === 'projects') entry.subtitle = pending[0]; else if (section.kind === 'experience') entry.role = pending[0]; continue; }
    if (entry) {
      const t = line.trim();
      if (section.kind === 'education' && !entry.year) entry.year = t;
      else if ((section.kind === 'projects' || section.kind === 'experience') && !entry.dates) entry.dates = t;
      else warnings.push('unplaced line under ' + (entry.name || entry.company || entry.org) + ': ' + t);
      continue;
    }
    if (section?.kind === 'publications') { data.publications.push(line.trim()); continue; }
    if (section?.kind === 'skills') { data.skills.push({ category: '', items: line.trim() }); continue; }
    warnings.push('unplaced line: ' + line.trim());
  }
  return { data, warnings };
}

// ---------- adapter from career-ops tailored payload ----------
const DATEISH = /(\b(19|20)\d{2}\b|present|current|expected)/i;
function splitTech(tech) {
  const t = String(tech ?? '').trim();
  if (!t) return { subtitle: '', dates: '' };
  const parts = t.split(/\s+\|\s+/);
  if (parts.length > 1 && DATEISH.test(parts[parts.length - 1])) return { subtitle: parts.slice(0, -1).join(' | '), dates: parts[parts.length - 1] };
  if (DATEISH.test(t) && !/[a-z]{4,}/i.test(t.replace(/(present|current|expected|jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z.]*|spring|summer|fall|autumn|winter/gi, ''))) return { subtitle: '', dates: t };
  return { subtitle: t, dates: '' };
}

export function normalize(input) {
  const warnings = [];
  const d = { contact: {}, education: [], skills: [], projects: [], experience: [], publications: [], section_order: null, titles: {} };
  if (input.contact || input.publications || (input.education || []).some(e => e && ('org' in e) && ('title' in e) && !('company' in e)) && !input.candidate) {
    // native shape
    Object.assign(d.contact, input.contact || {});
  }
  const c = input.candidate || {};
  if (input.candidate) {
    d.contact.name = c.name || '';
    d.contact.email = disp(c.email).display;
    d.contact.phone = c.phone || '';
    const li = disp(c.linkedin); d.contact.linkedin = li.display; d.contact.linkedin_url = li.url;
    const gh = disp(c.github); d.contact.github = gh.display; d.contact.github_url = gh.url;
    const pf = disp(c.portfolio); d.contact.portfolio = pf.display; d.contact.portfolio_url = pf.url;
    d.contact.location = c.location || '';
  }
  if (input.contact) Object.assign(d.contact, input.contact);
  for (const e of input.education || []) d.education.push({ org: e.org ?? e.institution ?? e.school ?? '', location: e.location ?? '', title: e.title ?? e.degree ?? '', year: e.year ?? e.dates ?? '', description: e.description ?? '' });
  for (const s of input.skills || []) {
    if (typeof s === 'string') d.skills.push({ category: '', items: s });
    else d.skills.push({ category: s.category ?? '', items: Array.isArray(s.items) ? s.items.join(', ') : (s.items ?? '') });
  }
  for (const p of input.projects || []) {
    let subtitle = p.subtitle ?? '', dates = p.dates ?? '';
    if (!subtitle && !dates && p.tech) ({ subtitle, dates } = splitTech(p.tech));
    let bullets = Array.isArray(p.bullets) ? [...p.bullets] : [];
    if (!bullets.length && p.description) bullets = [p.description];
    d.projects.push({ name: p.name ?? '', url: p.url ?? '', location: p.location ?? '', subtitle, dates, bullets, badge: p.badge ?? '' });
    if (p.badge) warnings.push('project "' + (p.name ?? '') + '" has badge "' + p.badge + '", which the reference style has no slot for; it was not rendered');
  }
  for (const x of input.experience || []) d.experience.push({ company: x.company ?? '', location: x.location ?? '', role: x.role ?? x.title ?? '', dates: x.dates ?? '', context: x.context ?? '', bullets: Array.isArray(x.bullets) ? [...x.bullets] : [] });
  for (const p of input.publications || []) d.publications.push(typeof p === 'string' ? p : (p.text ?? ''));
  if (input.publications_title) d.titles.publications = input.publications_title;
  if (input.boldAuthorName !== undefined) d.boldAuthorName = input.boldAuthorName;
  for (const k of ['certifications', 'awards', 'competencies']) {
    if (Array.isArray(input[k]) && input[k].length) warnings.push('payload has ' + k + ' (' + input[k].length + '); the reference style has no ' + k + ' section, so they were not rendered. Put them in publications or skills if they belong on the CV.');
  }
  if (input.summary) warnings.push('payload has a summary; the reference style has no summary, so it was not rendered');
  if (Array.isArray(input.section_order) && input.section_order.length) d.section_order = input.section_order;
  if (input.sections && typeof input.sections === 'object') d.titles = { ...input.sections, ...d.titles };
  return { data: d, warnings };
}

// Publication styling: the configured author name(s) and quoted titles are bold.
// Styling only; no text changes.
function authorNames(data, opts) {
  const configured = opts.boldAuthorName !== undefined ? opts.boldAuthorName : data.boldAuthorName;
  if (configured !== undefined) {
    const names = Array.isArray(configured) ? configured : [configured];
    if (!names.every(n => typeof n === 'string')) throw new Error('boldAuthorName must be a string or an array of strings');
    return names.map(n => n.trim()).filter(Boolean);
  }
  const nm = String((data.contact || {}).name ?? '').trim();
  const plainName = nm.replace(/\s*[“"'(][^”"')]+[”"')]\s*/g, ' ').replace(/\s+/g, ' ').trim();
  return [...new Set([nm, plainName])].filter(Boolean);
}

function pubInline(p, names) {
  let src = String(p ?? '');
  // Preserve explicit **bold** spans as well as the automatic publication styling.
  const explicit = [];
  if ((src.match(/\*\*/g) || []).length >= 2 && (src.match(/\*\*/g) || []).length % 2 === 0) {
    let plain = '';
    src.split('**').forEach((part, i) => { plain += part; for (let k = 0; k < part.length; k++) explicit.push(i % 2 === 1); });
    src = plain;
  }
  const bold = src.split('').map((_, i) => !!explicit[i]);
  const mark = (a, b) => { for (let i = a; i < b; i++) bold[i] = true; };
  for (const n of names) {
    let i = src.indexOf(n);
    while (i >= 0) { mark(i, i + n.length); i = src.indexOf(n, i + n.length); }
  }
  const q = /“([^”]+)”|"([^"]+)"/g; let m;
  while ((m = q.exec(src))) mark(m.index + 1, m.index + m[0].length - 1);
  let out = '', open = false;
  for (let i = 0; i < src.length; i++) {
    if (bold[i] && !open) { out += '<strong>'; open = true; }
    if (!bold[i] && open) { out += '</strong>'; open = false; }
    out += esc(src[i]);
  }
  if (open) out += '</strong>';
  return out;
}

// ---------- HTML ----------
const DEFAULT_ORDER = ['education', 'skills', 'projects', 'experience', 'publications'];
const DEFAULT_TITLES = { education: 'Education', skills: 'Skills', projects: 'Projects', experience: 'Work Experience', publications: 'Publications and Awards' };

function row(left, right, cls) {
  return '<div class="row ' + cls + '"><span class="l">' + left + '</span>' + (right ? '<span class="r">' + inline(right) + '</span>' : '') + '</div>';
}
function bullets(list) {
  if (!list || !list.length) return '';
  return '<ul>' + list.map(b => '<li>' + inline(b) + '</li>').join('') + '</ul>';
}

export function buildHtml(data, opts = {}) {
  const warnings = [];
  const css = fs.readFileSync(path.join(HERE, 'style.css'), 'utf8');
  const c = data.contact || {};
  const authors = authorNames(data, opts);
  const contactBits = [];
  if (c.email) contactBits.push(linkify(c.email));
  if (c.phone) contactBits.push(esc(c.phone));
  if (c.linkedin) contactBits.push(linkify(c.linkedin, c.linkedin_url));
  if (c.github) contactBits.push(linkify(c.github, c.github_url));
  if (c.portfolio) contactBits.push(linkify(c.portfolio, c.portfolio_url));

  let order = (opts.section_order || data.section_order || DEFAULT_ORDER).filter(Boolean);
  // Education always stays first.
  order = ['education', ...order.filter(s => s !== 'education')];
  for (const s of DEFAULT_ORDER) if (!order.includes(s)) order.push(s);

  const titles = { ...DEFAULT_TITLES, ...(data.titles || {}) };
  if (data.publications_title) titles.publications = data.publications_title;
  const body = [];
  let first = true;
  const head = (key) => '<h2 class="' + (first ? 'first' : '') + '">' + esc(String(titles[key] ?? key).toUpperCase()) + '</h2>';

  for (const key of order) {
    if (key === 'education' && data.education.length) {
      body.push('<section>' + head(key) + data.education.map((e, i) =>
        '<div class="entry' + (i ? ' next' : '') + '">' + row('<strong>' + inline(e.org) + '</strong>', e.location, 'head') + row(inline(e.title), e.year, 'sub') +
        (e.description ? '<div class="desc">' + inline(e.description) + '</div>' : '') + '</div>').join('') + '</section>');
      first = false;
    } else if (key === 'skills' && data.skills.length) {
      body.push('<section>' + head(key) + data.skills.map(s => '<div class="skill">' + (s.category ? '<strong>' + inline(s.category) + '</strong>: ' : '') + inline(s.items) + '</div>').join('') + '</section>');
      first = false;
    } else if (key === 'projects' && data.projects.length) {
      body.push('<section>' + head(key) + data.projects.map((p, i) =>
        '<div class="entry' + (i ? ' next' : '') + '">' + row('<strong>' + (p.url ? '<a class="plain" href="' + esc(p.url) + '">' + inline(p.name) + '</a>' : inline(p.name)) + '</strong>', p.location, 'head') +
        ((p.subtitle || p.dates) ? row(inline(p.subtitle), p.dates, 'sub') : '') + bullets(p.bullets) + '</div>').join('') + '</section>');
      first = false;
    } else if (key === 'experience' && data.experience.length) {
      body.push('<section>' + head(key) + data.experience.map((x, i) =>
        '<div class="entry' + (i ? ' next' : '') + '">' + row('<strong>' + inline(x.company) + '</strong>', x.location, 'head') +
        ((x.role || x.dates) ? row(inline(x.role), x.dates, 'sub') : '') +
        (x.context ? '<div class="desc">' + inline(x.context) + '</div>' : '') + bullets(x.bullets) + '</div>').join('') + '</section>');
      first = false;
    } else if (key === 'publications' && data.publications.length) {
      body.push('<section>' + head(key) + data.publications.map(p => '<div class="pub">' + pubInline(p, authors) + '</div>').join('') + '</section>');
      first = false;
    } else if (!DEFAULT_ORDER.includes(key)) {
      warnings.push('unknown section in section_order: ' + key);
    }
  }
  const html = '<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8"><title>' + esc(c.name || 'Resume') + '</title>\n<style>\n' + css + '\n</style></head>\n<body>\n' +
    '<header><div class="name">' + esc(c.name || '') + '</div>' + (contactBits.length ? '<div class="contact">' + contactBits.join(' • ') + '</div>' : '') + '</header>\n' +
    body.join('\n') + '\n</body></html>\n';
  return { html, warnings };
}

// ---------- PDF ----------
export function pdfPages(pdfPath) {
  const out = execFileSync('pdfinfo', [pdfPath], { encoding: 'utf8' });
  const m = out.match(/^Pages:\s+(\d+)/m);
  return m ? Number(m[1]) : null;
}

export async function htmlToPdf(html, pdfPath) {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    await page.pdf({ path: pdfPath, format: 'Letter', printBackground: true, preferCSSPageSize: true, margin: { top: '0', bottom: '0', left: '0', right: '0' } });
  } finally {
    await browser.close();
  }
}

function resolveOut(p) { return path.resolve(p); }

export async function renderResume(input, opts = {}) {
  const { data, warnings } = normalize(input);
  return renderData(data, warnings, opts);
}

export async function renderMaster(opts = {}) {
  const cvPath = opts.cv_path ? resolveOut(opts.cv_path) : path.join(ROOT, 'cv.md');
  const { data, warnings } = parseCvMarkdown(fs.readFileSync(cvPath, 'utf8'));
  const out = opts.output_path || path.join(ROOT, 'output', 'master.pdf');
  return renderData(data, warnings, { ...opts, output_path: out, max_pages: opts.max_pages ?? null });
}

async function renderData(data, warnings, opts) {
  if (!opts.output_path) throw new Error('output_path is required');
  const pdfPath = resolveOut(opts.output_path);
  if (!pdfPath.toLowerCase().endsWith('.pdf')) throw new Error('output_path must end in .pdf');
  const maxPages = opts.max_pages === undefined ? 1 : opts.max_pages;
  const built = buildHtml(data, opts);
  warnings = [...warnings, ...built.warnings];
  fs.mkdirSync(path.dirname(pdfPath), { recursive: true });
  const htmlPath = pdfPath.replace(/\.pdf$/i, '.html');
  fs.writeFileSync(htmlPath, built.html);
  const tmp = pdfPath.replace(/\.pdf$/i, '.rendering.pdf');
  await htmlToPdf(built.html, tmp);
  const pages = pdfPages(tmp);
  const overflow = maxPages != null && pages > maxPages;
  let finalPath = pdfPath;
  if (overflow) {
    finalPath = pdfPath.replace(/\.pdf$/i, '.overflow.pdf');
    fs.renameSync(tmp, finalPath);
  } else {
    fs.renameSync(tmp, pdfPath);
  }
  return {
    pdf_path: finalPath,
    html_path: htmlPath,
    pages,
    max_pages: maxPages,
    overflow,
    written_to_requested_path: !overflow,
    warnings,
    note: overflow ? 'Over the ' + maxPages + '-page limit. Fonts were not shrunk. The draft is at ' + finalPath + '; cut bullets and render again.' : undefined,
  };
}

export function checkPages(pdfPath, maxPages = 1) {
  const p = resolveOut(pdfPath);
  const pages = pdfPages(p);
  return { pdf_path: p, pages, max_pages: maxPages, overflow: maxPages != null && pages > maxPages };
}
