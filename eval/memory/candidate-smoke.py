#!/usr/bin/env python3
"""End-to-end smoke test on three real notes, with network-denied runners."""
import json
from pathlib import Path
import subprocess
import sqlite3
import struct
import uuid

root = Path.home() / '.feynest-memory-pilot'
target = root / 'smoke' / str(uuid.uuid4())
target.mkdir(parents=True)
docs = [json.loads(line) for line in (root / 'corpus.jsonl').read_text().splitlines()]
docs = [doc for doc in docs if doc['source'] == 'note' and doc.get('status') == 'active'][:3]
hidden = dict(docs[0], id='note:smoke/pending', status='pending',
              title='Unapproved hidden memory', text='Private pending content must not be retrieved.')
corpus = target / 'corpus.jsonl'
corpus.write_text(''.join(json.dumps(d) + '\n' for d in docs + [hidden]))
questions = target / 'questions.jsonl'
questions.write_text(''.join(json.dumps({'id': str(i), 'query': d['title']}) + '\n' for i, d in enumerate(docs)))
repo = Path(__file__).resolve().parents[2]
for name in ['mempalace', 'in-process']:
    runner = ['sh', str(repo / 'eval/memory/runners' / (name + '.sh'))]
    store = target / name
    out = target / (name + '.jsonl')
    subprocess.run(runner + ['index', '--store', str(store), '--corpus', str(corpus)], check=True)
    subprocess.run(runner + ['search', '--store', str(store), '--questions', str(questions), '--k', '3', '--out', str(out)], check=True)
    results = [json.loads(line) for line in out.read_text().splitlines()]
    assert len(results) == len(docs)
    for i, result in enumerate(results):
        assert result['id'] == str(i) and result['ms'] >= 0
        assert result['hits'][0]['doc'] == docs[i]['id'], (name, i, result)
        assert all(h['doc'] in {d['id'] for d in docs} for h in result['hits'])
    # Rebuild must remove stale entries as well as accept repeated runs.
    corpus.write_text(json.dumps(docs[0]) + '\n')
    subprocess.run(runner + ['index', '--store', str(store), '--corpus', str(corpus)], check=True)
    subprocess.run(runner + ['search', '--store', str(store), '--questions', str(questions), '--k', '3', '--out', str(out)], check=True)
    assert all(h['doc'] == docs[0]['id'] for row in out.read_text().splitlines() for h in json.loads(row)['hits'])
    corpus.write_text(''.join(json.dumps(d) + '\n' for d in docs + [hidden]))
    print(name + ': passed title retrieval, pending exclusion, result IDs, and stale-document rebuild with network denied')

# Verify that sharing model assets really produces the same embedding, rather
# than assuming different inference wrappers pool/truncate identically.
mp = sqlite3.connect('file:' + str(target / 'mempalace/chroma.sqlite3') + '?mode=ro', uri=True)
js = sqlite3.connect('file:' + str(target / 'in-process/index.sqlite') + '?mode=ro', uri=True)
a = mp.execute('SELECT vector FROM embeddings_queue WHERE id=? AND vector IS NOT NULL ORDER BY seq_id DESC LIMIT 1', (docs[0]['id'],)).fetchone()[0]
b = js.execute('SELECT vector FROM docs WHERE id=?', (docs[0]['id'],)).fetchone()[0]
av, bv = struct.unpack('<384f', a), struct.unpack('<384f', b)
cosine = sum(x*y for x, y in zip(av, bv)) / (sum(x*x for x in av) * sum(y*y for y in bv)) ** .5
assert cosine > .9999, cosine
print(f'Cross-runtime embedding parity: cosine {cosine:.8f}')
