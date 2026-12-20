#!/usr/bin/env python3
"""Read-only local snapshot. Private output belongs outside the repository."""
import argparse, datetime, hashlib, json, os, pathlib, re

DEFAULT_REPO = os.environ.get('FEYNEST_CORPUS_REPO', str(pathlib.Path(__file__).resolve().parents[2]))


def fields(raw):
    if not raw.startswith('---\n'):
        raise ValueError('Missing note frontmatter')
    head, body = raw[4:].split('\n---', 1)
    meta = {}
    for line in head.splitlines():
        if ':' not in line: continue
        k, v = line.split(':', 1)
        try: meta[k] = json.loads(v.strip())
        except ValueError: meta[k] = v.strip()
    return meta, body.strip()


def text_content(content):
    if isinstance(content, str): return content
    if not isinstance(content, list): return ''
    parts = []
    for block in content:
        if not isinstance(block, dict): continue
        if block.get('type') in ('text', 'input_text', 'output_text'):
            parts.append(block.get('text', ''))
        elif block.get('type') == 'tool_result':
            parts.append('[tool output trimmed] ' + text_content(block.get('content', ''))[:400])
    return '\n'.join(parts)


def build(out, cutoff, cap):
    home = pathlib.Path.home()
    out.mkdir(parents=True, exist_ok=True, mode=0o700)
    if out.resolve().is_relative_to(pathlib.Path(__file__).resolve().parents[2]):
        raise ValueError('Private data must not be stored in the repository')
    counts = dict(notes=0, sessions=0, chunks=0, session_bytes=0, malformed_lines=0)
    seen = set()
    target = out / 'corpus.jsonl'
    tmp = out / 'corpus.jsonl.tmp'
    with tmp.open('w') as dest:
        tmp.chmod(0o600)
        def emit(doc):
            if doc['id'] in seen: raise ValueError('Duplicate id: ' + doc['id'])
            seen.add(doc['id'])
            line = json.dumps(doc, ensure_ascii=False) + '\n'
            dest.write(line)
            return len(line.encode())
        for p in sorted((home / '.feynest/memory').rglob('*.md')):
            raw = p.read_text()
            m, body = fields(raw)
            scope = m['scope']
            # Include the scope directory identity: equal slugs in separate folders are distinct.
            relative = p.relative_to(home / '.feynest/memory')
            ident = '/'.join(relative.with_suffix('').parts)
            if scope in ('workdesk', 'folder', 'worktree'):
                ident = scope + '/' + '/'.join(relative.with_suffix('').parts[1:])
            emit(dict(id='note:' + ident, source='note', scope=scope,
                      kind='fact' if m['kind'] == 'event' else m['kind'], title=m['description'], text=body,
                      updated=m['updated'], path=str(p), status=m['status'],
                      name=m['name'], raw=raw))
            counts['notes'] += 1
        files = []
        for provider, root in [('claude', home / '.claude/projects'), ('codex', home / '.codex/sessions')]:
            files.extend((provider, p) for p in root.rglob('*.jsonl'))
        # Newest completed historical sessions first; deterministic path tie-break.
        files.sort(key=lambda item: (-item[1].stat().st_mtime_ns, str(item[1])))
        for provider, p in files:
            if counts['session_bytes'] >= cap: break
            sid, cwd, turns = '', '', []
            with p.open(errors='replace') as src:
                for line in src:
                    try: d = json.loads(line)
                    except ValueError:
                        counts['malformed_lines'] += 1
                        continue
                    timestamp = d.get('timestamp', '')
                    if timestamp and timestamp >= cutoff: continue
                    if provider == 'codex':
                        payload = d.get('payload', {})
                        if d.get('type') == 'session_meta':
                            sid, cwd = payload.get('id', ''), payload.get('cwd', '')
                        if d.get('type') != 'response_item' or payload.get('type') != 'message': continue
                        role = payload.get('role')
                        content = text_content(payload.get('content'))
                    else:
                        cwd = d.get('cwd', cwd)
                        sid = d.get('sessionId', sid)
                        if d.get('type') not in ('user', 'assistant'): continue
                        msg = d.get('message', {})
                        role, content = msg.get('role'), text_content(msg.get('content'))
                    if role not in ('user', 'assistant') or not content.strip(): continue
                    # Drop injected launch instructions and task notices, retain actual dialogue.
                    if any(s in content[:1000] for s in ('<environment_context>', '<INSTRUCTIONS>', '<system-reminder>', 'Feynest task T-34')): continue
                    content = re.sub(r'<(?:system-reminder|environment_context)>.*?</(?:system-reminder|environment_context)>', '', content, flags=re.S)
                    turns.append((timestamp, role + ': ' + content[:12000]))
            if provider == 'claude' and 'subagents' in p.parts:
                sid += ':subagent:' + p.stem
            if not sid or not cwd.startswith(DEFAULT_REPO) or not turns: continue
            if f'session:{provider}:{sid}#0' in seen: continue
            # At most ~2 MiB per session; cap long sessions without retaining unbounded output.
            chunks, buf, size = [], [], 0
            for ts, turn in turns:
                if buf and sum(len(t[1]) for t in buf) + len(turn) > 14000:
                    chunks.append(buf)
                    size += sum(len(t[1]) for t in buf)
                    buf = buf[-1:] if len(buf) > 1 else []
                    if size >= 2 * 1024 * 1024: break
                buf.append((ts, turn))
            if buf: chunks.append(buf)
            emitted = False
            for i, chunk in enumerate(chunks):
                doc = dict(id=f'session:{provider}:{sid}#{i}', source='session',
                           title=f'{provider} session {sid}', text='\n\n'.join(t[1] for t in chunk),
                           updated=chunk[-1][0], path=str(p), cwd=cwd)
                n = len((json.dumps(doc, ensure_ascii=False) + '\n').encode())
                if counts['session_bytes'] + n > cap: break
                counts['session_bytes'] += emit(doc)
                counts['chunks'] += 1
                emitted = True
            counts['sessions'] += int(emitted)
    tmp.replace(target)
    manifest = dict(cutoff=cutoff, session_cap_bytes=cap, **counts,
                    corpus_bytes=target.stat().st_size,
                    sha256=hashlib.sha256(target.read_bytes()).hexdigest())
    (out / 'corpus-manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
    print(json.dumps(manifest, indent=2))

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=pathlib.Path, default=pathlib.Path.home() / '.feynest-memory-pilot')
    parser.add_argument('--cutoff', default='2026-12-02T05:52:00Z')
    parser.add_argument('--session-cap-mb', type=int, default=240)
    args = parser.parse_args()
    build(args.out, args.cutoff, args.session_cap_mb * 1024 * 1024)
