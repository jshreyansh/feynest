#!/usr/bin/env python3
"""Explicit online setup only; index/search runners deny all network access.

Run with /usr/local/bin/python3. Packages and model assets stay in the pilot.
"""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import time

ROOT = Path(os.environ.get('FEYNEST_MEMORY_PILOT', '~/.feynest-memory-pilot')).expanduser().resolve()
MP = ROOT / 'engines/mempalace'
JS = ROOT / 'engines/inproc'
LOCKS = Path(__file__).resolve().parent / 'candidate-dependencies'


def space():
    if shutil.disk_usage(ROOT).free < 1.5 * 1024**3:
        raise RuntimeError('STOP: less than 1.5 GiB free')


def run(*args):
    space()
    child = subprocess.Popen(args)
    try:
        while child.poll() is None:
            space()
            time.sleep(1)
        if child.returncode:
            raise subprocess.CalledProcessError(child.returncode, args)
    except BaseException:
        child.terminate()
        child.wait()
        raise
    space()


def download(url, target):
    if target.exists():
        return
    target.parent.mkdir(parents=True, exist_ok=True)
    run('curl', '--fail', '--location', '--retry', '2', '--output', str(target), url)


def main():
    ROOT.mkdir(parents=True, exist_ok=True)
    space()
    if not (MP / 'venv/bin/python').exists():
        run('/usr/local/bin/python3', '-m', 'venv', str(MP / 'venv'))
    if not (MP / 'venv/lib/python3.12/site-packages/mempalace').exists():
        run(str(MP / 'venv/bin/python'), '-m', 'pip', 'install', '--no-cache-dir', '-r',
            str(LOCKS / 'mempalace-requirements.txt'))
    if not (JS / 'node_modules/@huggingface/transformers').exists():
        JS.mkdir(parents=True, exist_ok=True)
        for name in ['package.json', 'package-lock.json']:
            shutil.copyfile(LOCKS / name, JS / name)
        run('npm', 'ci', '--prefix', str(JS), '--no-audit', '--no-fund', '--cache', str(JS / 'npm-cache'))
    archive = MP / 'models/onnx.tar.gz'
    download('https://chroma-onnx-models.s3.amazonaws.com/all-MiniLM-L6-v2/onnx.tar.gz', archive)
    expected = '913d7300ceae3b2dbc2c50d1de4baacab4be7b9380491c27fab7418616a16ec3'
    if hashlib.sha256(archive.read_bytes()).hexdigest() != expected:
        raise RuntimeError('Chroma model archive SHA256 mismatch')
    if not (MP / 'models/onnx/model.onnx').exists():
        space()
        with tarfile.open(archive) as src:
            src.extractall(MP / 'models', filter='data')
        space()
    # The exact same fp32 ONNX weights and tokenizer are used in both arms.
    model = JS / 'models/Xenova/all-MiniLM-L6-v2'
    (model / 'onnx').mkdir(parents=True, exist_ok=True)
    for source, target in [(MP / 'models/onnx/model.onnx', model / 'onnx/model.onnx'),
                           (MP / 'models/onnx/tokenizer.json', model / 'tokenizer.json')]:
        if not target.exists():
            os.link(source, target)
    revision = '751bff37182d3f1213fa05d7196b954e230abad9'
    for name in ['config.json', 'tokenizer_config.json', 'special_tokens_map.json']:
        download(f'https://huggingface.co/Xenova/all-MiniLM-L6-v2/resolve/{revision}/{name}', model / name)
    manifest = {'mempalace': '3.12.0', 'transformers_js': '4.3.2', 'hf_config_revision': revision,
                'chroma_model_archive_sha256': expected,
                'shared_model': 'all-MiniLM-L6-v2 fp32 CPU, 384 dimensions, 256-token truncation'}
    (ROOT / 'engines/candidate-versions.json').write_text(json.dumps(manifest, indent=2) + '\n')
    repo = Path(__file__).resolve().parents[2]
    runners = [{'name': 'baseline', 'command': [shutil.which('node'), '--experimental-strip-types',
                str(repo / 'eval/memory/engine-eval.ts'), '--baseline']}]
    runners.extend({'name': name, 'command': ['sh', str(repo / 'eval/memory/runners' / (name + '.sh'))],
                    'installDir': str(JS if name == 'in-process' else MP)} for name in ['mempalace', 'in-process'])
    (ROOT / 'runners.json').write_text(json.dumps(runners, indent=2) + '\n')
    print(json.dumps(manifest))


if __name__ == '__main__':
    main()
