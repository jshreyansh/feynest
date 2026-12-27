/**
 * The account's IPC. Only the app's own window is answered, every argument is
 * checked here, and no token or address crosses: the window names what to
 * open, never where.
 */

import type { IpcMain, IpcMainInvokeEvent } from "electron";
import { PRO_PROVIDERS, type ProBillingPage, type ProError, type ProProvider, type ProResult } from "../../shared/pro-account";
import { ProClientError, toProError } from "./error";
import type { ProService } from "./service";

const isProvider = (v: unknown): v is ProProvider => PRO_PROVIDERS.includes(v as ProProvider);
const isPage = (v: unknown): v is ProBillingPage => v === "portal" || v === "update_card";
const isId = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_.:|-]{1,300}$/.test(v) && !/^\.+$/.test(v);
const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

export function registerProIpc(options: {
  ipcMain: Pick<IpcMain, "handle">;
  /** Null until the app is ready, or when it couldn't start. */
  service: () => ProService | null;
  isAppSender: (event: IpcMainInvokeEvent) => boolean;
}): void {
  const { ipcMain, service, isAppSender } = options;
  const handle = (channel: string, run: (pro: ProService, args: unknown[]) => unknown) => {
    ipcMain.handle(channel, async (event, ...args: unknown[]): Promise<ProResult<unknown>> => {
      if (!isAppSender(event)) throw new Error("Account actions require the app window");
      try {
        const pro = service();
        if (!pro) throw new ProClientError("not_configured", "The account isn't available in this copy of Feynest.");
        return { ok: true, value: await run(pro, args) };
      } catch (error) {
        const told: ProError = toProError(error);
        return { ok: false, error: told };
      }
    });
  };
  const need = <T>(value: unknown, is: (v: unknown) => v is T): T => {
    if (!is(value)) throw new ProClientError("invalid", "Invalid account request");
    return value;
  };

  handle("pro:get-state", (pro) => pro.state());
  handle("pro:refresh", (pro) => pro.refresh());
  handle("pro:sign-in", (pro, [provider]) => pro.signInWith(need(provider, isProvider)));
  handle("pro:reauth", (pro, [provider]) => pro.reauth(need(provider, isProvider)));
  handle("pro:link-identity", (pro, [provider]) => pro.link(need(provider, isProvider)));
  handle("pro:cancel-sign-in", (pro) => pro.cancelSignIn());
  handle("pro:unlink-identity", (pro, [provider, subjectRef]) => pro.unlink(need(provider, isProvider), need(subjectRef, isId)));
  handle("pro:sign-out", (pro) => pro.signOut());
  handle("pro:start-checkout", (pro) => pro.startCheckout());
  handle("pro:cancel-checkout", (pro) => pro.cancelCheckout());
  handle("pro:open-billing", (pro, [page]) => pro.openBilling(need(page, isPage)));
  handle("pro:open-app-store-subscriptions", (pro) => pro.openAppStoreSubscriptions());
  handle("pro:list-history", (pro, [cursor]) => pro.history(cursor === undefined ? undefined : need(cursor, isId)));
  handle("pro:open-receipt", (pro, [chargeId]) => pro.openReceipt(need(chargeId, isId)));
  handle("pro:approve-device", (pro, [deviceId]) => pro.approveDevice(need(deviceId, isId)));
  handle("pro:revoke-device", (pro, [deviceId]) => pro.revokeDevice(need(deviceId, isId)));
  handle("pro:preview-deletion", (pro) => pro.previewDeletion());
  handle("pro:delete-account", (pro, [losesOnlyInCloud]) => pro.deleteAccount(need(losesOnlyInCloud, isCount)));
  handle("pro:dismiss-deletion", (pro) => pro.dismissDeletion());
}
