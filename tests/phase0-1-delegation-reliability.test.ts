import test from 'node:test';
import assert from 'node:assert/strict';
import { WireAsks, ASK_TIMEOUT_MS, type ReplyRead } from '../electron/wire-asks';
import { WakeOutbox } from '../electron/wake-outbox';

const ask = { id: 'ask', askerId: 'manager', askerTitle: 'Manager', targetId: 'worker', targetTitle: 'App updates', question: 'Update the app', cwd: '/tmp', at: 0 };

test('App updates incident: 71s addendum, 30m working check-in, real answer at 37m and backup remains eligible', async () => {
  let now = 0;
  let working = true;
  let reply: ReplyRead = { status: 'ready', text: 'previous answer' };
  const answers: string[] = [];
  const checkins: number[] = [];
  const outbox = new WakeOutbox({ now: () => now, coalesceMs: 0, recipient: async id => ({ id, name: id, running: true, inChat: true }), isBusy: () => false, hasDraft: () => false, deliver: async (_to, text) => { answers.push(text); return { status: 'delivered' }; } });
  const asks = new WireAsks({ now: () => now, wait: async () => {}, changed: () => {}, readReply: () => reply, isTargetWorking: () => working, onStillWorking: () => checkins.push(now), answer: async (_ask, text) => { answers.push(text); } });
  try {
    asks.register(ask); asks.started(ask.id);
    now = 71_000;
    // A follow-up while the worker is busy must not turn the existing reply into an answer.
    await asks.turnEnded('worker');
    assert.equal(answers.length, 0);
    now = ASK_TIMEOUT_MS; await asks.sweep();
    assert.deepEqual(checkins, [ASK_TIMEOUT_MS]);
    assert.ok(asks.activeFor('worker'));
    await asks.sweep(); assert.equal(checkins.length, 1);
    now = 37 * 60_000; working = false; reply = { status: 'ready', text: 'The real app update result' };
    await asks.turnEnded('worker');
    assert.match(answers[0], /The real app update result/);
    assert.equal(asks.activeFor('worker'), null);
    assert.equal(outbox.enqueue({ key: 'backup', subscriberId: 'manager', workdesk: 'desk', source: 'watch', episodeKey: 'worker:1', text: 'Backup completion' }), true);
    await outbox.flush(); assert.equal(answers.length, 2);
  } finally { outbox.stop(); }
});

test('stale transcript survives four retries and failed delivery preserves active ask', async () => {
  let reply: ReplyRead = { status: 'ready', text: 'old' };
  let reads = 0;
  let fail = true;
  const answers: string[] = [];
  const asks = new WireAsks({ now: () => 0, wait: async () => {}, changed: () => {}, readReply: () => { reads++; return reply; }, answer: async (_ask, text) => { if (fail) throw Error('offline'); answers.push(text); } });
  asks.register(ask); asks.started(ask.id); await asks.turnEnded('worker');
  assert.equal(reads, 5); assert.equal(answers.length, 0); assert.ok(asks.activeFor('worker'));
  reply = { status: 'ready', text: 'new' };
  await assert.rejects(asks.turnEnded('worker'), /offline/); assert.ok(asks.activeFor('worker'));
  fail = false; await asks.turnEnded('worker'); assert.equal(answers.length, 1);
});

test('wake visibility, explicit key delivery, failure, queued handoff, dismiss and latency stats', async () => {
  let now = 100;
  let draft = true;
  let status: 'delivered' | 'queued' | 'failed' = 'failed';
  let changes = 0;
  const outbox = new WakeOutbox({ now: () => now, coalesceMs: 0, recipient: async id => ({ id, name: id, running: true, inChat: true }), isBusy: () => false, hasDraft: () => draft, deliver: async () => ({ status }), onChange: () => { changes++; } });
  const enqueue = (key: string) => outbox.enqueue({ key, subscriberId: 'manager', workdesk: 'desk', source: 'watch', text: key });
  try {
    enqueue('one'); enqueue('two');
    assert.equal(outbox.snapshot().bySubscriber.manager.held[0].heldReason, 'draft');
    outbox.onSubscriberInterrupted('manager'); await outbox.flush();
    assert.equal(outbox.snapshot().bySubscriber.manager.held[0].heldReason, 'stopped');
    assert.equal((await outbox.deliverNow('manager', 'one')).delivered, 0);
    assert.equal(outbox.waiting().length, 2);
    status = 'queued'; now += 10;
    assert.equal((await outbox.deliverNow('manager', 'one')).delivered, 1);
    assert.equal(outbox.snapshot().bySubscriber.manager.recent.find(i => i.key === 'one')?.deliveryState, 'handed_over');
    assert.equal(outbox.stats().medianFinishToReceivedMs, null);
    assert.equal(outbox.isPausedAfterStop('manager'), true);
    assert.equal(draft, true);
    outbox.dismiss('manager', 'two'); assert.equal(outbox.waiting().length, 0);
    enqueue('three'); status = 'delivered'; now += 20;
    await outbox.deliverNow('manager', 'three');
    assert.equal(outbox.stats().medianFinishToReceivedMs, 20);
    outbox.markPromoted('manager', 'three', 'T-1');
    assert.equal(outbox.snapshot().bySubscriber.manager.recent[0].promotedTaskId, 'T-1');
    assert.ok(changes > 4); assert.equal(outbox.stats().holdsByReason.stopped, 2);
  } finally { outbox.stop(); }
});

// The focused entry point also runs the activity, link/artifact, and host Stop integration regressions.
import "./phase0-activity.test";
import "./phase0-links-artifacts.test";
import "./wake-outbox.test";
