import { SearchService, type SearchRequest, type ServiceConfig } from './service.ts';
// Electron utility processes expose a parentPort, without importing Electron
// (which would load app/main modules into the worker).
const port = (process as unknown as { parentPort: { on(event: 'message', fn: (e: {data: unknown}) => void): void; postMessage(data: unknown): void } }).parentPort;
if (!port) throw new Error('memory engine requires an Electron utility process');
const config = JSON.parse(process.argv[2]) as ServiceConfig;
const service = SearchService.create(config);
let queue = Promise.resolve();
port.on('message', ({ data }) => {
  queue = queue.then(async () => {
    const msg = data as { id: number; request: SearchRequest };
    if (!Number.isSafeInteger(msg?.id)) return;
    try { port.postMessage({ id: msg.id, result: await (await service).search(msg.request) }); }
    catch (error) { port.postMessage({ id: msg.id, error: error instanceof Error ? error.message : String(error) }); }
  });
});
