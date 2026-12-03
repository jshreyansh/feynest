// The normal suite, one test file at a time, with a ten-minute outer bound.
// This keeps the 16 GB development Mac from starting hundreds of TS workers.
import fs from 'node:fs';
import { spawn } from 'node:child_process';
const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const command = pkg.scripts.test.split(' ');
if (command.shift() !== 'tsx' || command.shift() !== '--test') throw Error('Unexpected test command');
const child = spawn('pnpm', ['exec', 'tsx', '--test', '--test-concurrency=1', ...command], { stdio: 'inherit', detached: true });
const stop = signal => { try { process.kill(-child.pid, signal); } catch { /* exited */ } };
let expired = false, hardKill;
const timer = setTimeout(() => { expired = true; stop('SIGTERM'); hardKill = setTimeout(() => stop('SIGKILL'), 2000); }, 600_000);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop(signal));
child.on('error', e => { clearTimeout(timer); console.error(e); process.exitCode = 1; });
child.on('close', code => { clearTimeout(timer); clearTimeout(hardKill); if (expired) console.error('Bounded suite exceeded ten minutes'); process.exitCode = expired ? 124 : code ?? 1; });
