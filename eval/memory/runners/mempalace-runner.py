#!/usr/bin/env python3
"""Official MemPalace adapter. All runtime state is confined to the pilot root."""
import argparse
import json
import os
from pathlib import Path
import shutil
import sys
import time

ROOT = Path(os.environ.get('FEYNEST_MEMORY_PILOT', '~/.feynest-memory-pilot')).expanduser().resolve()
ENGINE = ROOT / 'engines/mempalace'
os.environ.update({
    'MEMPALACE_CONFIG_DIR': str(ENGINE / 'config'),
    'MEMPALACE_EMBEDDING_MODEL': 'minilm',
    'MEMPALACE_EMBEDDING_DEVICE': 'cpu',
    'MEMPALACE_BACKEND': 'chroma',
    'XDG_CACHE_HOME': str(ENGINE / 'cache'),
    'HF_HOME': str(ENGINE / 'cache/huggingface'),
    'HF_HUB_OFFLINE': '1', 'TRANSFORMERS_OFFLINE': '1',
    'ANONYMIZED_TELEMETRY': 'False', 'OTEL_SDK_DISABLED': 'true',
    'MEMPALACE_EMBEDDING_THREADS': '2',
})


def guard_network(event, args):
    if event in ('socket.connect', 'socket.getaddrinfo', 'socket.sendto'):
        raise RuntimeError('Pilot prohibits network: ' + event)


def confined(value):
    p = Path(value).expanduser().resolve()
    if not p.is_relative_to(ROOT):
        raise ValueError('Pilot writes must stay inside ' + str(ROOT))
    return p


def rows(file):
    with open(file) as src:
        for line in src:
            if line.strip():
                yield json.loads(line)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('command', choices=['index', 'search'])
    parser.add_argument('--store', required=True)
    parser.add_argument('--corpus')
    parser.add_argument('--questions')
    parser.add_argument('--out')
    parser.add_argument('--k', type=int, default=10)
    args = parser.parse_args()
    store = confined(args.store)
    # Installed assets must already exist: no first-query downloads or telemetry.
    sys.addaudithook(guard_network)
    from chromadb.utils.embedding_functions import ONNXMiniLM_L6_V2
    # Chroma hardcodes ~/.cache rather than respecting XDG_CACHE_HOME.
    ONNXMiniLM_L6_V2.DOWNLOAD_PATH = ENGINE / 'models'
    from mempalace.palace import get_collection
    if args.command == 'index':
        if shutil.disk_usage(ROOT).free < 1.5 * 1024**3:
            raise RuntimeError('Below 1.5 GiB free-space floor')
        store.mkdir(parents=True, exist_ok=True)
        col = get_collection(str(store), backend='chroma')
        docs = [d for d in rows(args.corpus)
                if d['source'] != 'note' or d.get('status', 'active') == 'active']
        existing = set(col.get(include=[])['ids']) if col.count() else set()
        stale = sorted(existing - {d['id'] for d in docs})
        # Rebuild this disposable index; source notes are never changed.
        if stale:
            col.delete(ids=stale)
        for start in range(0, len(docs), 16):
            if shutil.disk_usage(ROOT).free < 1.5 * 1024**3:
                raise RuntimeError('Below 1.5 GiB free-space floor')
            batch = docs[start:start + 16]
            col.upsert(
                ids=[d['id'] for d in batch],
                documents=[d['title'] + '\n' + d['text'] for d in batch],
                metadatas=[{
                    'source_file': d['id'], 'wing': d['source'],
                    'room': d.get('scope', 'session'), 'pilot_path': d['path'],
                    'created_at': d['updated'], 'filed_at': d['updated'],
                    'chunk_index': 0,
                } for d in batch],
            )
            print(f'indexed {min(start + 16, len(docs))}/{len(docs)}', file=sys.stderr)
        print(json.dumps({'documents': len(docs), 'network': 'denied'}))
    else:
        from mempalace.searcher import search_memories
        warmup = search_memories('Local memory retrieval warmup.', str(store), n_results=1)
        if warmup.get('error'):
            raise RuntimeError(warmup)
        out = confined(args.out)
        out.parent.mkdir(parents=True, exist_ok=True)
        with out.open('w') as dest:
            for q in rows(args.questions):
                start = time.perf_counter()
                result = search_memories(q['query'], str(store), n_results=args.k)
                if result.get('error'):
                    raise RuntimeError(result)
                hits = [{'doc': h['source_path'], 'score': h['similarity']}
                        for h in result.get('results', [])]
                dest.write(json.dumps({'id': q['id'], 'hits': hits,
                                       'ms': (time.perf_counter() - start) * 1000}) + '\n')


if __name__ == '__main__':
    main()
