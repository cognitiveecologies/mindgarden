#!/usr/bin/env python3
"""
Cut a Readwise export folder (Readwise's Obsidian export: one markdown file per book, in sub-folders by category) into
chunks small enough to finish inside one Claude usage window, and import them one at a time into a running Mind Garden.

  READWISE_DIR   the export folder (required), e.g. the "Readwise" folder of an Obsidian vault
  GARDEN_API     the garden's API (default http://localhost:<API_PORT or 7428>/api)

  python3 scripts/readwise_chunks.py plan [--per-chunk 550] [--min-highlights 5]
        # (re)write readwise-chunks.json. Finished chunks are kept exactly as they were; only what is left is re-packed.
        # Books with fewer than --min-highlights highlights are left out of the chunks (listed under "skipped").
  python3 scripts/readwise_chunks.py run N [--wait] [--full]    # upload chunk N and start its import job
  python3 scripts/readwise_chunks.py small [--wait]             # the skipped small books, as one cheap job
  python3 scripts/readwise_chunks.py finish                     # strands, author notes and featured quotes — once, on everything
  python3 scripts/readwise_chunks.py status                     # the plan, which chunks are done, the latest job

A chunk runs "light": it reads every highlight and distils the books into the textbook, but leaves out the steps that only make
sense once on everything (strands, author notes, featured quotes — they were a fifth of the cost and were redone and discarded by every
chunk). Run `finish` after the last chunk. `--full` runs a chunk with them anyway.

Books are sorted by author and packed in order, so an author's books travel together (author notes and strands improve
as chunks land). Re-running a chunk is safe: highlights already in the garden are skipped by content hash. The garden does
the real work (classify → read → distil → notes → authors → strands); this only feeds it the files, a chunk at a time.
"""
import argparse, glob, json, os, re, sys, time, urllib.parse, urllib.request

VAULT = os.environ.get('READWISE_DIR', '').rstrip('/')
BASE = os.environ.get('GARDEN_API') or f"http://localhost:{os.environ.get('API_PORT', '7428')}/api"
FOLDER = os.path.basename(VAULT) or 'Readwise'
HERE = os.path.dirname(os.path.abspath(__file__))
PLAN = os.path.join(HERE, '..', 'readwise-chunks.json')
STATE = os.path.join(HERE, '..', 'readwise-chunks.state.json')
META = re.compile(r'^[ \t]*- (Note|Tags|Tag):')


def count_highlights(path):
    t = open(path, encoding='utf-8', errors='ignore').read().replace('\r\n', '\n')
    i = t.find('## Highlights')
    if i < 0:
        return 0, None
    body = t[i:].split('\n', 1)[1] if '\n' in t[i:] else ''
    n = 0
    for block in re.split(r'\n[ \t]*\n', body):
        lines = block.split('\n')
        text = '\n'.join(l for l in lines if not META.match(l)).strip()
        if lines and not META.match(lines[0]) and len(text) >= 12:
            n += 1
    m = re.search(r'^- Author:\s*(.+)$', t, re.M)
    author = re.sub(r'\[\[([^\]|]+)[^\]]*\]\]', r'\1', m.group(1)).strip(' ;') if m else ''
    return n, author


def plan(per_chunk, min_highlights):
    st = state()
    old = json.load(open(PLAN)) if os.path.exists(PLAN) else None
    kept = [c for c in (old['chunks'] if old else []) if c['n'] in st['done']]
    kept_paths = {f['path'] for c in kept for f in c['files']}
    files = []
    for f in sorted(glob.glob(VAULT + '/*/*.md')):
        n, author = count_highlights(f)
        if n and os.path.relpath(f, VAULT) not in kept_paths:
            files.append({'path': os.path.relpath(f, VAULT), 'author': author or '~', 'highlights': n, 'bytes': os.path.getsize(f)})
    files.sort(key=lambda x: (x['author'].lower(), x['path'].lower()))
    skipped = [f for f in files if f['highlights'] < min_highlights]
    files = [f for f in files if f['highlights'] >= min_highlights]
    chunks, cur, size = [], [], 0
    for f in files:
        if cur and size + f['highlights'] > per_chunk:
            chunks.append(cur); cur, size = [], 0
        cur.append(f); size += f['highlights']
    if cur:
        chunks.append(cur)
    first = len(kept) + 1
    out = {'vault': VAULT, 'per_chunk': per_chunk, 'min_highlights': min_highlights,
           'total_highlights': sum(f['highlights'] for c in kept for f in c['files']) + sum(f['highlights'] for f in files),
           'chunks': kept + [{'n': first + i, 'highlights': sum(f['highlights'] for f in c), 'files': c} for i, c in enumerate(chunks)],
           'skipped': skipped}
    json.dump(out, open(PLAN, 'w'), indent=1, ensure_ascii=False)
    return out


def load_plan():
    if not os.path.exists(PLAN):
        sys.exit('No plan yet — run: plan')
    return json.load(open(PLAN))


def state():
    return json.load(open(STATE)) if os.path.exists(STATE) else {'done': [], 'jobs': {}}


def call(path, data=None, headers=None, method='POST'):
    req = urllib.request.Request(BASE + path, data=data, method=method, headers=headers or {'content-type': 'application/json'})
    with urllib.request.urlopen(req, timeout=300) as r:
        return json.load(r)


def show(p):
    st = state()
    print(f"{p['total_highlights']:,} highlights in {len(p['chunks'])} chunks (~{p['per_chunk']} each)")
    sk = p.get('skipped', [])
    if sk:
        print(f"  left out: {len(sk)} books with fewer than {p.get('min_highlights', 5)} highlights ({sum(f['highlights'] for f in sk)} highlights) — `small` imports them cheaply at the end")
    for c in p['chunks']:
        authors = sorted({f['author'] for f in c['files']})
        a = ', '.join(authors[:3]) + (f' … +{len(authors) - 3}' if len(authors) > 3 else '')
        print(f"  {'✓' if c['n'] in st['done'] else ' '} chunk {c['n']:2d}: {c['highlights']:4d} highlights, {len(c['files']):2d} books  [{a}]")


def run(n, wait, full=False):
    p = load_plan()
    if n == 0:  # the small books left out of the chunks
        c = {'files': p.get('skipped', []), 'highlights': sum(f['highlights'] for f in p.get('skipped', []))}
        if not c['files']:
            sys.exit('Nothing was skipped.')
        label = f"Readwise: {len(c['files'])} small books ({c['highlights']} highlights)"
    else:
        c = next((c for c in p['chunks'] if c['n'] == n), None)
        if not c:
            sys.exit(f'No chunk {n}')
        first = c['files'][0]['author'].split(';')[0] or 'unknown'
        label = f"Readwise chunk {n} of {len(p['chunks'])} ({c['highlights']} highlights, from {first})"
    job = call('/import', json.dumps({'label': label}).encode())['id']
    for f in c['files']:
        fpath = os.path.join(p['vault'], f['path'])  # (not `full`: that is the --full flag)
        qs = urllib.parse.urlencode({'path': FOLDER + '/' + f['path'], 'folder': FOLDER, 'kind': 'quotes', 'lastModified': int(os.path.getmtime(fpath) * 1000)})
        r = call(f'/import/{job}/file?{qs}', open(fpath, 'rb').read(), {'content-type': 'application/octet-stream'})
        print(f"  {r['status']:9s} {f['path']}")
    j = call(f'/import/{job}/run' + ('' if full else '?light=1'), b'', {'content-type': 'application/json'})
    print('started job', job, '-', j['status'])
    st = state(); st['jobs'][str(n)] = job; json.dump(st, open(STATE, 'w'))
    if wait:
        while True:
            time.sleep(30)
            j = call(f'/import/{job}', method='GET')
            print(time.strftime('%H:%M:%S'), j['status'], '|', j['progress'])
            if j['status'] in ('done', 'error'):
                break
        failed = [b for b in j['batches'] if b['status'] == 'error']
        if j['status'] == 'done' and not failed:
            st = state(); st['done'] = sorted(set(st['done']) | {n}); json.dump(st, open(STATE, 'w'))
            print('chunk', n, 'finished cleanly')
        else:
            print(f'{len(failed)} step(s) failed — resume with retry in the app (Quotes → Add), then re-check status')


def finish():
    j = call('/quotes/read', b'', {'content-type': 'application/json'})
    print('started job', j['id'], '- strands, author notes and featured quotes, once, on everything')


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('cmd', choices=['plan', 'run', 'status', 'small', 'finish'])
    ap.add_argument('n', nargs='?', type=int)
    ap.add_argument('--per-chunk', type=int, default=550)
    ap.add_argument('--min-highlights', type=int, default=5)
    ap.add_argument('--full', action='store_true')
    ap.add_argument('--wait', action='store_true')
    a = ap.parse_args()
    if a.cmd == 'plan' and not VAULT:
        sys.exit('Set READWISE_DIR to your Readwise export folder first.')
    if a.cmd == 'plan':
        show(plan(a.per_chunk, a.min_highlights))
    elif a.cmd == 'status':
        show(load_plan())
    elif a.cmd == 'finish':
        finish()
    elif a.cmd == 'small':
        run(0, a.wait, a.full)
    else:
        run(a.n, a.wait, a.full)
