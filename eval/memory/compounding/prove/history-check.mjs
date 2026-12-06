// T-63/T-66: drive only the isolated panel fixture started by panel.mjs.
// node eval/memory/compounding/prove/history-check.mjs <panel-run> [inspect|flows]
//
// T-66 model: the left list holds places only (You, the workdesk, folders →
// worktrees); every place has Notes | History tabs. After every step this
// asserts the page header ("place · view"), the selected tab, the highlighted
// row and the number of History cards, against counts worked out here from
// window.feynest.history, not from the panel's own code.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
const [run,mode='inspect']=process.argv.slice(2);
if(!run || !fs.existsSync(path.join(run,'seeded'))) throw Error('An isolated seeded panel run is required');
const ports=JSON.parse(fs.readFileSync(path.join(run,'ports.json'),'utf8'));
const {workdesk}=JSON.parse(fs.readFileSync(path.join(run,'seeded'),'utf8'));
const browser=await chromium.connectOverCDP(`http://127.0.0.1:${ports.cdpPort}`,{timeout:15000});
const page=browser.contexts()[0].pages().find(p=>p.url().includes(`:${ports.vitePort}`));
assert.ok(page,'Isolated app page not found');page.setDefaultTimeout(12000);
const out=path.join(run,'history');fs.mkdirSync(out,{recursive:true});
const errors=[];page.on('pageerror',e=>errors.push(e.message));
page.on('console',m=>{if(m.type()==='error'&&!/Failed to load resource|favicon|frame-ancestors/.test(m.text()))errors.push(`console: ${m.text().slice(0,1500)} @ ${JSON.stringify(m.args().length)}`);});
const passed=[];const steps=[];
const real=p=>{try{return fs.realpathSync(p).replace(/\/+$/,'');}catch{return (p??'').replace(/\/+$/,'');}};
const shot=async name=>{await page.waitForTimeout(250);await page.screenshot({path:path.join(out,name)});};

/** What the page shows now. */
const state=()=>page.evaluate(()=>{
  const h2=document.querySelector('.mp-body .mp-content .mp-phead h2');
  const tab=document.querySelector('.mp-vtabs [role=tab][aria-selected=true]');
  const on=[...document.querySelectorAll('.mp-npick[aria-current=page]')];
  return {header:h2?.textContent?.replace(/\s+/g,' ').trim()??null,tab:tab?.getAttribute('data-tab')??null,row:on.map(b=>b.getAttribute('data-place')),cards:document.querySelectorAll('.mp-body .mh-row').length,stripes:0};
});
/** Waits until the page shows what is expected, then records the step. */
async function expectState(label,want){
  const t0=Date.now();let s;
  for(;;){
    s=await state();
    const ok=(want.header===undefined||s.header===want.header)&&(want.tab===undefined||s.tab===want.tab)&&(want.row===undefined||(s.row.length===1&&s.row[0]===want.row))&&(want.cards===undefined||s.cards===want.cards);
    if(ok)break;
    if(Date.now()-t0>10000)assert.fail(`${label}: wanted ${JSON.stringify(want)}, page shows ${JSON.stringify(s)}`);
    await page.waitForTimeout(150);
  }
  steps.push({step:label,...s});
}

try {
 await page.waitForFunction(()=>!!window.__tcApi?.getProjects&&window.__tcApi.getProjects().length>0,null,{timeout:60000});
 const skip=page.getByRole("button",{name:"Skip setup",exact:true});
 if(await skip.isVisible()) await skip.click();
 const pendingForget=page.locator("dialog.mh-forget[open]");
 if(await pendingForget.isVisible()) await pendingForget.getByRole("button",{name:"Cancel",exact:true}).click();
 const fixture=await page.evaluate(async workdesk=>{
   const projects=window.__tcApi.getProjects();
   const canvas=(window.__tcApi.getCanvases?.()??[]).find(c=>c.id===workdesk);
   return {active:window.__tcApi.getActiveCanvasId(),canvasName:canvas?.name??null,projects:projects.map(p=>({path:p.path,name:p.name,worktrees:p.worktrees.map(w=>({path:w.path,name:w.name,isPrimary:!!w.isPrimary,terminals:w.terminals.map(t=>t.id)}))}))};
 },workdesk);
 assert.equal(fixture.active,workdesk,'Must use only fixture workdesk');
 const project=fixture.projects[0];
 const wt=project.worktrees.find(w=>w.path.endsWith('export-fix'));
 assert.ok(wt,'The fixture has the export-fix worktree');
 const folderKey=`folder:${project.path}`,wtKey=`worktree:${wt.path}`;

 // A task in the worktree, made through the real task store, so the worktree has recorded work.
 {
   const already=(await page.evaluate(w=>window.feynest.history.list(w),workdesk)).items.some(i=>i.title.startsWith('Tidy the export dialog'));
   if(!already) await page.evaluate(async([w,folder])=>{const r=await window.feynest.tasks.create(w,{title:'Tidy the export dialog',body:'Synthetic fixture task for T-66, in the export-fix worktree.',kind:'build',priority:'none',folder,doneWhen:['Dialog matches the export path']});if(!r.ok)throw Error(JSON.stringify(r));},[workdesk,wt.path]);
 }

 // Independent counts: an item belongs where the record puts it, else where its first known terminal is.
 const termAt=new Map();
 for(const p of fixture.projects)for(const w of p.worktrees)for(const t of w.terminals)termAt.set(`terminal:${t}`,{folder:p.path,worktree:w.isPrimary||real(w.path)===real(p.path)?null:w.path});
 const counts=async()=>{
   const list=await page.evaluate(w=>window.feynest.history.list(w),workdesk);
   const you=await page.evaluate(()=>window.feynest.history.you());
   const at=i=>i.place??i.participants.map(p=>p.ref&&termAt.get(p.ref)).find(Boolean)??null;
   const inFolder=i=>{const a=at(i);return !!a&&(real(a.folder)===real(project.path)||(a.worktree&&real(a.worktree)===real(wt.path)));};
   const inTree=i=>{const a=at(i);return !!a?.worktree&&real(a.worktree)===real(wt.path);};
   return {all:list.items.length,folder:list.items.filter(inFolder).length,tree:list.items.filter(inTree).length,you:you.items.length,paused:list.paused,items:list.items,at};
 };
 let c=await counts();
 console.log(JSON.stringify({counts:{all:c.all,folder:c.folder,tree:c.tree,you:c.you},paused:c.paused}));

 await page.evaluate(async w=>{const t=await import('/src/actions/folderTools.ts');t.openFolderTool(t.workdeskMemoryTool(w));},workdesk);
 await page.locator('.mp-body').waitFor();
 const deskName=fixture.canvasName??await page.locator('.mp-npick[data-place=workdesk] .mp-nname small').innerText();
 await page.setViewportSize({width:1600,height:1000});
 const pick=key=>page.locator(`.mp-npick[data-place="${key}"]`).first().click();
 const tab=v=>page.locator(`.mp-vtabs [role=tab][data-tab=${v}]`).click();

 // The left list: places only, in order, no History row, no selects.
 const rows=await page.locator('.mp-nav .mp-npick').evaluateAll(els=>els.map(e=>e.getAttribute('data-place')));
 assert.deepEqual(rows,['you','workdesk',folderKey,wtKey],'Left list: You, Workdesk, the folder, its worktree');
 assert.equal(await page.locator('.mp-nav select, .mp-nav [data-place=history]').count(),0,'No dropdowns or History row in the left list');
 passed.push('left list holds places only');

 // a. Workdesk → History → folder → worktree → Workdesk → Notes (a panel left open by an earlier run keeps its tab, so start from Notes)
 await pick('workdesk');
 if((await state()).tab!=='notes') await tab('notes');
 await expectState('a1 workdesk notes',{header:`${deskName} · Notes`,tab:'notes',row:'workdesk',cards:0});
 await shot('01-workdesk-notes.png');
 await tab('history');
 await expectState('a2 workdesk history',{header:`${deskName} · History`,tab:'history',row:'workdesk',cards:c.all});
 assert.equal(await page.locator('.mh-record').count(),1,'The recording control lives in the workdesk History');
 await shot('02-workdesk-history.png');
 await pick(folderKey);
 await expectState('a3 folder history',{header:`${project.name} · History`,tab:'history',row:folderKey,cards:c.folder});
 assert.equal(await page.locator('.mh-record').count(),0,'No recording control outside the workdesk');
 await shot('03-folder-history.png');
 await pick(wtKey);
 await expectState('a4 worktree history',{header:`${wt.name||'export-fix'} · History`,tab:'history',row:wtKey,cards:c.tree});
 assert.ok(c.tree>0,'The worktree has recorded work to show');
 assert.equal(await page.locator('.mh-scope [data-go=folder-history]').count(),1,'Worktree History links to its folder History');
 await shot('04-worktree-history.png');
 await pick('workdesk');
 await expectState('a5 back to workdesk history',{header:`${deskName} · History`,tab:'history',row:'workdesk',cards:c.all});
 await tab('notes');
 await expectState('a6 workdesk notes',{header:`${deskName} · Notes`,tab:'notes',row:'workdesk',cards:0});
 passed.push('a: workdesk→history→folder→worktree→workdesk→notes');

 // b. The folder's worktree chips filter, then All.
 await pick(folderKey);await tab('history');
 await expectState('b1 folder history',{header:`${project.name} · History`,tab:'history',row:folderKey,cards:c.folder});
 const chip=page.locator('.mh-wtchips button[data-tree]').filter({hasText:wt.name||'export-fix'});
 const chipCount=Number((await chip.locator('span').last().innerText()).trim());
 assert.equal(chipCount,c.tree,'The worktree chip shows its count');
 await chip.click();
 await expectState('b2 worktree chip',{header:`${project.name} · History`,tab:'history',row:folderKey,cards:c.tree});
 assert.equal(await chip.getAttribute('aria-pressed'),'true');
 await shot('05-folder-chip.png');
 await page.locator('.mh-wtchips button[data-tree=""]').click();
 await expectState('b3 main checkout chip',{header:`${project.name} · History`,tab:'history',row:folderKey,cards:c.folder-c.tree});
 await page.locator('.mh-wtchips button[data-tree-all]').click();
 await expectState('b4 all chip',{header:`${project.name} · History`,tab:'history',row:folderKey,cards:c.folder});
 passed.push('b: folder worktree chip filter → All');

 // c. "See all in History" from a place's Notes.
 await pick(wtKey);await tab('notes');
 await expectState('c1 worktree notes',{header:`${wt.name||'export-fix'} · Notes`,tab:'notes',row:wtKey,cards:0});
 assert.ok(await page.locator('.mh-recent .mh-mini button').count()>=1,'Recent work here lists the latest work');
 assert.ok(await page.locator('.mh-recent .mh-mini button').count()<=3,'Recent work here shows at most three');
 await shot('06-worktree-notes.png');
 await page.locator('.mh-recent .mh-see-all').click();
 await expectState('c2 see all in history',{header:`${wt.name||'export-fix'} · History`,tab:'history',row:wtKey,cards:c.tree});
 passed.push('c: See all in History');

 // d. You → History (the tab stays History).
 await pick('you');
 await expectState('d1 you history',{header:'You · History',tab:'history',row:'you',cards:c.you});
 await shot('07-you-history.png');
 await tab('notes');
 await expectState('d2 you notes',{header:'You · Notes',tab:'notes',row:'you',cards:0});
 await tab('history');
 await expectState('d3 you history again',{header:'You · History',tab:'history',row:'you',cards:c.you});
 passed.push('d: You → History');

 // e. A card's place chip picks that place.
 await pick('workdesk');
 await expectState('e1 workdesk history',{header:`${deskName} · History`,tab:'history',row:'workdesk',cards:c.all});
 await page.locator('.mh-row').filter({hasText:'Tidy the export dialog'}).locator('[data-pick=worktree]').click();
 await expectState('e2 card worktree chip',{header:`${wt.name||'export-fix'} · History`,tab:'history',row:wtKey,cards:c.tree});
 await pick('workdesk');
 await expectState('e3 back to workdesk history',{header:`${deskName} · History`,tab:'history',row:'workdesk',cards:c.all});
 await page.locator('.mh-row').filter({hasText:'Draft the 1.5 changelog'}).locator('[data-pick=folder]').click();
 await expectState('e4 card folder chip',{header:`${project.name} · History`,tab:'history',row:folderKey,cards:c.folder});
 passed.push('e: card place chips → worktree, folder');

 // f. Search everywhere, narrow to one place with a chip, remove it.
 await pick('workdesk');
 const find=page.locator('.mp-find input');
 await find.fill('export');
 await page.locator('.mh-sgroup').first().waitFor();
 const everywhere=await page.locator('.mh-sgroup').evaluateAll(els=>els.map(e=>e.getAttribute('data-place')));
 assert.ok(everywhere.includes(folderKey),'Search everywhere finds the folder');
 assert.match(await page.locator('.mh-search .mp-crumb').innerText(),/everywhere/);
 steps.push({step:'f1 search everywhere',groups:everywhere,header:(await state()).header});
 await shot('08-search-everywhere.png');
 await page.locator(`.mh-sgroup [data-only="${wtKey}"]`).click();
 await page.locator(`.mp-qchip[data-place="${wtKey}"]`).waitFor();
 const narrowed=await page.locator('.mh-sgroup').evaluateAll(els=>els.map(e=>e.getAttribute('data-place')));
 assert.deepEqual(narrowed,[folderKey],'Only the worktree’s folder group is left');
 assert.equal(await page.locator('.mh-sgroup .mh-ssub').filter({hasText:'Whole folder'}).count(),0,'The whole-folder notes are out of a worktree-only search');
 assert.match(await page.locator('.mh-search .mp-crumb').innerText(),/only in/);
 steps.push({step:'f2 place chip',groups:narrowed});
 await shot('09-search-chip.png');
 await page.locator('.mp-qchip button').click();
 assert.equal(await page.locator('.mp-qchip').count(),0);
 assert.deepEqual(await page.locator('.mh-sgroup').evaluateAll(els=>els.map(e=>e.getAttribute('data-place'))),everywhere,'Removing the chip searches everywhere again');
 steps.push({step:'f3 chip removed',groups:everywhere});
 await page.locator(`.mh-sgroup [data-only="${folderKey}"]`).click();
 await find.fill('');await find.press('Backspace');
 assert.equal(await page.locator('.mp-qchip').count(),0,'Backspace in an empty field removes the chip');
 await expectState('f4 search closed',{header:`${deskName} · History`,tab:'history',row:'workdesk',cards:c.all});
 passed.push('f: search everywhere, place chip, remove chip');

 // No left-side colour stripes: no element draws a coloured left border that the other sides lack.
 const stripes=await page.evaluate(()=>[...document.querySelectorAll('.mp-body *')].filter(el=>{const s=getComputedStyle(el);const l=parseFloat(s.borderLeftWidth);return l>=2&&l>parseFloat(s.borderRightWidth)&&s.borderLeftStyle!=='none';}).map(el=>el.className).slice(0,5));
 assert.deepEqual(stripes,[],'No left-side stripes');
 passed.push('no left stripes');

 if(mode==='flows') {
   // The T-63 flows, in the workdesk's History.
   await page.getByRole('button',{name:'Pause',exact:true}).click();
   await page.getByText('Recording paused for this workdesk',{exact:true}).waitFor();
   assert.equal((await page.evaluate(w=>window.feynest.history.list(w),workdesk)).paused,true);
   await shot('10-paused.png');
   await page.getByRole('button',{name:'Resume',exact:true}).click();
   await page.getByText('Recording this workdesk',{exact:true}).waitFor();
   await page.getByRole('button',{name:'What is recorded?',exact:true}).click();
   await page.getByText('No screen recording.',{exact:false}).waitFor();
   passed.push('pause, resume, recording disclosure');
   const made=await page.evaluate(async w=>{const r=await window.feynest.tasks.create(w,{title:`Check History source links ${Date.now()}`,body:'Synthetic fixture task for T-63',kind:'build',priority:'none',folder:null,doneWhen:['Source timeline readable']});if(!r.ok)throw Error(JSON.stringify(r));const task=r.task??r.value;await window.feynest.tasks.say(w,task.id,'The timeline keeps the user’s actual words.');return task;},workdesk);
   const taskRow=page.locator('.mh-row').filter({hasText:made.title}).last();
   await taskRow.waitFor({timeout:20000});
   await expectState('g1 a new task shows live',{header:`${deskName} · History`,tab:'history',row:'workdesk',cards:c.all+1});
   await taskRow.locator('.mh-row-title').click();
   await page.locator('.mh-reader').getByText('The timeline keeps the user’s actual words.',{exact:false}).waitFor();
   assert.ok(await page.locator('.mh-reader .mh-people').count()+await page.locator('.mh-reader .mh-tiles').count()>=1,'The reader says who was involved');
   await shot('11-task-reader.png');
   await page.getByRole('button',{name:`Open T-${made.n}`,exact:true}).click();
   await page.locator('.mh-task-timeline').getByText('The timeline keeps the user’s actual words.',{exact:false}).waitFor();
   await shot('12-task-page.png');
   await page.getByRole('button',{name:'View source history',exact:true}).click();
   await page.locator('.mh-reader').getByRole('heading',{name:made.title,exact:true}).waitFor();
   await expectState('g2 source history opens the workdesk history',{header:`${deskName} · History`,tab:'history',row:'workdesk'});
   const cited=await page.locator('.mh-reader [data-ref^="task-message:"]').first().getAttribute('data-ref');
   assert.ok(cited,'Task message has an exact source reference');
   await page.evaluate(async([id,ref])=>{const {useMemoryFocus}=await import('/src/components/memory/memoryFocus.ts');useMemoryFocus.getState().showHistory(`task:${id}`,ref);},[made.id,cited]);
   await page.locator('.mh-reader [data-source="true"]').waitFor();
   assert.equal(await page.locator('.mh-reader [data-source="true"]').getAttribute('data-ref'),cited);
   await page.locator('.mh-reader .mh-raw summary').click();
   assert.ok(await page.locator('.mh-reader .mh-raw pre').isVisible());
   await page.locator('.mh-reader .mh-raw summary').click();
   passed.push('task live update, timeline words, task page, source link, exact source highlight, raw details');
   await page.getByRole('button',{name:'Forget session',exact:true}).click();
   await page.getByRole('dialog',{name:'Forget this recorded session?',exact:true}).waitFor();
   await page.getByRole('dialog',{name:'Forget this recorded session?',exact:true}).getByRole('button',{name:'Cancel',exact:true}).click();
   assert.ok((await page.evaluate(([w,id])=>window.feynest.history.detail(w,`task:${id}`),[workdesk,made.id])));
   await page.getByRole('button',{name:'Forget session',exact:true}).click();
   await page.getByRole('dialog',{name:'Forget this recorded session?',exact:true}).getByRole('button',{name:'Forget session',exact:true}).click();
   await page.getByRole('dialog',{name:'Forget this recorded session?',exact:true}).waitFor({state:'hidden'});
   assert.equal(await page.evaluate(([w,id])=>window.feynest.history.detail(w,`task:${id}`),[workdesk,made.id]),null);
   await expectState('g3 forgotten',{header:`${deskName} · History`,tab:'history',row:'workdesk',cards:c.all});
   passed.push('forget cancel and confirm');

   // Narrow: the reader covers the list; Escape closes it and returns focus to the card.
   await page.setViewportSize({width:1000,height:760});
   await page.locator('.mh-row .mh-row-title').first().click();
   await page.locator('.mh-reader[data-open]').waitFor();
   assert.equal(await page.locator('.mh-reader .mh-close').evaluate(el=>el===document.activeElement),true);
   await shot('13-narrow-reader.png');
   await page.keyboard.press('Escape');
   assert.equal(await page.locator('.mh-reader[data-open]').count(),0);
   assert.equal(await page.locator('.mh-row').first().evaluate(el=>el===document.activeElement),true);
   passed.push('narrow reader: focus, Escape, focus returns');

   // Small: the place list becomes a sheet under a bar naming the place.
   await page.setViewportSize({width:760,height:700});
   await shot('14-small.png');
   const bar=page.locator('.mp-navbar');
   if(await bar.isVisible()){
     await bar.click();
     await page.locator('.mp-nav[data-sheet]').waitFor();
     await shot('15-small-sheet.png');
     await pick(folderKey);
     await expectState('h1 small: pick from the sheet',{header:`${project.name} · History`,tab:'history',row:folderKey,cards:c.folder});
     assert.equal(await page.locator('.mp-nav[data-sheet]').count(),0,'Picking closes the sheet');
     await shot('16-small-folder.png');
     passed.push('small: places sheet');
   } else steps.push({step:'h small: the bar is hidden at this width'});

   // Wide, light and dark.
   await page.setViewportSize({width:1600,height:1000});
   await pick('workdesk');
   const oldTheme=await page.evaluate(()=>document.documentElement.getAttribute('data-theme'));
   await page.evaluate(()=>document.documentElement.setAttribute('data-theme','dark'));
   await shot('17-dark-workdesk-history.png');
   await page.locator('.mh-row .mh-row-title').first().click();
   await page.locator('.mh-reader .mh-tiles').waitFor();
   await shot('18-dark-reader.png');
   await tab('notes');await pick(folderKey);
   await shot('19-dark-folder-notes.png');
   await page.evaluate(()=>document.documentElement.setAttribute('data-theme','light'));
   await shot('20-light-folder-notes.png');
   await tab('history');
   await shot('21-light-folder-history.png');
   await page.evaluate(theme=>theme===null?document.documentElement.removeAttribute('data-theme'):document.documentElement.setAttribute('data-theme',theme),oldTheme);
   passed.push('wide/narrow/small, dark/light screenshots');
 }
 assert.deepEqual(errors,[],'No renderer errors');
 console.log(JSON.stringify({passed,steps,errors},null,1));
 fs.writeFileSync(path.join(out,`result-${mode}.json`),JSON.stringify({passed,steps,errors,at:new Date().toISOString()},null,2));
} catch(e) {
 await page.screenshot({path:path.join(out,'failure.png')}).catch(()=>{});
 console.log(JSON.stringify({failedAfter:steps.slice(-3),errors}));
 throw e;
} finally { await browser.close(); }
