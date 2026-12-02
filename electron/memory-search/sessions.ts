/** Search only Tacit's masked transcript copies, joined to the record's
 * workdesk identity. Unscoped/ambiguous sessions fail closed. No CLI homes. */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { transcriptPath } from '../../shared/capture.ts';
import type { EngineSessionChunk } from './engine.ts';
import type { MemorySessionHit } from '../memory-engine.ts';

const MAX_BYTES = 32 * 1024 * 1024;
function text(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return '';
  return value.filter(b => b && ['text','input_text','output_text'].includes(b.type)).map(b => b.text ?? '').join('\n');
}
function inside(file: string, root: string): boolean {
  const rel = path.relative(fs.realpathSync(root), fs.realpathSync(file));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export async function readRecordedSessions(record: string): Promise<{ chunks: EngineSessionChunk[]; hits: Record<string, MemorySessionHit>; problem: string | null }> {
  const chunks: EngineSessionChunk[] = [], hits: Record<string, MemorySessionHit> = {};
  const issues = new Set<string>();
  if (!fs.existsSync(record)) return { chunks, hits, problem: null };
  const links = new Map<string, { provider: string; id: string; desks: Set<string>; private: boolean }>();
  let bytes = 0;
  try {
    for (const name of fs.readdirSync(record).filter(n => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(n)).sort().reverse()) {
      const file = path.join(record, name), size = fs.statSync(file).size;
      if (bytes + size > MAX_BYTES) { issues.add('record scan byte budget exceeded'); break; }
      if (!inside(file, record)) { issues.add('record link outside data directory'); continue; }
      bytes += size;
      for (const line of fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)) {
        let e;
        try { e = JSON.parse(line); } catch { issues.add('malformed record entries'); continue; }
        const refs = e.kind === 'run_ended' ? e.transcripts ?? [] : e.kind === 'session' ? [{ provider: e.provider, session_id: e.session_id }] : [];
        for (const ref of refs) {
          if (!transcriptPath(ref.provider, ref.session_id)) continue;
          const key = `${ref.provider}:${ref.session_id}`;
          const link = links.get(key) ?? { provider: ref.provider, id: ref.session_id, desks: new Set<string>(), private: false };
          if (typeof e.canvas === 'string') link.desks.add(e.canvas);
          if (e.privacy_scope && e.privacy_scope !== 'workspace') link.private = true;
          links.set(key, link);
        }
      }
    }
    for (const link of links.values()) {
      if (link.private || link.desks.size !== 1) { issues.add('private or ambiguous session scope withheld'); continue; }
      const file = path.join(record, transcriptPath(link.provider, link.id)!);
      if (!fs.existsSync(file)) { issues.add('transcript copies missing'); continue; }
      const size = fs.statSync(file).size;
      if (size > 2 * 1024 * 1024 || bytes + size > MAX_BYTES) { issues.add('transcript scan byte budget exceeded'); continue; }
      if (!inside(file, record)) { issues.add('transcript link outside data directory'); continue; }
      bytes += size;
      const cwds = new Set<string>(), turns: string[] = [];
      const roles = new Map<string,string>();
      for (const line of fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)) {
        let e;
        try { e = JSON.parse(line); } catch { issues.add('malformed transcript entries'); continue; }
        const p = e.payload ?? {};
        const cwd = e.cwd ?? (e.type === 'session_meta' ? p.cwd : null) ?? e.data?.path?.cwd;
        if (typeof cwd === 'string' && path.isAbsolute(cwd)) cwds.add(path.resolve(cwd));
        let role = '', content = '';
        if (link.provider === 'claude' && ['user','assistant'].includes(e.type)) { role = e.message?.role; content = text(e.message?.content); }
        if (link.provider === 'codex' && e.type === 'response_item' && p.type === 'message') { role = p.role; content = text(p.content); }
        if (link.provider === 'opencode') {
          if (e.type === 'message') roles.set(e.id, e.data?.role);
          if (['user','assistant'].includes(e.type)) { role = e.type; content = text(e.data?.content ?? e.data?.text ?? e.data?.parts); }
          if (e.type === 'part' && e.data?.type === 'text') { role = roles.get(e.message_id) ?? ''; content = text(e.data.text); }
        }
        if (['user','assistant'].includes(role) && content.trim()) turns.push(`${role}: ${content}`);
      }
      if (cwds.size !== 1) { issues.add('session folder unknown or ambiguous; withheld'); continue; }
      const cwd = [...cwds][0];
      let folder = cwd, worktree: string | null = null;
      try {
        const [top, common] = execFileSync('git', ['-C', cwd, 'rev-parse', '--show-toplevel', '--git-common-dir'], { encoding: 'utf8', timeout: 1500, stdio: ['ignore','pipe','ignore'] }).trim().split('\n');
        const commonDir = path.resolve(cwd, common);
        folder = path.basename(commonDir) === '.git' ? path.dirname(commonDir) : top;
        worktree = top === folder ? null : top;
      } catch { /* gone/non-repo folder keeps its exact recorded identity */ }
      const body = turns.join('\n\n');
      if (!body) continue;
      const updated = fs.statSync(file).mtime.toISOString();
      // Stable chunks at paragraph boundaries, with bounded model input handled
      // by the engine's overlapping passages.
      const parts = body.match(/[\s\S]{1,12000}/g) ?? [];
      parts.forEach((body, i) => {
        const id = `session:${link.provider}:${link.id}#${i}`;
        chunks.push({ id, folder, worktree, workdesk: [...link.desks][0], title: `${link.provider} session ${link.id}`, text: body, updated });
        hits[id] = { cli: link.provider, sessionId: link.id, title: `${link.provider} session ${link.id}`, snippet: body.replace(/\s+/g,' ').slice(0,240), updated, path: file };
      });
    }
  } catch (e) { issues.add(`session scan failed: ${e instanceof Error ? e.message : String(e)}`); }
  return { chunks, hits, problem: issues.size ? [...issues].join('; ') : null };
}
