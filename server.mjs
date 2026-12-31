#!/usr/bin/env node
// stdio MCP server: renders resumes as Word-style PDFs.
// Launch: node server.mjs
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { renderResume, renderMaster, checkPages } from './render.mjs';

const server = new McpServer({ name: 'resume-mcp', version: '1.0.0' });
const reply = (obj) => ({ content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }] });
const fail = (e) => ({ isError: true, content: [{ type: 'text', text: JSON.stringify({ error: String(e && e.message || e) }) }] });

server.registerTool('render_resume', {
  description: 'Lay out structured CV data as a PDF as a Word-style resume (Education first). Accepts the career-ops tailored payload (candidate, education, skills, projects, experience) plus an optional publications array, or the native shape (contact, ...). Never adds content. Default limit 1 page: on overflow the draft is written as <name>.overflow.pdf, the requested path is left untouched, and overflow=true is returned so the caller can cut bullets. Fonts are never shrunk.',
  inputSchema: {
    cv: z.record(z.any()).optional().describe('Structured CV data (object).'),
    json_path: z.string().optional().describe('Path to a JSON file with the CV data, instead of cv.'),
    output_path: z.string().describe('Where to write the PDF. The .html source is written beside it.'),
    max_pages: z.number().int().positive().nullable().optional().describe('Page limit, default 1. null disables the limit.'),
    boldAuthorName: z.union([z.string(), z.array(z.string())]).optional().describe('Author name(s) to bold in publications. Defaults to the contact name.'),
    section_order: z.array(z.string()).optional().describe('Optional order, e.g. ["education","experience","projects","skills","publications"]. Education is always moved first.'),
  },
}, async ({ cv, json_path, output_path, max_pages, section_order, boldAuthorName }) => {
  try {
    const input = cv ?? (json_path ? JSON.parse(fs.readFileSync(path.resolve(json_path), 'utf8')) : null);
    if (!input) throw new Error('pass cv or json_path');
    return reply(await renderResume(input, { output_path, max_pages: max_pages === undefined ? 1 : max_pages, section_order, ...(boldAuthorName !== undefined ? { boldAuthorName } : {}) }));
  } catch (e) { return fail(e); }
});

server.registerTool('render_master', {
  description: 'Render cv.md as-is (the master CV, which may exceed one page) in the same Word-style layout. No page limit unless max_pages is given.',
  inputSchema: {
    cv_path: z.string().optional().describe('Defaults to cv.md in the current working directory.'),
    output_path: z.string().optional().describe('Defaults to output/master.pdf in the current working directory.'),
    boldAuthorName: z.union([z.string(), z.array(z.string())]).optional().describe('Author name(s) to bold in publications. Defaults to the contact name.'),
    max_pages: z.number().int().positive().nullable().optional(),
  },
}, async ({ cv_path, output_path, max_pages, boldAuthorName }) => {
  try { return reply(await renderMaster({ cv_path, output_path, max_pages: max_pages === undefined ? null : max_pages, ...(boldAuthorName !== undefined ? { boldAuthorName } : {}) })); }
  catch (e) { return fail(e); }
});

server.registerTool('check_pages', {
  description: 'Report the page count of a PDF and whether it exceeds max_pages (default 1).',
  inputSchema: { pdf_path: z.string(), max_pages: z.number().int().positive().nullable().optional() },
}, async ({ pdf_path, max_pages }) => {
  try { return reply(checkPages(pdf_path, max_pages === undefined ? 1 : max_pages)); }
  catch (e) { return fail(e); }
});

await server.connect(new StdioServerTransport());
