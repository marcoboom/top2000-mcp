// End-to-end: start de gebouwde server (dist/index.js) over stdio en roep hem aan als MCP-client.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const root = resolve(__dirname, '..');
let client: Client;

beforeAll(async () => {
  client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: [resolve(root, 'dist', 'index.js')], env: process.env as Record<string, string>, stderr: 'ignore' }),
  );
}, 30_000);
afterAll(async () => client?.close());

const tekst = (r: any) => r.content[0].text as string;
const data = (r: any) => JSON.parse(tekst(r));

describe('MCP over stdio', () => {
  it('biedt de tien tools aan', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      ['artiest_overzicht', 'lijst', 'nieuw_en_uitgevallen', 'nummers_filteren', 'statistiek', 'stijgers_dalers', 'uitzendmoment', 'verloop_nummer', 'wie_is_het', 'zoek'],
    );
    expect(tools.every((t) => t.annotations?.readOnlyHint)).toBe(true);
  });

  it('zoek -> verloop_nummer', async () => {
    const z = data(await client.callTool({ name: 'zoek', arguments: { tekst: 'piano man', type: 'nummer' } }));
    const v = data(await client.callTool({ name: 'verloop_nummer', arguments: { nummer_id: z.nummers[0].nummer_id } }));
    expect(v.artiest).toBe('Billy Joel');
  });

  it('artiest_overzicht op naam', async () => {
    const r = data(await client.callTool({ name: 'artiest_overzicht', arguments: { naam: 'Doe Maar', jaar: 2025 } }));
    expect(r.naam).toBe('Doe Maar');
  });

  it('ongeldige invoer geeft een foutresultaat', async () => {
    const r: any = await client.callTool({ name: 'lijst', arguments: { jaar: 1990 } });
    expect(r.isError).toBe(true);
    const r2: any = await client.callTool({ name: 'lijst', arguments: { jaar: 2025, van: 1, tot: 500 } });
    expect(r2.isError).toBe(true);
    expect(tekst(r2)).toMatch(/Maximaal 100/);
  });

  it('elke tool antwoordt', async () => {
    const calls: [string, object][] = [
      ['lijst', { jaar: 2003, van: 1, tot: 10 }],
      ['stijgers_dalers', { jaar: 2025 }],
      ['nieuw_en_uitgevallen', { jaar: 2025, limiet: 3 }],
      ['uitzendmoment', { datum: '2025-12-31', uur: 23 }],
      ['statistiek', { onderwerp: 'decennium', jaar: 2025 }],
      ['nummers_filteren', { max_noteringen: 1, limiet: 5 }],
      ['wie_is_het', { voorwaarden: [{ eigenschap: 'solo_of_groep', waarde: 'groep' }], in_jaar: 2025, top: 50, limiet: 3 }],
    ];
    for (const [name, args] of calls) {
      const r: any = await client.callTool({ name, arguments: args as Record<string, unknown> });
      expect(r.isError, `${name}: ${tekst(r)}`).toBeFalsy();
    }
  });

  it('resources en prompts', async () => {
    const over = await client.readResource({ uri: 'top2000://over' });
    expect((over.contents[0] as any).text).toMatch(/Erwin Groenhof/);
    const lijst = await client.readResource({ uri: 'top2000://editie/1999' });
    expect((lijst.contents[0] as any).text.split('\n')).toHaveLength(2001);
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name).sort()).toEqual(['jaaroverzicht', 'quiz']);
    const p = await client.getPrompt({ name: 'jaaroverzicht', arguments: { jaar: '2025' } });
    expect((p.messages[0]!.content as any).text).toMatch(/2025/);
  });
});
