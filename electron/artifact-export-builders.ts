import fs from "node:fs/promises";
import path from "node:path";
import type PptxGenJS from "pptxgenjs";
import AdmZip from "adm-zip";
import { marked, type Token, type Tokens } from "marked";
import { resolveArtifactFile } from "./artifact-store";
import { type BoardManifest } from "../shared/board";

export const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
export async function readExportFile(dir: string, rel: string): Promise<Buffer> {
  const file = resolveArtifactFile(dir, rel);
  if (!file) throw new Error(`Unsafe or missing artifact file: ${rel}`);
  return fs.readFile(file);
}
export async function buildDocxFromMarkdown(markdown: string, title: string): Promise<Buffer> {
  const { Document, Packer, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell, WidthType, BorderStyle, ExternalHyperlink } = await import("docx");
  type RunItem = InstanceType<typeof TextRun> | InstanceType<typeof ExternalHyperlink>;
  const runs = (tokens: Token[], style: { bold?: boolean; italics?: boolean } = {}): RunItem[] =>
    tokens.flatMap((t): RunItem[] => {
      if (t.type === 'strong' || t.type === 'em') return runs(t.tokens ?? [], { ...style, [t.type === 'strong' ? 'bold' : 'italics']: true });
      if (t.type === 'link') return /^https?:|^mailto:/i.test(t.href) ? [new ExternalHyperlink({ link: t.href, children: runs(t.tokens ?? [], style) })] : runs(t.tokens ?? [], style);
      if (t.type === 'br') return [new TextRun({ break: 1 })];
      return [new TextRun({ text: 'text' in t ? String(t.text) : t.raw, ...style, ...(t.type === 'codespan' ? { font: 'Courier New' } : {}) })];
    });
  const numbering: Array<import('docx').INumberingOptions['config'][number]> = [];
  const blocks = (tokens: Token[]): (InstanceType<typeof Paragraph> | InstanceType<typeof Table>)[] => tokens.flatMap((t): (InstanceType<typeof Paragraph> | InstanceType<typeof Table>)[] => {
    if (t.type === 'space' || t.type === 'html') return [];
    if (t.type === 'heading') return [new Paragraph({ heading: [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4][Math.min(t.depth, 4)-1], children: runs(t.tokens ?? []) })];
    if (t.type === 'list') {
      const list = t as Tokens.List;
      const reference = `list-${numbering.length}`;
      numbering.push({ reference, levels: [{ level: 0, format: list.ordered ? 'decimal' : 'bullet', text: list.ordered ? '%1.' : '•', start: Number(list.start) || 1, style: { paragraph: { indent: { left: 720, hanging: 360 } } } }] });
      return list.items.flatMap(item => {
        const content = item.tokens.filter(x => x.type !== 'list').flatMap(x => 'tokens' in x && x.tokens ? x.tokens : marked.lexer('text' in x ? String(x.text) : x.raw).flatMap(y => 'tokens' in y ? y.tokens ?? [] : []));
        return [new Paragraph({ children: runs(content), numbering: { reference, level: 0 } }), ...blocks(item.tokens.filter(x => x.type === 'list'))];
      });
    }
    if (t.type === 'code') return String(t.text).split('\n').map((line: string) => new Paragraph({ children: [new TextRun({ text: line, font: 'Courier New' })], shading: { fill: 'F5F4F0' } }));
    if (t.type === 'table') return [new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [t.header, ...t.rows].map((row, i) => new TableRow({ tableHeader: i === 0, children: row.map((cell: Tokens.TableCell) => new TableCell({ ...(i === 0 ? { shading: { fill: 'F5F4F0' } } : {}), children: [new Paragraph({ children: runs(cell.tokens, { bold: i === 0 }) })] })) })) })];
    if (t.type === 'blockquote') return [new Paragraph({ children: runs(marked.Lexer.lexInline(String(t.text)), { italics: true }), indent: { left: 360 } })];
    if (t.type === 'hr') return [new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: '57534E' } } })];
    return [new Paragraph({ children: runs('tokens' in t && t.tokens ? t.tokens : [{ type: 'text', raw: t.raw, text: 'text' in t ? String(t.text) : t.raw }]) })];
  });
  const children = blocks(marked.lexer(markdown));
  return Packer.toBuffer(new Document({ title, numbering: { config: numbering }, sections: [{ children }] }));
}
export const splitExportSlides = (markdown: string): string[] => markdown.split(/\n-{3,}\s*\n/);
export async function buildPptxFromSlidesMarkdown(markdown: string, title: string): Promise<Buffer> {
  const pptxMod = await import("pptxgenjs");
  const PptxConstructor = (pptxMod.default ?? pptxMod) as unknown as typeof PptxGenJS;
  const pptx = new PptxConstructor(); pptx.layout = 'LAYOUT_WIDE'; pptx.title = title;
  for (const source of splitExportSlides(markdown)) {
    const slide = pptx.addSlide(); slide.background = { color: 'F5F4F0' };
    const notes = [...source.matchAll(/<!--\s*notes:\s*([\s\S]*?)-->/gi)].map(m => m[1]);
    if (notes.length) slide.addNotes(notes.join("\n"));
    let y = 0.5;
    for (const t of marked.lexer(source.replace(/<!--\s*notes:[\s\S]*?-->/gi, ''))) {
      if (t.type === 'space' || t.type === 'html') continue;
      const heading = t.type === 'heading'; const code = t.type === 'code';
      const lines = t.type === 'list' ? (t as Tokens.List).items.map((i: Tokens.ListItem) => `${t.ordered ? `${Number(t.start) + t.items.indexOf(i)}.` : '•'} ${i.text}`) : ['text' in t ? String(t.text) : t.raw];
      for (const text of lines) {
        const h = Math.max(0.45, Math.ceil(text.length / (heading ? 55 : 95)) * (heading ? 0.55 : 0.32) + (text.split('\n').length-1)*0.3);
        slide.addText(text, { x: 0.65, y, w: 12, h, fontFace: code ? 'Courier New' : 'Arial', fontSize: heading ? (t.type === 'heading' && t.depth === 1 ? 32 : 25) : code ? 15 : 19, color: heading ? '1C1917' : '57534E', bold: heading, breakLine: false, margin: 0, fit: 'shrink', ...(code ? { fill: { color: 'E7E5E4' } } : {}) }); y += h + 0.16;
      }
    }
    slide.addShape(pptx.ShapeType.rect, { x: 0.65, y: 0.24, w: 0.6, h: 0.04, fill: { color: '2F5EA6' }, line: { color: '2F5EA6' } });
  }
  return Buffer.from(await pptx.write({ outputType: 'nodebuffer' }) as Buffer);
}
const mime = (rel: string) => ({ '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.svg':'image/svg+xml', '.webp':'image/webp', '.gif':'image/gif', '.woff2':'font/woff2', '.woff':'font/woff', '.ttf':'font/ttf' }[path.extname(rel).toLowerCase()] ?? 'application/octet-stream');
async function replaceAsync(input: string, regex: RegExp, replace: (...match: string[]) => Promise<string>): Promise<string> {
  const matches = [...input.matchAll(regex)]; const replacements = await Promise.all(matches.map(m => replace(...m)));
  let i = 0; return input.replace(regex, () => replacements[i++]);
}
export async function buildSingleFileHtml(dir: string, entryRel: string, opts: { kitDir?: string; maxInlineBytes?: number } = {}): Promise<{ html: string; bytes: number; inlinedCount: number }> {
  let inlinedCount = 0, total = 0;
  const local = (base: string, url: string): string | null => {
    if (/^(?:[a-z][a-z\d+.-]*:|\/|#)/i.test(url)) return null;
    let decoded: string; try { decoded = decodeURIComponent(url.split(/[?#]/)[0]); } catch { return null; }
    if (decoded.includes('\\') || decoded.split('/').includes('..') || decoded.startsWith('/')) return null;
    return path.posix.join(path.posix.dirname(base), decoded);
  };
  const asset = async (root: string, rel: string): Promise<Buffer | null> => {
    const file = resolveArtifactFile(root, rel); if (!file) return null;
    const data = await fs.readFile(file); total += data.length;
    if (total > (opts.maxInlineBytes ?? 50 * 1024 * 1024)) throw new Error('Single-file export exceeds inline size limit');
    inlinedCount++; return data;
  };
  const css = async (text: string, root: string, base: string): Promise<string> => replaceAsync(text, /url\(\s*["']?([^\s"')]+)["']?\s*\)/gi, async (all, url) => {
    const rel = local(base, url); const data = rel ? await asset(root, rel) : null;
    return data ? `url("data:${mime(rel!)};base64,${data.toString('base64')}")` : all;
  });
  let html = (await readExportFile(dir, entryRel)).toString('utf8');
  html = await replaceAsync(html, /<link\b[^>]*>/gi, async all => {
    if (!/\brel\s*=\s*["']stylesheet["']/i.test(all)) return all;
    const url = /\bhref\s*=\s*["']([^"']+)["']/i.exec(all)?.[1]; if (!url) return all;
    const kit = url.startsWith('/__feynest/kit/v1/') && opts.kitDir;
    const root = kit ? opts.kitDir! : dir; const rel = kit ? local('index.html', url.slice('/__feynest/kit/v1/'.length)) : local(entryRel, url);
    const data = rel ? await asset(root, rel) : null;
    return data ? `<style>${(await css(data.toString('utf8'), root, rel!)).replace(/<\/style/gi, '<\\/style')}</style>` : all;
  });
  html = await replaceAsync(html, /<script\b([^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*)>\s*<\/script\s*>/gi, async (all, attrs, url) => {
    const kitBoot = url === '/__feynest/kit/v1/boot.js' && opts.kitDir;
    const root = kitBoot ? opts.kitDir! : dir;
    const rel = kitBoot ? 'boot.js' : local(entryRel, url);
    const data = rel ? await asset(root, rel) : null;
    return data ? `<script${attrs.replace(/\bsrc\s*=\s*["'][^"']+["']/i, '').replace(/\bintegrity\s*=\s*["'][^"']*["']/i, '')}>${data.toString('utf8').replace(/<\/script/gi, '<\\/script')}</script>` : all;
  });
  html = await replaceAsync(html, /<img\b[^>]*>/gi, async all => {
    const url = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(all)?.[1]; const rel = url ? local(entryRel, url) : null; const data = rel ? await asset(dir, rel) : null;
    return data ? all.replace(/\bsrc\s*=\s*["'][^"']+["']/i, `src="data:${mime(rel!)};base64,${data.toString('base64')}"`) : all;
  });
  return { html, bytes: Buffer.byteLength(html), inlinedCount };
}
export async function buildBoardPrototypeHtml(dir: string, board: BoardManifest, opts: { kitDir?: string } = {}): Promise<{ html: string; bytes: number }> {
  const tokens = board.tokensFile ? (await readExportFile(dir, board.tokensFile)).toString('utf8') : '';
  const frames = await Promise.all(board.artboards.map(async (a, i) => {
    let { html } = await buildSingleFileHtml(dir, a.file, opts);
    const style = `<style>${tokens.replace(/<\/style/gi, '<\\/style')}</style>`;
    html = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, m => m + style) : style + html;
    return `<section data-page="${i}" ${i ? 'hidden' : ''}><h2>${escapeHtml(a.title)}</h2><iframe sandbox="allow-scripts" title="${escapeHtml(a.title)}" style="width:${a.width}px;max-width:100%;height:${a.height}px;border:0" srcdoc="${escapeHtml(html)}"></iframe><nav>${(board.flows ?? []).filter(f => f.from === a.id).map(f => `<button data-go="${board.artboards.findIndex(a => a.id === f.to)}">${escapeHtml(f.label ?? f.to)}</button>`).join('')}</nav></section>`;
  }));
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(board.title ?? 'Prototype')}</title><style>body{margin:0;background:#F5F4F0;color:#1C1917;font-family:Arial}header{padding:16px;position:sticky;top:0;background:inherit}button{padding:8px;margin:4px;cursor:pointer}main{text-align:center}section[hidden]{display:none}@media print{@page{size:${Math.max(...board.artboards.map(a => a.width))}px ${Math.max(...board.artboards.map(a => a.height))}px;margin:0}body{margin:0}section{height:${Math.max(...board.artboards.map(a => a.height))}px;overflow:hidden}header,nav,h2{display:none}section[hidden],section{display:block;break-after:page}iframe{max-width:100%}}</style></head><body><header><button id="prev">Previous</button>${board.artboards.map((a, i) => `<button data-go="${i}">${escapeHtml(a.title)}</button>`).join('')}<button id="next">Next</button></header><main>${frames.join('')}</main><script>let current=0;const pages=[...document.querySelectorAll('[data-page]')];function show(n){current=(n+pages.length)%pages.length;pages.forEach((p,i)=>p.hidden=i!==current)}document.querySelectorAll('[data-go]').forEach(b=>b.onclick=()=>show(Number(b.dataset.go)));document.getElementById('prev').onclick=()=>show(current-1);document.getElementById('next').onclick=()=>show(current+1);</script></body></html>`;
  return { html, bytes: Buffer.byteLength(html) };
}
export async function buildVegaSvg(specJson: string, theme: 'dark' | 'light' = 'light'): Promise<string> {
  const vl = await import('vega-lite'); const vega = await import('vega');
  const spec = JSON.parse(specJson);
  // Export is offline: URL-backed data and images must not trigger network or disk IO.
  const check = (v: unknown): void => { if (!v || typeof v !== 'object') return; for (const [key, value] of Object.entries(v)) { if (key === 'url' || key === 'href') throw new Error('External Vega resources are not supported in offline export'); check(value); } };
  check(spec);
  const compiled = vl.compile(spec).spec;
  const view = new vega.View(vega.parse(compiled), { renderer: 'none' }).background(theme === 'dark' ? '#1C1917' : '#FFFFFF');
  try { return await view.toSVG(); } finally { view.finalize(); }
}
export async function exportFileList(dir: string, includeVersions = false): Promise<string[]> {
  const files: string[] = [];
  const visit = async (rel: string): Promise<void> => {
    for (const e of await fs.readdir(path.join(dir, rel), { withFileTypes: true })) {
      if (e.isSymbolicLink() || e.name === '.DS_Store' || (!includeVersions && !rel && e.name === '.versions')) continue;
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await visit(child);
      else if (e.isFile() && resolveArtifactFile(dir, child)) files.push(child);
    }
  }; await visit(''); return files.sort();
}
export async function buildZipArchive(dir: string, opts: { includeVersions?: boolean } = {}): Promise<Buffer> {
  const zip = new AdmZip(); for (const rel of await exportFileList(dir, opts.includeVersions)) zip.addFile(rel, await readExportFile(dir, rel)); return zip.toBuffer();
}
