import { Fragment, type ReactNode } from 'react';
import { inlineRuns, overlaps, parseBlocks, type MdBlock } from '../../shared/mdBlocks.ts';

export interface Range { start: number; end: number }

/** Inline emphasis only — for excerpts and quotes shown outside a full document. */
export function Inline({ text }: { text: string }) {
  return (
    <>
      {inlineRuns(text).map((r, i) => {
        let node: ReactNode = r.text;
        if (r.code) node = <code>{node}</code>;
        if (r.bold) node = <strong>{node}</strong>;
        if (r.italic) node = <em>{node}</em>;
        return <Fragment key={i}>{node}</Fragment>;
      })}
    </>
  );
}

/** A paragraph with the part inside `ranges` wrapped in <mark> — used when the block's own text lines up with its source offsets (no emphasis markers shifting them). */
function Marked({ text, blockStart, ranges }: { text: string; blockStart: number; ranges: Range[] }) {
  const pieces: { text: string; hit: boolean }[] = [];
  let pos = 0;
  const local = ranges
    .map((r) => ({ start: Math.max(0, r.start - blockStart), end: Math.min(text.length, r.end - blockStart) }))
    .filter((r) => r.end > r.start)
    .sort((a, b) => a.start - b.start);
  for (const r of local) {
    if (r.start < pos) continue;
    if (r.start > pos) pieces.push({ text: text.slice(pos, r.start), hit: false });
    pieces.push({ text: text.slice(r.start, r.end), hit: true });
    pos = r.end;
  }
  if (pos < text.length) pieces.push({ text: text.slice(pos), hit: false });
  return <>{pieces.map((p, i) => (p.hit ? <mark key={i} className="md-hit"><Inline text={p.text} /></mark> : <Inline key={i} text={p.text} />))}</>;
}

function Lines({ text, children }: { text: string; children?: (line: string) => ReactNode }) {
  return <>{text.split('\n').map((line, i) => <Fragment key={i}>{i > 0 && <br />}{children ? children(line) : <Inline text={line} />}</Fragment>)}</>;
}

/**
 * Renders a document's markdown. `highlights` are character ranges in the
 * source text (from a search result): a paragraph containing one shows the
 * exact passage marked; other block kinds are lit as a whole. Each block
 * carries `data-start` so the reader can scroll to a result.
 */
export function Markdown({ text, highlights = [] }: { text: string; highlights?: Range[] }) {
  const blocks = parseBlocks(text);
  return (
    <div className="md">
      {blocks.map((b: MdBlock) => {
        const hit = highlights.length > 0 && overlaps(b, highlights);
        const cls = hit ? 'md-block md-hit-block' : 'md-block';
        const data = { 'data-start': b.start, className: cls };
        if (b.kind === 'heading') {
          const Tag = (`h${Math.min(6, b.level + 1)}`) as 'h2';
          return <Tag key={b.start} {...data}><Inline text={b.text} /></Tag>;
        }
        if (b.kind === 'quote') return <blockquote key={b.start} {...data}><Lines text={b.text} /></blockquote>;
        if (b.kind === 'list') {
          const Tag = b.ordered ? 'ol' : 'ul';
          return (
            <Tag key={b.start} {...data} style={{ listStyle: b.ordered ? 'decimal' : 'disc' }}>
              {b.items.map((it, i) => <li key={i} style={{ marginLeft: `${it.depth * 1.2}rem` }}><Inline text={it.text} /></li>)}
            </Tag>
          );
        }
        return (
          <p key={b.start} {...data}>
            {hit ? <Marked text={b.text} blockStart={b.start} ranges={highlights} /> : <Lines text={b.text} />}
          </p>
        );
      })}
    </div>
  );
}
