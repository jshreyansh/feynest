"""Structural checks only; imports no application, retrieval, or model code."""
from pathlib import Path
import collections
import hashlib
import json
import sys

ROOT = Path(__file__).resolve().parent
CATEGORIES = {'reworded', 'decision', 'superseded', 'temporal', 'howto', 'session', 'negative'}
SCOPES = {'you', 'workdesk', 'folder', 'worktree'}

def require(condition, label):
    if not condition:
        raise ValueError(label)

def jsonl(path):
    return [json.loads(line) for line in path.read_text().splitlines() if line.strip()]

def validate():
    docs, metadata = {}, {}
    for path in sorted((ROOT / 'notes').glob('*/*.md')):
        parts = path.read_text().split('---', 2)
        require(len(parts) == 3 and not parts[0].strip(), 'note frontmatter delimiters')
        meta = dict((k, json.loads(v)) for k, v in (line.split(': ', 1) for line in parts[1].strip().splitlines()))
        require(meta['scope'] in SCOPES and meta['scope'] == path.parent.name, 'scope/path agreement')
        require(meta['name'] == path.stem, 'name/path agreement')
        require(meta['status'] in {'active', 'outdated'}, 'note status')
        require(meta['kind'] in {'preference', 'decision', 'howto', 'fact', 'reference', 'event', 'handover'}, 'note kind')
        require(meta['tainted'] is False and bool(parts[2].strip()), 'note content')
        for field in ['description', 'author', 'created', 'updated']:
            require(isinstance(meta[field], str) and bool(meta[field]), 'note required strings')
        doc = 'note:' + meta['scope'] + '/' + meta['name']
        require(doc not in docs, 'unique note ID')
        docs[doc], metadata[doc] = parts[2].strip(), meta
    pairs = []
    for doc, meta in metadata.items():
        if 'supersedes' in meta:
            old = 'note:' + meta['scope'] + '/' + meta['supersedes']
            require(old in metadata, 'supersedes resolves')
            require(meta['status'] == 'active' and metadata[old]['status'] == 'outdated', 'supersession statuses')
            require(metadata[old].get('replaced_by') == meta['name'], 'reciprocal replacement')
            require(meta['updated'] > metadata[old]['updated'], 'replacement chronology')
            pairs.append((doc, old))
        if 'replaced_by' in meta:
            new = 'note:' + meta['scope'] + '/' + meta['replaced_by']
            require(new in metadata and metadata[new].get('supersedes') == meta['name'], 'replaced_by resolves reciprocally')
    sessions = jsonl(ROOT / 'sessions.jsonl')
    for row in sessions:
        require(set(row) == {'doc', 'cli', 'title', 'updated', 'text'}, 'session fields')
        require(all(isinstance(value, str) and value for value in row.values()), 'session strings')
        require(row['doc'].startswith('session:' + row['cli'] + ':'), 'session identifier')
        require(row['doc'] not in docs, 'unique session ID')
        docs[row['doc']] = row['text']
    rows = jsonl(ROOT / 'questions.jsonl')
    require(len(rows) == 60, 'question count')
    require(len({row['id'] for row in rows}) == len(rows), 'unique question IDs')
    require(len({row['query'].casefold().strip() for row in rows}) == len(rows), 'unique query text')
    used_sessions = set()
    for row in rows:
        require(set(row) == {'id', 'query', 'category', 'expected', 'forbidden', 'explain', 'evidence'}, 'question fields')
        require(all(isinstance(row[key], str) and row[key].strip() for key in ['id', 'query', 'category', 'explain']), 'question strings')
        require(row['category'] in CATEGORIES, 'question category')
        for key in ['expected', 'forbidden']:
            require(isinstance(row[key], list), 'label array')
            require(all(isinstance(doc, str) and doc in docs for doc in row[key]), 'label reference resolution')
            require(len(set(row[key])) == len(row[key]), 'no duplicate labels')
        require(not set(row['expected']) & set(row['forbidden']), 'disjoint labels')
        require((row['category'] == 'negative') == (not row['expected']), 'negative abstention labels')
        require(all(metadata.get(doc, {}).get('status', 'active') == 'active' for doc in row['expected']), 'active expected notes')
        require(isinstance(row['evidence'], list), 'evidence array')
        require({entry['doc'] for entry in row['evidence']} == set(row['expected']), 'evidence covers expected labels')
        for entry in row['evidence']:
            require(set(entry) == {'doc', 'quote'} and isinstance(entry['quote'], str) and entry['quote'] and entry['quote'] in docs[entry['doc']], 'exact evidence quote')
        if row['category'] == 'superseded':
            require(len(row['expected']) == len(row['forbidden']) == 1, 'superseded label pair')
            require((row['expected'][0], row['forbidden'][0]) in pairs, 'true supersession rather than unrelated active decisions')
        if row['category'] == 'session':
            require(all(doc.startswith('session:') for doc in row['expected']), 'session-only expected labels')
            used_sessions.update(row['expected'])
    counts = dict(sorted(collections.Counter(row['category'] for row in rows).items()))
    require(counts['negative'] >= 8 and set(counts) == CATEGORIES, 'category coverage')
    require(used_sessions == {row['doc'] for row in sessions}, 'all session chunks labeled')
    # These are deliberately concurrent policies, not replacement edges.
    concurrent = [
        ('workdesk/visitor-csv-current', 'workdesk/weather-csv-semicolon'),
        ('workdesk/archive-save-current', 'workdesk/incident-save-immediate'),
        ('workdesk/thumbnail-current', 'workdesk/public-preview-size'),
        ('workdesk/night-label-current', 'workdesk/rota-local-date'),
    ]
    for left, right in concurrent:
        require(metadata['note:' + left]['status'] == metadata['note:' + right]['status'] == 'active', 'concurrent policy status')
        require(('note:' + left, 'note:' + right) not in pairs and ('note:' + right, 'note:' + left) not in pairs, 'concurrent policy independence')
    manifest = ROOT / 'SHA256SUMS'
    if manifest.exists():
        entries = [line.split('  ', 1) for line in manifest.read_text().splitlines()]
        expected_paths = {str(path.relative_to(ROOT)) for path in ROOT.rglob('*') if path.is_file() and path != manifest}
        require({path for _, path in entries} == expected_paths and len(entries) == len(expected_paths), 'manifest exact coverage')
        for digest, relative in entries:
            require(hashlib.sha256((ROOT / relative).read_bytes()).hexdigest() == digest, 'manifest digest')
    elif '--require-manifest' in sys.argv:
        raise ValueError('manifest missing')
    return {
        'notes': len(metadata), 'noteScopes': dict(sorted(collections.Counter(meta['scope'] for meta in metadata.values()).items())),
        'activeNotes': sum(meta['status'] == 'active' for meta in metadata.values()), 'outdatedNotes': sum(meta['status'] == 'outdated' for meta in metadata.values()),
        'supersessionPairs': len(pairs), 'concurrentPolicyPairs': len(concurrent),
        'sessionChunks': len(sessions), 'labeledSessionChunks': len(used_sessions),
        'continuityPairs': sum(row['category'] == 'session' and len(row['expected']) == 2 for row in rows),
        'questions': len(rows), 'categories': counts,
        'expectedReferences': sum(len(row['expected']) for row in rows), 'forbiddenReferences': sum(len(row['forbidden']) for row in rows),
        'uniqueIdsAndQueries': True, 'allLabelsResolve': True, 'evidenceExact': True,
        'schemaStructureValid': True, 'enginesOrModelsRun': 0,
    }

if __name__ == '__main__':
    report = validate()
    if '--write-report' in sys.argv:
        require(not (ROOT / 'SHA256SUMS').exists(), 'do not rewrite a frozen report')
        (ROOT / 'STRUCTURAL-CHECKS.json').write_text(json.dumps(report, indent=2) + '\n')
    print(json.dumps(report, indent=2))
