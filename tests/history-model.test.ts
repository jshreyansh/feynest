import assert from 'node:assert/strict';
import test from 'node:test';
import { historyDay, historyMatches } from '../src/components/memory/historyModel';
import type { HistoryItem } from '../shared/history';

const item: HistoryItem = {id:'task:build-memory',kind:'task',title:'Build the Memory panel',startedAt:'2026-12-03T12:00:00Z',endedAt:null,task:{id:'build-memory',n:62},agents:['Memory panel builder'],learning:{state:'unreviewed',waiting:0,saved:0},gaps:[]};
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
