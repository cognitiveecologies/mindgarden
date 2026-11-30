import { describe, expect, it } from 'vitest';
import type { AiClient } from '../agents/oneshot.ts';
import { hasPastedText, herPieces, ownUnits, splitPieces, unitsFromPieces } from './ownVoice.ts';

const NOTE = [
  '2025-07-24', '06:43', 'Status: #seed', 'Tags:', '', '# tide pools', '',
  'Could a tide pool be seen as a small city? Each rock its own neighbourhood with its own rules?', '',
  'Yes—and that is a wonderfully fresh observation.', '',
  '## 🌊🦀 **Tide Pools as Cities**', '',
  '- Each pool develops its own **microclimate** and **community**.',
  '- Higher pools on the shore are **increasingly isolated**.',
  'For the essay: this is the core of the shoreline argument and I want it in part two.', '',
  'Would you like me to turn this into a paragraph for your essay? Just say the word.', '',
  '### references',
].join('\n');

const fake = (ids: string[]): AiClient => ({ json: async () => ({ hers: ids }) }) as unknown as AiClient;

describe('own voice in mixed notes', () => {
  it('only asks about notes that show pasted text', () => {
    expect(hasPastedText(NOTE)).toBe(true);
    expect(hasPastedText('2025-06-12\n\n# shore walk\n\nLimpets on the north rock\nBarnacles- closed\nTide out by ten\n\nWhy do the limpets return to the same scar?')).toBe(false);
    expect(hasPastedText('A friend asked me about limpet homing.\n> The Natural History of Selborne -- Gilbert White')).toBe(true); // a quoted passage with its source under it
  });

  it('finds pieces with exact ranges; head, headings and a list-then-line are separate', () => {
    const ps = splitPieces(NOTE);
    for (const p of ps) expect(NOTE.slice(p.start, p.end)).toBe(p.text);
    const kinds = ps.map((p) => `${p.kind}:${p.text.slice(0, 12)}`);
    expect(kinds[0]).toMatch(/^structure:2025-07-24/); // date, time, status and tags are one head piece
    expect(ps.find((p) => p.text.startsWith('# tide pools'))!.kind).toBe('structure');
    expect(ps.find((p) => p.text.startsWith('### references'))!.kind).toBe('structure');
    const verdict = ps.find((p) => p.text.startsWith('For the essay'))!;
    expect(verdict.kind).toBe('text');
    expect(verdict.text).not.toContain('Higher pools'); // their line under a bullet list is its own piece
  });

  it('keeps only the pieces Claude confirmed, ignoring invented ids and structure', async () => {
    const ps = splitPieces(NOTE);
    // p1 = their question, p2 = the reply, ... numbers run over text pieces only
    const own = await ownUnits('src1', 'tide pools', NOTE, fake(['p1', 'p4', 'p99', 'p0']), 30);
    expect(own).not.toBeNull();
    const texts = own!.units.map((u) => u.text);
    expect(texts.some((t) => t.startsWith('Could a tide pool'))).toBe(true);
    expect(texts.some((t) => t.startsWith('For the essay'))).toBe(true);
    expect(texts.join('\n')).not.toMatch(/Yes—|Would you like|Higher pools/);
    for (const u of own!.units) expect(NOTE.slice(u.start, u.end)).toBe(u.text); // exact slices, pointers into the source
    expect(own!.hers).toBe(2);
    expect(ps.length).toBeGreaterThan(5);
  });

  it('joins pieces of theirs that sit side by side, but never across a piece that is not theirs', () => {
    const text = 'First thought of mine that goes on a bit.\n\nSecond thought of mine, right after it.\n\nA chatbot paragraph in between them.\n\nThird thought of mine, after the pasted one.';
    const ps = splitPieces(text);
    const u = unitsFromPieces('s', text, ps, new Set([0, 1, 3]), 30);
    expect(u.units.length).toBe(2);
    expect(u.units[0]!.text).toContain('First thought');
    expect(u.units[0]!.text).toContain('Second thought');
    expect(u.units[0]!.text).not.toContain('chatbot');
    expect(u.units[1]!.text).toContain('Third thought');
    expect(u.left).toBe(1);
  });

  it('returns null (place the whole note) when nothing is pasted', async () => {
    const own = await ownUnits('s', 't', 'Limpets on the north rock\nBarnacles- closed\n\nThe limpets come home to the same scar and I think this matters.', fake([]), 30);
    expect(own).toBeNull();
  });

  it('asks about nothing it cannot number: only text pieces are offered', async () => {
    let seen = '';
    const ai = { json: async (p: string) => { seen = p; return { hers: [] }; } } as unknown as AiClient;
    await herPieces('t', splitPieces(NOTE), ai);
    expect(seen).not.toContain('references');
    expect(seen).not.toContain('Status:');
  });
});
