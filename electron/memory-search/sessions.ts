/** Search only Feynest's masked transcript copies, joined to the record's
 * workdesk identity. Unscoped/ambiguous sessions fail closed. No CLI homes. */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { transcriptPath } from '../../shared/capture.ts';
import type { EngineSessionChunk } from './engine.ts';
import type { MemorySessionHit } from '../memory-engine.ts';
import {
  isTranscriptSizeLimitError,
  readTranscriptTextDetailed,
  resolveTranscriptPath,
} from '../transcript-codec.ts';

const MAX_BYTES = 32 * 1024 * 1024;
type Closure = { run: string; desk: string; end: number };

function timestamp(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  return typeof value === 'string' ? Date.parse(value) : NaN;
}
function text(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return '';
  return value.filter(b => b && ['text','input_text','output_text'].includes(b.type)).map(b => b.text ?? '').join('\n');
}
function inside(file: string, root: string): boolean {
  const rel = path.relative(fs.realpathSync(root), fs.realpathSync(file));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export async function readRecordedSessions(record: string, limits: { maxRecordBytes?: number } = {}): Promise<{ chunks: EngineSessionChunk[]; hits: Record<string, MemorySessionHit>; problem: string | null }> {
  const chunks: EngineSessionChunk[] = [], hits: Record<string, MemorySessionHit> = {};
  const issues = new Set<string>();
  if (!fs.existsSync(record)) return { chunks, hits, problem: null };
  const links = new Map<string, { provider: string; id: string; desks: Set<string>; private: boolean; closed: Closure[] }>();
  const starts = new Map<string, number>();
  let bytes = 0;
  let completeProvenance = true;
  const privateIds = new Set<string>();
  const maxRecordBytes = limits.maxRecordBytes ?? MAX_BYTES;
  try {
    const seenDays = new Set<string>();
    for (const name of fs.readdirSync(record).filter(n => /^\d{4}-\d{2}-\d{2}\.jsonl(?:\.zst)?$/.test(n)).sort().reverse()) {
      const day = name.slice(0, 10);
      if (seenDays.has(day)) continue;
      seenDays.add(day);
      const file = resolveTranscriptPath(path.join(record, `${day}.jsonl`));
      if (!file) continue;
      if (!inside(file, record)) { issues.add('record link outside data directory'); completeProvenance = false; continue; }
      const remaining = maxRecordBytes - bytes;
      if (remaining <= 0) { issues.add('record scan byte budget exceeded; all sessions withheld because provenance is incomplete'); completeProvenance = false; break; }
      let recordText: string;
      try {
        recordText = readTranscriptTextDetailed(file, { recordDir: record, maxOutputBytes: remaining }).text;
      } catch (error) {
        if (isTranscriptSizeLimitError(error)) {
          issues.add('record scan byte budget exceeded; all sessions withheld because provenance is incomplete');
          completeProvenance = false;
          break;
        }
        issues.add('malformed record entries; session provenance incomplete');
        completeProvenance = false;
        continue;
      }
      const size = Buffer.byteLength(recordText, 'utf8');
      if (bytes + size > maxRecordBytes) { issues.add('record scan byte budget exceeded; all sessions withheld because provenance is incomplete'); completeProvenance = false; break; }
      bytes += size;
      for (const line of recordText.split('\n').filter(Boolean)) {
        let e;
        try { e = JSON.parse(line); } catch { issues.add('malformed record entries; session provenance incomplete'); completeProvenance = false; continue; }
        if (e.privacy_scope && e.privacy_scope !== 'workspace') for (const id of [e.session_id, e.session]) if (typeof id === 'string') privateIds.add(id);
        if (e.kind === 'run_started' && typeof e.canvas === 'string' && typeof e.run_id === 'string' && e.privacy_scope === 'workspace') {
          starts.set(JSON.stringify([e.canvas, e.run_id]), timestamp(e.at));
        }
        const refs = e.kind === 'run_ended' ? e.transcripts ?? [] : e.kind === 'session' ? [{ provider: e.provider, session_id: e.session_id }] : [];
        for (const ref of refs) {
          if (!transcriptPath(ref.provider, ref.session_id)) continue;
          const key = `${ref.provider}:${ref.session_id}`;
          const link = links.get(key) ?? { provider: ref.provider, id: ref.session_id, desks: new Set<string>(), private: false, closed: [] as Closure[] };
          if (typeof e.canvas === 'string') link.desks.add(e.canvas);
          else link.private = true; // Missing workdesk on any link is ambiguous.
          if (e.privacy_scope && e.privacy_scope !== 'workspace') link.private = true;
          if (e.kind === 'run_ended' && typeof e.canvas === 'string' && typeof e.run_id === 'string' && e.privacy_scope === 'workspace') {
            link.closed.push({ desk: e.canvas, run: e.run_id, end: timestamp(e.at) });
          }
          links.set(key, link);
        }
      }
    }
    if (!completeProvenance) return { chunks, hits, problem: [...issues].join('; ') };
    for (const link of links.values()) {
      if (link.private || privateIds.has(link.id) || privateIds.has(`${link.provider}:${link.id}`) || link.desks.size !== 1) { issues.add('private or ambiguous session scope withheld'); continue; }
      const windows = link.closed.flatMap(({ desk, run, end }) => {
        const start = starts.get(JSON.stringify([desk, run]));
        return start !== undefined && Number.isFinite(start) && Number.isFinite(end) && start <= end ? [{ start, end }] : [];
      });
      if (!windows.length) { issues.add('session has no complete workspace run; withheld'); continue; }
      const baseFile = path.join(record, transcriptPath(link.provider, link.id)!);
      const file = resolveTranscriptPath(baseFile);
      if (!file) { issues.add('transcript copies missing'); continue; }
      if (!inside(file, record)) { issues.add('transcript link outside data directory'); continue; }
      const onDiskSize = fs.statSync(file).size;
      const maxForTranscript = Math.min(2 * 1024 * 1024, MAX_BYTES - bytes);
      if (onDiskSize > 2 * 1024 * 1024 || maxForTranscript <= 0) { issues.add('transcript scan byte budget exceeded'); continue; }
      let transcriptText: string;
      try {
        const decoded = readTranscriptTextDetailed(file, {
          recordDir: record,
          maxOutputBytes: maxForTranscript,
        });
        transcriptText = decoded.text;
        if (decoded.blobIssues.length > 0) {
          issues.add('transcript blob restore issues');
        }
      } catch (error) {
        if (isTranscriptSizeLimitError(error)) {
          issues.add('transcript scan byte budget exceeded');
        } else {
          issues.add('malformed transcript entries; session withheld');
        }
        continue;
      }
      const size = Buffer.byteLength(transcriptText, 'utf8');
      if (size > 2 * 1024 * 1024 || bytes + size > MAX_BYTES) { issues.add('transcript scan byte budget exceeded'); continue; }
      bytes += size;
      const cwds = new Set<string>(), turns: string[] = [];
      const roles = new Map<string,string>();
      let malformed = false;
      for (const line of transcriptText.split('\n').filter(Boolean)) {
        let e;
        try { e = JSON.parse(line); } catch { issues.add('malformed transcript entries; session withheld'); malformed = true; break; }
        const p = e.payload ?? {};
        const cwd = e.cwd ?? (e.type === 'session_meta' ? p.cwd : null) ?? e.data?.path?.cwd;
        if (typeof cwd === 'string' && path.isAbsolute(cwd)) cwds.add(path.resolve(cwd));
        let role = '', content = '';
        if (link.provider === 'claude' && ['user','assistant'].includes(e.type)) { role = e.message?.role; content = text(e.message?.content); }
        if (link.provider === 'codex' && e.type === 'response_item' && p.type === 'message') { role = p.role; content = text(p.content); }
        // agy's step log, as transcript-keeper exports it (electron/antigravity-transcript.ts).
        if (link.provider === 'antigravity' && ['user','assistant'].includes(e.type)) { role = e.message?.role; content = text(e.message?.content); }
        if (link.provider === 'opencode') {
          if (e.type === 'message') roles.set(e.id, e.data?.role);
          if (['user','assistant'].includes(e.type)) { role = e.type; content = text(e.data?.content ?? e.data?.text ?? e.data?.parts); }
          if (e.type === 'part' && e.data?.type === 'text') { role = roles.get(e.message_id) ?? ''; content = text(e.data.text); }
        }
        const at = timestamp(e.timestamp ?? e.time_created ?? e.time?.created);
        if (['user','assistant'].includes(role) && content.trim() && windows.some(({ start, end }) => at >= start && at <= end)) {
          turns.push(`${role}: ${content}`);
        }
      }
      if (malformed) continue;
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
