#!/usr/bin/env node
// Startpunt: MCP server over stdio (voor Claude Desktop en Claude Code).
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { maakServer } from './server.js';
import { Top2000 } from './top2000.js';

const standaardPad = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'data', 'top2000.sqlite');
const pad = process.env.TOP2000_DB ? resolve(process.env.TOP2000_DB) : standaardPad;

if (!existsSync(pad)) {
  console.error(`Database niet gevonden: ${pad}\nZet TOP2000_DB naar het pad van top2000.sqlite.`);
  process.exit(1);
}

const t2k = new Top2000(pad);
// stdout is voor het MCP-protocol; meldingen gaan naar stderr.
console.error(`top2000-mcp: ${t2k.jaren.length} edities geladen uit ${pad}`);

serveStdio(() => maakServer(t2k), { onerror: (e) => console.error('top2000-mcp fout:', e) });
