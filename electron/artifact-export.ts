import { BrowserWindow, dialog, type Session } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { marked } from 'marked';
import { artifactPageUrl, slugify, viewerFor, type ArtifactManifest } from '../shared/artifacts';
import { exportOptionsFor, type ArtifactExportFormat, type ArtifactExportResult } from '../shared/artifact-export';
import { parseBoardManifest } from '../shared/board';
import { captureArtifact } from './artifact-capture';
import { guardArtifactContents } from './artifact-sandbox';
import { buildDocxFromMarkdown, buildPptxFromSlidesMarkdown, buildSingleFileHtml, buildBoardPrototypeHtml, buildVegaSvg, buildZipArchive, readExportFile, exportFileList, splitExportSlides, escapeHtml } from './artifact-export-builders';

interface ExportOptions { ses: Session; key: string; dir: string; manifest: ArtifactManifest; format: ArtifactExportFormat; parentWindow?: BrowserWindow | null; kitDir?: string }
async function deadline<T>(promise: Promise<T>, ms = 30000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Artifact export timed out')), ms); })]); }
  finally { clearTimeout(timer); }
}
async function render<T>(opts: ExportOptions, url: string, size: { width: number; height: number }, action: (win: BrowserWindow) => Promise<T>, html?: string, scale = 1): Promise<T> {
  const win = new BrowserWindow({ show: false, ...size, useContentSize: true, webPreferences: { session: opts.ses, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, offscreen: true, backgroundThrottling: false } });
  guardArtifactContents(win.webContents); win.webContents.setAudioMuted(true);
  try {
    await deadline(win.loadURL(url));
    if (html !== undefined) await win.webContents.executeJavaScript(`document.open();document.write(${JSON.stringify(html)});document.close()`);
    await deadline(win.webContents.executeJavaScript(`Promise.all([document.fonts.ready,...Array.from(document.images).map(i=>i.complete?Promise.resolve():new Promise(r=>{i.onload=r;i.onerror=r}))]).then(()=>true)`));
    await new Promise(resolve => setTimeout(resolve, 1000));
    if (scale !== 1) { win.webContents.setZoomFactor(scale); win.setContentSize(size.width * scale, size.height * scale); await new Promise(resolve => setTimeout(resolve, 150)); }
    return await deadline(action(win));
  } finally { if (!win.isDestroyed()) win.destroy(); }
}
async function boardFor(opts: ExportOptions) {
  const parsed = parseBoardManifest(JSON.parse((await readExportFile(opts.dir, opts.manifest.entry)).toString('utf8')));
  if (!parsed.ok) throw new Error(parsed.error); return parsed.board;
}
/** Main-process only. IPC callers must first resolve/authorize the artifact key. */
export async function exportArtifact(opts: ExportOptions): Promise<ArtifactExportResult> {
  const { dir, key, manifest, format } = opts;
  const option = exportOptionsFor(manifest.kind, manifest.entry).find(o => o.format === format);
  // Source and archive formats are also supported for callers with an explicit format.
  const folder = ['png-per-artboard', 'png-per-slide', 'originals'].includes(format);
  const extensions: Record<ArtifactExportFormat, string> = { docx:'docx', pptx:'pptx', pdf:'pdf', png:'png', 'png-per-artboard':'folder', 'png-per-slide':'folder', svg:'svg', 'html-single':'html', 'html-prototype':'html', markdown:'md', source:path.extname(manifest.entry).slice(1) || 'txt', originals:'folder', zip:'zip', 'feynest-bundle':'feynest' };
  const ext = format === 'source' ? extensions.source : option?.extension ?? extensions[format];
  if (!ext) throw new Error('Unsupported export format');
  let outputPath: string | undefined;
  if (folder) {
    const settings: Electron.OpenDialogOptions = { title: 'Export artifact', properties: ['openDirectory', 'createDirectory'] };
    const result = opts.parentWindow ? await dialog.showOpenDialog(opts.parentWindow, settings) : await dialog.showOpenDialog(settings);
    if (result.canceled || !result.filePaths[0]) return { canceled: true, format };
    // Keep exports in a fresh directory: never overwrite a selected folder's files.
    outputPath = await fs.mkdtemp(path.join(result.filePaths[0], `${slugify(manifest.title)}-`));
  } else {
    const settings: Electron.SaveDialogOptions = { defaultPath: `${slugify(manifest.title)}.${ext}`, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] };
    const result = opts.parentWindow ? await dialog.showSaveDialog(opts.parentWindow, settings) : await dialog.showSaveDialog(settings);
    if (result.canceled || !result.filePath) return { canceled: true, format };
    outputPath = result.filePath;
  }
  let bytes = 0, fileCount = 0;
  const write = async (data: string | Buffer, rel?: string) => {
    const dest = rel ? path.join(outputPath!, rel) : outputPath!;
    await fs.mkdir(path.dirname(dest), { recursive: true }); await fs.writeFile(dest, data);
    bytes += Buffer.isBuffer(data) ? data.length : Buffer.byteLength(data); fileCount++;
  };
  const source = async () => (await readExportFile(dir, manifest.entry)).toString('utf8');
  const url = artifactPageUrl(key, manifest, { theme: 'light' });
  switch (format) {
    case 'docx': await write(await buildDocxFromMarkdown(await source(), manifest.title)); break;
    case 'pptx': await write(await buildPptxFromSlidesMarkdown(await source(), manifest.title)); break;
    case 'markdown': case 'source': await write(await readExportFile(dir, manifest.entry)); break;
    case 'zip': case 'feynest-bundle': await write(await buildZipArchive(dir, { includeVersions: format === 'feynest-bundle' })); break;
    case 'originals': for (const rel of await exportFileList(dir)) await write(await readExportFile(dir, rel), rel); break;
    case 'html-prototype': await write((await buildBoardPrototypeHtml(dir, await boardFor(opts), opts)).html); break;
    case 'html-single': {
      const viewer = viewerFor(manifest.entry);
      if (viewer === 'markdown' || viewer === 'slides') {
        const markdown = await source();
        const body = viewer === 'slides' ? splitExportSlides(markdown).map((s, i) => `<section id="slide-${i+1}">${marked.parse(s)}</section>`).join('') : marked.parse(markdown);
        // Use the same inliner for local markdown images without writing temporary artifact files.
        const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(manifest.title)}</title><style>body{font:18px/1.6 Georgia;margin:40px auto;max-width:1000px;color:#1C1917;background:#F5F4F0}img{max-width:100%}pre{white-space:pre-wrap}section{min-height:80vh;break-after:page}nav{position:fixed;bottom:12px;right:12px}table{border-collapse:collapse}td,th{border:1px solid;padding:8px}</style></head><body>${body}${viewer === 'slides' ? '<nav><button onclick="location.hash=\'slide-\'+Math.max(1,Number(location.hash.split(\'-\')[1]||1)-1)">Previous</button><button onclick="location.hash=\'slide-\'+Math.min(document.querySelectorAll(\'section\').length,Number(location.hash.split(\'-\')[1]||1)+1)">Next</button></nav>' : ''}</body></html>`;
        // Rendered Markdown's local resources are resolved against its source directory.
        const replaced = await inlineMarkdownImages(html, dir, manifest.entry);
        await write(replaced);
      } else await write((await buildSingleFileHtml(dir, manifest.entry, opts)).html);
      break;
    }
    case 'pdf': {
      const board = manifest.kind === 'board' || viewerFor(manifest.entry) === 'board';
      const html = board ? (await buildBoardPrototypeHtml(dir, await boardFor(opts), opts)).html : undefined;
      await write(await render(opts, url, { width: 1440, height: 900 }, win => win.webContents.printToPDF({ printBackground: true, landscape: board || manifest.kind === 'slides', preferCSSPageSize: true }), html)); break;
    }
    case 'png':
      // captureArtifact's 2560px viewport gives the standard 1280px export a 2x raster.
      await write(await captureArtifact(opts.ses, key, manifest, { width: 2560, height: 1600, theme: 'light' })); break;
    case 'png-per-artboard': {
      const board = await boardFor(opts);
      for (const [i, a] of board.artboards.entries()) {
        await readExportFile(dir, a.file);
        const artUrl = artifactPageUrl(key, { entry: a.file }, { theme: 'light' });
        const html = (await buildSingleFileHtml(dir, a.file, opts)).html;
        const tokens = board.tokensFile ? (await readExportFile(dir, board.tokensFile)).toString('utf8') : '';
        const tokenStyle = `<style>${tokens.replace(/<\/style/gi, '<\\/style')}</style>`;
        const wrapped = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, m => `${m}${tokenStyle}`) : tokenStyle + html;
        await write(await render(opts, artUrl, { width: a.width, height: a.height }, async win => (await win.webContents.capturePage()).toPNG(), wrapped, 2), `${String(i+1).padStart(2,'0')}-${a.id}.png`);
      } break;
    }
    case 'png-per-slide': {
      const slides = splitExportSlides(await source());
      for (let i = 0; i < slides.length; i++) await write(await render(opts, `${url}#${i+1}`, { width: 1280, height: 720 }, async win => (await win.webContents.capturePage()).toPNG()), `slide-${String(i+1).padStart(2,'0')}.png`);
      break;
    }
    case 'svg':
      if (/\.svg$/i.test(manifest.entry)) await write(await readExportFile(dir, manifest.entry));
      else if (viewerFor(manifest.entry) === 'chart') await write(await buildVegaSvg(await source()));
      else await write(await render(opts, url, { width: 1440, height: 900 }, async win => {
        const svg: unknown = await win.webContents.executeJavaScript("document.querySelector('svg')?.outerHTML");
        if (typeof svg !== 'string' || !svg.startsWith('<svg')) throw new Error('Artifact did not render an SVG'); return svg;
      }));
      break;
  }
  return { format, outputPath, bytes, fileCount };
}
async function inlineMarkdownImages(html: string, dir: string, entry: string): Promise<string> {
  for (const match of [...html.matchAll(/<img\b[^>]*\bsrc="([^"]+)"[^>]*>/gi)]) {
    const url = match[1]; if (/^(?:[a-z][a-z\d+.-]*:|\/|#)/i.test(url)) continue;
    const decoded = decodeURIComponent(url); if (decoded.split('/').includes('..') || decoded.includes('\\')) continue;
    const rel = path.posix.join(path.posix.dirname(entry), decoded);
    const { resolveArtifactFile } = await import('./artifact-store'); if (!resolveArtifactFile(dir, rel)) continue;
    const image = await readExportFile(dir, rel); const ext = path.extname(rel).slice(1).replace('jpg', 'jpeg');
    html = html.replace(match[0], match[0].replace(url, `data:image/${ext};base64,${image.toString('base64')}`));
  } return html;
}
