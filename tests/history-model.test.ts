import assert from 'node:assert/strict';
import test from 'node:test';
import { historyDay, historyMatches } from '../src/components/memory/historyModel';
import type { HistoryItem } from '../shared/history';

const item: HistoryItem = {id:'task:build-memory',kind:'task',title:'Build the Memory panel',startedAt:'2026-12-03T12:00:00Z',endedAt:null,task:{id:'build-memory',n:62},agents:['Memory panel builder'],learning:{state:'unreviewed',waiting:0,saved:0},gaps:[],workdesk:'w1',place:null,status:'open',participants:[],steps:{recent:[],total:0},learnedScopes:[],corrections:0};
test('history searches task numbers and agents as well as titles, every word',()=>{
 assert.equal(historyMatches(item,'t-62 builder','all'),true);
 assert.equal(historyMatches(item,'t-62 unknown','all'),false);
 assert.equal(historyMatches(item,'  memory   panel  ','all'),true);
});
test('waiting and evidence filters require actual evidence, not an unreviewed or unknown state',()=>{
 assert.equal(historyMatches(item,'','waiting'),false);
 assert.equal(historyMatches({...item,learning:{state:'unknown',waiting:2,saved:0}},'','waiting'),true);
 assert.equal(historyMatches(item,'','gaps'),false);
 assert.equal(historyMatches({...item,gaps:['transcript unavailable']},'','gaps'),true);
});
test('calendar day grouping crosses month and year boundaries in local time',()=>{
 const now = new Date(2027,0,1,0,5);
 assert.equal(historyDay(new Date(2027,0,1,0,1).toISOString(),now),'today');
 assert.equal(historyDay(new Date(2026,11,31,23,59).toISOString(),now),'yesterday');
 assert.equal(historyDay('invalid',now),'');
});

// T-66: places, filters and the learning chip.
import { duration, inPlace, itemMatches, learnState, locate, passesFilter, placeKey, samePath, type FolderInfo } from '../src/components/memory/placesModel';
const folders: FolderInfo[] = [{path:'/w/app',resolved:'/real/app',name:'app',worktrees:[{path:'/w/app-wt/fix',resolved:'/real/app-wt/fix',name:'fix'}]}];
test('places: an item lands in its worktree, its folder, or nowhere; resolved paths count too',()=>{
 assert.equal(locate({place:{folder:'/real/app',worktree:'/real/app-wt/fix'}},folders)?.worktree?.name,'fix');
 assert.equal(locate({place:{folder:'/w/app/',worktree:null}},folders)?.worktree,null);
 assert.equal(locate({place:null},folders),null);
 assert.equal(locate({place:null},folders,{folder:'/w/app',worktree:null})?.folder.name,'app');
 const wt={place:{folder:'/w/app',worktree:'/w/app-wt/fix'}};
 assert.equal(inPlace(wt,{kind:'folder',folder:'/w/app'},folders),true);
 assert.equal(inPlace(wt,{kind:'worktree',folder:'/w/app',worktree:'/w/app-wt/fix'},folders),true);
 assert.equal(inPlace({place:{folder:'/w/app',worktree:null}},{kind:'worktree',folder:'/w/app',worktree:'/w/app-wt/fix'},folders),false);
 assert.equal(inPlace({place:null},{kind:'workdesk'},folders),true);
 assert.equal(inPlace({place:{folder:'/elsewhere',worktree:null}},{kind:'folder',folder:'/w/app'},folders),false);
 assert.equal(placeKey({kind:'worktree',folder:'/w/app',worktree:'/w/x'}),'worktree:/w/x');
 assert.equal(samePath(null,null),false);
});
test('places: filters and the learning chip only claim what is recorded',()=>{
 assert.equal(passesFilter({...item,status:'failed'},'failed'),true);
 assert.equal(passesFilter(item,'failed'),false);
 assert.equal(passesFilter({...item,learning:{state:'reviewed',waiting:1,saved:0}},'suggestions'),true);
 assert.equal(learnState(item),'unreviewed');
 assert.equal(learnState({...item,learning:{state:'unknown',waiting:0,saved:0}}),'unknown');
 assert.equal(learnState({...item,learning:{state:'reviewed',waiting:0,saved:2}}),'saved');
 assert.equal(learnState({...item,status:'live'}),'live');
 assert.equal(learnState({...item,gaps:['no transcript']}),'gap');
});
test('places: durations and step search',()=>{
 assert.equal(duration('2026-12-03T05:02:00Z','2026-12-03T05:26:00Z'),'24m');
 assert.equal(duration('2026-12-03T05:00:00Z','2026-12-03T06:12:00Z'),'1h 12m');
 assert.equal(duration('2026-12-03T05:00:00Z',null),'');
 const withStep={...item,steps:{recent:[{id:'s',at:'',kind:'command' as const,text:'pnpm typecheck',actor:null,actorKind:null,harness:null,nodes:[],intent:null}],total:1}};
 assert.equal(itemMatches(withStep,'typecheck'),true);
 assert.equal(itemMatches(withStep,'deploy'),false);
});
