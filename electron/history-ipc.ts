import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import type { HistoryService } from './history-service';
const workdeskId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(v);
const sourceId = (v: unknown): v is string => typeof v === 'string' && /^(task|run):[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/.test(v);
export function registerHistoryIpc(options: {
  ipcMain: Pick<IpcMain,'handle'>; service: HistoryService;
  isAppSender: (event: IpcMainInvokeEvent) => boolean; notifyChanged: () => void;
}) {
  const {ipcMain,service,isAppSender,notifyChanged} = options;
  ipcMain.handle('history:list',(event,w:unknown) => {
    if (!isAppSender(event) || !workdeskId(w)) throw new Error('Invalid History audience');
    return service.list(w);
  });
  ipcMain.handle('history:detail',(event,w:unknown,id:unknown) => {
    if (!isAppSender(event) || !workdeskId(w) || !sourceId(id)) return null;
    return service.detail(w,id);
  });
  ipcMain.handle('history:you',(event) => {
    if (!isAppSender(event)) throw new Error('Invalid History audience');
    return service.you();
  });
  ipcMain.handle('history:set-paused',(event,w:unknown,paused:unknown) => {
    if (!isAppSender(event) || !workdeskId(w) || typeof paused !== 'boolean') throw new Error('Invalid recording control');
    const result = service.setPaused(w,paused); notifyChanged(); return result;
  });
  ipcMain.handle('history:forget',async (event,w:unknown,id:unknown) => {
    if (!isAppSender(event) || !workdeskId(w) || !sourceId(id)) return {ok:false,reason:'Invalid History source'};
    const result = await service.forget(w,id); notifyChanged(); return result;
  });
}
