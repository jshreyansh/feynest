import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { BOARD_SCHEMA, parseBoardManifest, type BoardManifest } from '../shared/board';
import { exportOptionsFor } from '../shared/artifact-export';
import { buildDocxFromMarkdown, buildPptxFromSlidesMarkdown, buildSingleFileHtml, buildBoardPrototypeHtml, buildVegaSvg, buildZipArchive } from '../electron/artifact-export-builders';
const board: BoardManifest = { schema: BOARD_SCHEMA, title:'Demo', tokensFile:'tokens.css', artboards:[{id:'first',title:'First',file:'one.html',x:0,y:0,width:800,height:600},{id:'second',title:'Second',file:'two.html',x:900,y:0,width:400,height:600}], flows:[{from:'first',to:'second',label:'Continue'}], tweaks:[{var:'--radius',label:'Radius',kind:'range',value:4}] };
async function fixture(t: Parameters<Parameters<typeof test>[1]>[0]) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'artifact-export-')); t.after(()=>fs.rm(dir,{recursive:true,force:true})); return dir;
}
test('board schema accepts flows and tweaks and rejects invalid manifests', () => {
  assert.equal(parseBoardManifest(board).ok,true);
  for (const bad of [{...board,schema:'wrong'},{...board,artboards:[]},{...board,artboards:[board.artboards[0],board.artboards[0]]},{...board,artboards:[{...board.artboards[0],file:'../escape.html'}]}]) assert.equal(parseBoardManifest(bad).ok,false);
});
test('exact type-aware export lists', () => {
  const cases = [ ['board','board.json',['png-per-artboard','pdf','html-prototype','zip','feynest-bundle']], ['slides','talk.slides.md',['pptx','pdf','png-per-slide','html-single']], ['doc','readme.md',['docx','pdf','markdown','html-single']], ['chart','chart.vl.json',['svg','png','pdf','source']], ['page','index.html',['html-single','pdf','png','feynest-bundle']], ['gallery','gallery.json',['originals','zip','feynest-bundle']], ['3d','model.glb',['originals','zip','feynest-bundle']] ] as const;
  for (const [kind,entry,formats] of cases) assert.deepEqual(exportOptionsFor(kind,entry).map(o=>o.format),formats);
});
test('DOCX contains native headings, styled paragraphs, lists, code and table cells', async () => {
  const data = await buildDocxFromMarkdown('# Heading\n\nParagraph **bold** *italic* `inline` [link](https://example.com)\n\n- List item\n\n1. Ordered item\n\n```js\nconst answer = 42;\n```\n\n| Name | Value |\n| --- | --- |\n| Cell | Test |\n\n> Quote\n\n---', 'Document');
  assert.equal(data.subarray(0,4).toString(),'PK\x03\x04'); const xml = new AdmZip(data).readAsText('word/document.xml');
  for (const s of ['Heading','Paragraph','List item','Ordered item','const answer','Cell','Quote','w:tbl','Heading1','w:b','w:i','Courier New','w:hyperlink']) assert.ok(xml.includes(s),s);
});
test('PPTX contains editable slides and speaker notes', async () => {
  const data = await buildPptxFromSlidesMarkdown('# First\n\n- Bullet\n\n<!-- notes: Say hello -->\n---\n# Second\n\n```js\nlet x = 1\n```','Deck');
  assert.equal(data.subarray(0,4).toString(),'PK\x03\x04'); const zip = new AdmZip(data);
  assert.match(zip.readAsText('ppt/slides/slide1.xml'),/First/); assert.match(zip.readAsText('ppt/slides/slide1.xml'),/Bullet/);
  assert.match(zip.readAsText('ppt/slides/slide2.xml'),/Second/); assert.match(zip.readAsText('ppt/notesSlides/notesSlide1.xml'),/Say hello/);
});
test('single HTML inlines CSS, CSS images, JS and images; refuses traversal and symlinks', async t => {
  const dir = await fixture(t); const outside = await fixture(t);
  await fs.writeFile(path.join(outside,'secret'),'SECRET'); await fs.symlink(path.join(outside,'secret'),path.join(dir,'escape.png'));
  await fs.writeFile(path.join(dir,'index.html'),'<link rel="stylesheet" href="style.css"><script src="app.js"></script><img src="pixel.png"><img src="escape.png"><img src="../secret"><img src="https://example.com/a.png">');
  await fs.writeFile(path.join(dir,'style.css'),'body{background:url(pixel.png)}'); await fs.writeFile(path.join(dir,'app.js'),'console.log("</script>")'); await fs.writeFile(path.join(dir,'pixel.png'),Buffer.from([137,80,78,71]));
  const result = await buildSingleFileHtml(dir,'index.html'); assert.match(result.html,/<style>/); assert.match(result.html,/<script/); assert.match(result.html,/data:image\/png;base64,iVBORw==/); assert.match(result.html,/<\\\/script>/); assert.ok(!result.html.includes('SECRET')); assert.equal(result.bytes,Buffer.byteLength(result.html)); assert.equal(result.inlinedCount,4);
  await assert.rejects(buildSingleFileHtml(dir,'../secret')); await assert.rejects(buildSingleFileHtml(dir,'escape.png')); await assert.rejects(buildSingleFileHtml(dir,'index.html',{maxInlineBytes:1}),/size limit/);
});
test('kit CSS resolves assets inside kit root', async t => {
  const dir = await fixture(t), kit = await fixture(t);
  await fs.writeFile(path.join(dir,'index.html'),'<link href="/__feynest/kit/v1/tokens.css" rel="stylesheet">'); await fs.writeFile(path.join(kit,'tokens.css'),'body{background:url(pixel.png)}'); await fs.writeFile(path.join(kit,'pixel.png'),'png');
  assert.match((await buildSingleFileHtml(dir,'index.html',{kitDir:kit})).html,/data:image\/png;base64/);
});
test('board prototype contains isolated pages, shared tokens and clickable flow controls', async t => {
  const dir = await fixture(t); await fs.writeFile(path.join(dir,'tokens.css'),':root{--radius:4px}'); await fs.writeFile(path.join(dir,'one.html'),'<html><head></head><body>Art One</body></html>'); await fs.writeFile(path.join(dir,'two.html'),'<h1>Art Two</h1>');
  const {html,bytes} = await buildBoardPrototypeHtml(dir,board); for (const s of ['First','Second','Art One','Art Two','Continue','data-go="1"','--radius','allow-scripts','break-after:page']) assert.ok(html.includes(s),s); assert.equal(bytes,Buffer.byteLength(html));
});
test('Vega SVG renders offline and rejects URL resources', async () => {
  const svg = await buildVegaSvg(JSON.stringify({mark:'bar',data:{values:[{x:'A',y:2}]},encoding:{x:{field:'x',type:'nominal'},y:{field:'y',type:'quantitative'}}})); assert.match(svg,/<svg/); assert.match(svg,/<path/);
  await assert.rejects(buildVegaSvg(JSON.stringify({mark:'point',data:{url:'file:///etc/passwd'}})),/External Vega/);
});
test('ZIP omits history, bundle includes it; symlinks never included', async t => {
  const dir = await fixture(t); await fs.mkdir(path.join(dir,'.versions')); await fs.writeFile(path.join(dir,'artifact.json'),'{}'); await fs.writeFile(path.join(dir,'index.html'),'Hello'); await fs.writeFile(path.join(dir,'.versions','v1.json'),'{}'); await fs.symlink(path.join(dir,'index.html'),path.join(dir,'link.html'));
  const plain = new AdmZip(await buildZipArchive(dir)).getEntries().map(e=>e.entryName); assert.deepEqual(plain,['artifact.json','index.html']);
  const bundle = new AdmZip(await buildZipArchive(dir,{includeVersions:true})).getEntries().map(e=>e.entryName); assert.ok(bundle.includes('.versions/v1.json')); assert.ok(bundle.includes('artifact.json')); assert.ok(!bundle.includes('link.html'));
});
