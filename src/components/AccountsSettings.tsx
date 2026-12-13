import { useEffect, useMemo, useState } from "react";
import {
  ACCOUNT_CRIT_THRESHOLD,
  ACCOUNT_WARN_THRESHOLD,
  isParallelAccountHarnessId,
  type AccountHarnessId,
  type AccountStatus,
  type AccountView,
} from "../../shared/accounts";
import { useAccountsStore } from "../stores/accountsStore";
import { useProjectStore } from "../stores/projectStore";
import { agentIcon } from "../toolbar/agentIcons";

const inputCls =
  "w-full rounded-md border border-[var(--border)] bg-[var(--surface)]/60 px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-faint)] outline-none transition-colors duration-quick hover:border-[var(--border-hover)] focus:border-[var(--accent)]";

const primaryBtnCls =
  "rounded-md bg-[var(--text-primary)] px-3 py-1.5 text-[12px] font-medium text-[var(--bg)] transition-opacity duration-quick hover:opacity-90 disabled:opacity-40";

const ghostBtnCls =
  "rounded-md border border-[var(--border)] px-2.5 py-1 text-[11.5px] text-[var(--text-secondary)] transition-colors duration-quick hover:border-[var(--border-hover)] hover:text-[var(--text-primary)] disabled:opacity-40";

function formatResetCountdown(iso: string | undefined): string {
  if (!iso) return "—";
  const ms = Date.parse(iso) - Date.now();
  if (!Number.isFinite(ms) || ms <= 0) return "reset";
  const mins = Math.round(ms / 60_000);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}

function utilizationBarColor(util: number): string {
  if (util >= ACCOUNT_CRIT_THRESHOLD) return "bg-red-400";
  if (util >= ACCOUNT_WARN_THRESHOLD) return "bg-amber-400";
  return "bg-emerald-400";
}

function StatusBadge({ status }: { status: AccountStatus }) {
  if (status === "connected") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10.5px] font-medium text-emerald-300">
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
        Connected
      </span>
    );
  }
  if (status === "near_limit") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10.5px] font-medium text-amber-300">
        <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
        Near limit
      </span>
    );
  }
  if (status === "rate_limited") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-red-500/30 bg-red-500/10 px-2 py-0.5 text-[10.5px] font-medium text-red-300">
        <span className="h-1.5 w-1.5 rounded-full bg-red-400" />
        Rate limited
      </span>
    );
  }
  if (status === "expired") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-red-500/30 bg-red-500/10 px-2 py-0.5 text-[10.5px] font-medium text-red-300">
        <span className="h-1.5 w-1.5 rounded-full bg-red-400" />
        Token expired
      </span>
    );
  }
  if (status === "signed_out") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-red-500/30 bg-red-500/10 px-2 py-0.5 text-[10.5px] font-medium text-red-300">
        <span className="h-1.5 w-1.5 rounded-full bg-red-400" />
        Signed out
      </span>
    );
  }
  if (status === "api_key_mode") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[10.5px] font-medium text-sky-300">
        <span className="h-1.5 w-1.5 rounded-full bg-sky-400" />
        API-key mode
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-[10.5px] text-[var(--text-metadata)]">
      Unchecked
    </span>
  );
}

function QuotaBar({ label, utilization, resetsAt }: { label: string; utilization: number; resetsAt: string }) {
  const pct = Math.max(0, Math.min(100, Math.round(utilization * 100)));
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span className="w-5 shrink-0 text-[10.5px] text-[var(--text-metadata)]">{label}</span>
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--border)]">
        <div
          className={`h-full rounded-full transition-all ${utilizationBarColor(utilization)}`}
          style={{ width: `${pct}%` }}
        />
      </div>
      <span className="shrink-0 font-mono text-[10.5px] text-[var(--text-secondary)]">
        {pct}% · {formatResetCountdown(resetsAt)}
      </span>
    </div>
  );
}

const HARNESS_GROUPS: ReadonlyArray<{ id: AccountHarnessId; name: string; modeHint?: string }> = [
  { id: "claude", name: "Claude Code" },
  { id: "codex", name: "OpenAI Codex" },
  { id: "antigravity", name: "Antigravity", modeHint: "Active slot · 1 active at a time" },
];

function harnessLabel(harness: AccountHarnessId): string {
  if (harness === "claude") return "Claude";
  if (harness === "antigravity") return "Antigravity";
  return "Codex";
}

export function AccountsSettings() {
  const accounts = useAccountsStore((s) => s.accounts);
  const folderDefaults = useAccountsStore((s) => s.folderDefaults);
  const readOnlySummaries = useAccountsStore((s) => s.readOnlySummaries);
  const migrationNotices = useAccountsStore((s) => s.migrationNotices);
  const refreshing = useAccountsStore((s) => s.refreshing);
  const loginInProgress = useAccountsStore((s) => s.loginInProgress);
  const refresh = useAccountsStore((s) => s.refresh);
  const startLogin = useAccountsStore((s) => s.startLogin);
  const cancelLogin = useAccountsStore((s) => s.cancelLogin);
  const reauth = useAccountsStore((s) => s.reauth);
  const setDefault = useAccountsStore((s) => s.setDefault);
  const setFolderDefault = useAccountsStore((s) => s.setFolderDefault);
  const rename = useAccountsStore((s) => s.rename);
  const remove = useAccountsStore((s) => s.remove);
  const projects = useProjectStore((s) => s.projects);

  const [menuOpenId, setMenuOpenId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  // Add Sign-in modal state
  const [addOpen, setAddOpen] = useState(false);
  const [addHarness, setAddHarness] = useState<AccountHarnessId>("claude");
  const [addLabel, setAddLabel] = useState("");
  const [addCopyFromDefault, setAddCopyFromDefault] = useState(true);
  const [addError, setAddError] = useState<string | null>(null);

  useEffect(() => {
    void refresh({ forceQuota: false });
  }, [refresh]);

  useEffect(() => {
    if (!menuOpenId) return;
    const close = () => setMenuOpenId(null);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [menuOpenId]);

  const grouped = useMemo(
    () =>
      HARNESS_GROUPS.map((g) => ({
        ...g,
        items: accounts.filter((a) => a.harness === g.id),
      })),
    [accounts],
  );

  const handleSetDefault = async (acct: AccountView) => {
    setFeedback(null);
    const res = await setDefault(acct.id, "Settings");
    if (res.ok) {
      setFeedback({
        kind: "ok",
        text:
          acct.harness === "antigravity"
            ? `Active Antigravity sign-in switched to "${acct.label}". New sessions will use this Google account.`
            : `Default for new ${harnessLabel(acct.harness)} launches set to "${acct.label}". Running chats stay bound to their original sign-in.`,
      });
    } else if (res.error) {
      setFeedback({ kind: "error", text: res.error });
    }
  };

  const handleReauth = async (acct: AccountView) => {
    setMenuOpenId(null);
    setFeedback(null);
    const res = await reauth(acct.id);
    if (res.ok) {
      setFeedback({ kind: "ok", text: `Re-authenticated "${acct.label}".` });
    } else {
      setFeedback({ kind: "error", text: res.error ?? "Re-authentication failed." });
    }
  };

  const handleRenameSubmit = async (acct: AccountView) => {
    const trimmed = renameDraft.trim();
    if (!trimmed) return;
    const res = await rename(acct.id, trimmed);
    setRenamingId(null);
    if (res.ok) {
      setFeedback({ kind: "ok", text: `Renamed display label to "${trimmed}" (folder path unchanged).` });
    } else if (res.error) {
      setFeedback({ kind: "error", text: res.error });
    }
  };

  const handleRemove = async (acct: AccountView) => {
    setMenuOpenId(null);
    setFeedback(null);
    const res = await remove(acct.id);
    if (res.ok) {
      setFeedback({ kind: "ok", text: `Logged out and removed "${acct.label}".` });
    } else if (res.error) {
      setFeedback({ kind: "error", text: res.error });
    }
  };

  const handleAddSubmit = async () => {
    setAddError(null);
    const label = addLabel.trim();
    if (!label) {
      setAddError("Enter a short display label (e.g. Personal, Work, Client A).");
      return;
    }
    const res = await startLogin({
      harness: addHarness,
      label,
      copyFromDefault: addCopyFromDefault,
    });
    if (res.ok) {
      setAddOpen(false);
      setAddLabel("");
      setFeedback({
        kind: "ok",
        text:
          addHarness === "antigravity"
            ? `Added Antigravity sign-in "${label}". Click "Set Default" anytime to switch your active agy account.`
            : `Added isolated ${harnessLabel(addHarness)} sign-in "${label}".`,
      });
    } else {
      setAddError(res.error ?? "Sign-in did not complete.");
    }
  };

  return (
    <div className="flex flex-col gap-4 border-t border-[var(--border)] pt-5" data-testid="accounts-settings">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-[200px] flex-1">
          <div className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--text-metadata)]">
            Sign-ins
          </div>
          <p className="mt-1 text-[12px] text-[var(--text-secondary)]">
            Subscription CLI accounts. Each added sign-in gets its own isolated folder — Feynest never writes or refreshes your CLI credentials.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            className={ghostBtnCls}
            disabled={refreshing}
            onClick={() => void refresh({ forceQuota: true })}
          >
            {refreshing ? "Refreshing…" : "Refresh status"}
          </button>
          <button
            type="button"
            className={primaryBtnCls}
            onClick={() => {
              setAddError(null);
              setAddOpen(true);
            }}
          >
            + Add Sign-in
          </button>
        </div>
      </div>

      {migrationNotices.length > 0 && (
        <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11.5px] text-amber-200">
          {migrationNotices.map((n, idx) => (
            <div key={idx}>{n}</div>
          ))}
        </div>
      )}

      {feedback && (
        <div
          className={`rounded-md border px-3 py-2 text-[11.5px] ${
            feedback.kind === "ok"
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-200"
              : "border-red-500/30 bg-red-500/10 text-red-200"
          }`}
        >
          {feedback.text}
        </div>
      )}

      <div className="flex flex-col gap-3.5">
        {grouped.map((group) => {
          const iconSrc = agentIcon(group.id);
          const activeCount = group.items.filter(
            (a) => a.status !== "signed_out" && a.status !== "expired",
          ).length;

          return (
            <div key={group.id} className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between px-0.5 text-[11.5px] font-medium text-[var(--text-primary)]">
                <span className="inline-flex items-center gap-1.5">
                  {iconSrc ? (
                    <img
                      src={iconSrc}
                      alt=""
                      width={15}
                      height={15}
                      className="h-3.5 w-3.5 shrink-0 object-contain"
                      draggable={false}
                    />
                  ) : null}
                  {group.name}
                  {group.modeHint && (
                    <span className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-[10px] font-normal text-[var(--text-metadata)]">
                      {group.modeHint}
                    </span>
                  )}
                </span>
                <span className="text-[11px] font-normal text-[var(--text-metadata)]">
                  {activeCount} of {group.items.length} active
                </span>
              </div>

              <div className="divide-y divide-[var(--border)] rounded-lg border border-[var(--border)] bg-[var(--surface)]/40">
                {group.items.map((acct) => {
                  const showOrg = Boolean(acct.orgName && acct.orgName !== acct.label);
                  const needsAuth = acct.status === "expired" || acct.status === "signed_out";
                  const isRenaming = renamingId === acct.id;

                  return (
                    <div
                      key={acct.id}
                      className={`grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-3.5 py-3 ${
                        acct.isDefault ? "bg-[var(--text-primary)]/[0.025]" : ""
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {isRenaming ? (
                            <form
                              className="flex items-center gap-1.5"
                              onSubmit={(e) => {
                                e.preventDefault();
                                void handleRenameSubmit(acct);
                              }}
                            >
                              <input
                                className={`${inputCls} !w-36 !py-0.5`}
                                value={renameDraft}
                                onChange={(e) => setRenameDraft(e.target.value)}
                                autoFocus
                              />
                              <button type="submit" className={ghostBtnCls}>
                                Save
                              </button>
                              <button
                                type="button"
                                className={ghostBtnCls}
                                onClick={() => setRenamingId(null)}
                              >
                                Cancel
                              </button>
                            </form>
                          ) : (
                            <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                              {acct.label}
                            </span>
                          )}
                          {showOrg && (
                            <span className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-[10.5px] text-[var(--text-secondary)]">
                              {acct.orgName}
                            </span>
                          )}
                          {acct.email && (
                            <span className="truncate text-[11.5px] text-[var(--text-secondary)]">
                              {acct.email}
                            </span>
                          )}
                          {acct.planTier && (
                            <span className="rounded-full border border-[var(--border)] px-2 py-0.5 text-[10.5px] text-[var(--text-secondary)]">
                              {acct.planTier}
                            </span>
                          )}
                          <StatusBadge status={acct.status} />
                        </div>

                        {acct.status === "api_key_mode" ? (
                          <div className="mt-1.5 text-[11px] text-sky-300">
                            Routed via API key — subscription quota bars do not apply.
                          </div>
                        ) : acct.status === "signed_out" ? (
                          <div className="mt-1.5 text-[11px] text-red-300/90">
                            Signed out
                            {acct.isSystemDefault
                              ? " — re-authenticating System default updates your system-wide CLI login."
                              : "."}
                          </div>
                        ) : acct.quota ? (
                          <div className="mt-2 grid max-w-[540px] grid-cols-1 gap-x-5 gap-y-1.5 sm:grid-cols-2">
                            <QuotaBar
                              label="5h"
                              utilization={acct.quota.fiveHour.utilization}
                              resetsAt={acct.quota.fiveHour.resetsAt}
                            />
                            <QuotaBar
                              label="7d"
                              utilization={acct.quota.sevenDay.utilization}
                              resetsAt={acct.quota.sevenDay.resetsAt}
                            />
                          </div>
                        ) : null}

                        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[10.5px] text-[var(--text-metadata)]">
                          <span className="font-mono">{acct.sourceLabel}</span>
                          {acct.quota?.source === "jsonl" && (
                            <span>· Quota as of last turn</span>
                          )}
                          {acct.quota?.stale && <span>· Quota stale (refreshes on next run)</span>}
                          {acct.activeSessions > 0 && (
                            <span className="text-[var(--text-secondary)]">
                              · {acct.activeSessions} running chat{acct.activeSessions === 1 ? "" : "s"} bound
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="relative flex items-center gap-1.5">
                        {needsAuth ? (
                          <button
                            type="button"
                            className="rounded-md border border-amber-500/35 bg-amber-500/15 px-2.5 py-1 text-[11.5px] font-medium text-amber-200 hover:bg-amber-500/25 disabled:opacity-40"
                            disabled={loginInProgress}
                            onClick={() => void handleReauth(acct)}
                          >
                            Re-auth
                          </button>
                        ) : acct.isDefault ? (
                          <span className="rounded-full border border-[var(--border-hover)] bg-[var(--text-primary)]/10 px-2.5 py-0.5 text-[11px] font-semibold text-[var(--text-primary)]">
                            ★ Default
                          </span>
                        ) : (
                          <button
                            type="button"
                            className={ghostBtnCls}
                            onClick={() => void handleSetDefault(acct)}
                          >
                            Set Default
                          </button>
                        )}

                        <button
                          type="button"
                          className="rounded-md px-1.5 py-1 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)]"
                          aria-label={`More actions for ${acct.label}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setMenuOpenId(menuOpenId === acct.id ? null : acct.id);
                          }}
                        >
                          ···
                        </button>

                        {menuOpenId === acct.id && (
                          <div
                            className="absolute right-0 top-full z-30 mt-1 w-52 rounded-lg border border-[var(--border-hover)] bg-[var(--surface)] p-1 shadow-xl"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              disabled={loginInProgress}
                              className="flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-[11.5px] text-[var(--text-primary)] hover:bg-[var(--text-primary)]/10 disabled:opacity-40"
                              onClick={() => void handleReauth(acct)}
                            >
                              <span>Re-authenticate</span>
                              {acct.isSystemDefault && (
                                <span className="text-[10px] text-[var(--text-metadata)]">system</span>
                              )}
                            </button>
                            <button
                              type="button"
                              className="flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-[11.5px] text-[var(--text-primary)] hover:bg-[var(--text-primary)]/10"
                              onClick={() => {
                                setMenuOpenId(null);
                                setRenameDraft(acct.label);
                                setRenamingId(acct.id);
                              }}
                            >
                              <span>Rename label</span>
                            </button>
                            {!acct.isSystemDefault && (
                              <>
                                <div className="my-1 h-px bg-[var(--border)]" />
                                <button
                                  type="button"
                                  className="flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-[11.5px] text-red-400 hover:bg-red-500/10"
                                  onClick={() => void handleRemove(acct)}
                                >
                                  <span>Remove sign-in</span>
                                  {acct.activeSessions > 0 && (
                                    <span className="text-[10px]">busy</span>
                                  )}
                                </button>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      {/* Per-folder default sign-in bindings (Phase 3 / Step B precedence #3; parallel env-dir harnesses only) */}
      {projects.length > 0 && grouped.some((g) => isParallelAccountHarnessId(g.id) && g.items.length > 1) && (
        <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)]/30 p-3.5">
          <div className="mb-2 flex items-center justify-between">
            <div>
              <h4 className="text-[12px] font-semibold text-[var(--text-primary)]">
                Folder defaults
              </h4>
              <p className="text-[11px] text-[var(--text-muted)]">
                Optional per-project sign-in override for new sessions (overrides global default).
              </p>
            </div>
          </div>
          <div className="divide-y divide-[var(--border)]">
            {projects.map((proj) => {
              const folderPath = proj.path;
              const current = folderDefaults[folderPath] ?? {};
              return (
                <div
                  key={proj.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2 text-[11.5px]"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-[var(--text-primary)]">
                      {proj.name}
                    </div>
                    <div className="truncate font-mono text-[10px] text-[var(--text-metadata)]">
                      {folderPath}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {grouped
                      .filter((g) => isParallelAccountHarnessId(g.id) && g.items.length > 1)
                      .map((g) => (
                        <label
                          key={g.id}
                          className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)]"
                        >
                          <span>{harnessLabel(g.id)}:</span>
                          <select
                            value={current[g.id] ?? ""}
                            onChange={(e) => {
                              const nextVal = e.target.value || null;
                              void setFolderDefault(folderPath, g.id, nextVal);
                            }}
                            className="rounded-md border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-[11px] text-[var(--text-primary)]"
                          >
                            <option value="">Global default</option>
                            {g.items.map((acct) => (
                              <option key={acct.id} value={acct.id}>
                                {acct.label}
                              </option>
                            ))}
                          </select>
                        </label>
                      ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {readOnlySummaries.length > 0 && (
        <div className="divide-y divide-[var(--border)] rounded-lg border border-[var(--border)] bg-[var(--surface)]/30">
          {readOnlySummaries.map((item) => {
            const iconSrc = agentIcon(item.harness);
            return (
              <div
                key={item.harness}
                className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-[11.5px]"
              >
                <div className="flex flex-wrap items-center gap-2">
                  {iconSrc ? (
                    <img
                      src={iconSrc}
                      alt=""
                      width={14}
                      height={14}
                      className="h-3.5 w-3.5 shrink-0 object-contain"
                      draggable={false}
                    />
                  ) : null}
                  <span className="font-medium text-[var(--text-primary)]">{item.title}</span>
                  <span className="rounded-full border border-[var(--border)] px-2 py-0.5 text-[10px] text-[var(--text-metadata)]">
                    {item.badge}
                  </span>
                  <span className="text-[var(--text-secondary)]">{item.detail}</span>
                </div>
                <span className="text-[11px] text-[var(--text-metadata)]">{item.note}</span>
              </div>
            );
          })}
        </div>
      )}

      {/* Guided Add Sign-in Modal */}
      {addOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
          onClick={() => {
            if (!loginInProgress) setAddOpen(false);
          }}
        >
          <div
            className="w-full max-w-[460px] rounded-xl border border-[var(--border-hover)] bg-[var(--bg)] p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
                Add Subscription Sign-in
              </h3>
              <button
                type="button"
                className="text-[12px] text-[var(--text-metadata)] hover:text-[var(--text-primary)]"
                onClick={() => {
                  if (loginInProgress) void cancelLogin();
                  setAddOpen(false);
                }}
              >
                ✕
              </button>
            </div>

            <div className="mt-4 flex flex-col gap-3.5">
              <div>
                <div className="mb-1.5 text-[11.5px] font-medium text-[var(--text-secondary)]">
                  1. Choose CLI harness
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {HARNESS_GROUPS.map((g) => (
                    <button
                      key={g.id}
                      type="button"
                      disabled={loginInProgress}
                      onClick={() => setAddHarness(g.id)}
                      className={`rounded-lg border px-2.5 py-2 text-left transition-colors ${
                        addHarness === g.id
                          ? "border-[var(--text-primary)] bg-[var(--text-primary)]/[0.06]"
                          : "border-[var(--border)] bg-[var(--surface)]/40 hover:border-[var(--border-hover)]"
                      }`}
                    >
                      <div className="text-[12px] font-semibold text-[var(--text-primary)]">
                        {g.name}
                      </div>
                      <div className="mt-0.5 font-mono text-[9.5px] text-[var(--text-metadata)] truncate">
                        {g.id === "claude"
                          ? "CLAUDE_CONFIG_DIR"
                          : g.id === "codex"
                            ? "CODEX_HOME"
                            : "Active slot"}
                      </div>
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]">
                  2. Display label
                </label>
                <input
                  className={inputCls}
                  placeholder="e.g. Personal, Work, Client A"
                  value={addLabel}
                  disabled={loginInProgress}
                  onChange={(e) => setAddLabel(e.target.value)}
                />
                <div className="mt-1 text-[10.5px] text-[var(--text-metadata)]">
                  {addHarness === "antigravity"
                    ? "Signed in via `agy login` in a private 0700 vault without disturbing your current session. Renaming never moves the slot."
                    : "Stored in an opaque isolated folder (mode 0700) with Feynest hooks auto-provisioned. Renaming never moves the folder."}
                </div>
              </div>

              {addHarness === "antigravity" ? (
                <div className="rounded-md border border-[var(--border)] bg-[var(--surface)]/40 px-2.5 py-2 text-[10.5px] leading-relaxed text-[var(--text-secondary)]">
                  <div className="font-medium text-[var(--text-primary)]">How Antigravity switching works</div>
                  <div className="mt-0.5">
                    Antigravity (<code className="font-mono">agy</code>) uses one active Google sign-in at a time. Feynest keeps each login saved in its own vault so you can track live quota for all accounts and 1-click swap atomically whenever you want. Your skills, MCP servers, and settings stay shared automatically.
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  <label className="flex cursor-pointer items-start gap-2 text-[11.5px] text-[var(--text-primary)]">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={addCopyFromDefault}
                      disabled={loginInProgress}
                      onChange={(e) => setAddCopyFromDefault(e.target.checked)}
                    />
                    <span>
                      Copy skills, commands &amp; preferences once from System default{" "}
                      <span className="text-[var(--text-metadata)]">(never symlinks)</span>
                    </span>
                  </label>
                  <div className="rounded-md border border-[var(--border)] bg-[var(--surface)]/40 px-2.5 py-2 text-[10.5px] leading-relaxed">
                    {addHarness === "claude" ? (
                      <>
                        <div className="text-emerald-300">
                          ✓ Copies: <code className="font-mono">skills/</code>, <code className="font-mono">commands/</code>,{" "}
                          <code className="font-mono">agents/</code>, <code className="font-mono">CLAUDE.md</code>, sanitized{" "}
                          <code className="font-mono">settings.json</code>
                        </div>
                        <div className="text-red-300/90">
                          ✕ Never copies: <code className="font-mono">.claude.json</code>, credentials,{" "}
                          <code className="font-mono">projects/</code>, <code className="font-mono">history</code>
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="text-amber-200">
                          ⚠ Copies <code className="font-mono">config.toml</code> only when no inline API secrets are detected
                        </div>
                        <div className="text-red-300/90">
                          ✕ Never copies: <code className="font-mono">auth.json</code>, <code className="font-mono">sessions/</code>,{" "}
                          <code className="font-mono">history.jsonl</code>, <code className="font-mono">*.sqlite</code>
                        </div>
                      </>
                    )}
                  </div>
                </div>
              )}

              {loginInProgress && (
                <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11.5px] text-amber-200">
                  Waiting for browser sign-in to finish (5-minute timeout)… Complete sign-in in your browser; Feynest will verify credentials landed in the isolated folder.
                </div>
              )}

              {addError && (
                <div className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-[11.5px] text-red-200">
                  {addError}
                </div>
              )}

              <div className="mt-1 flex items-center justify-end gap-2">
                <button
                  type="button"
                  className={ghostBtnCls}
                  onClick={() => {
                    if (loginInProgress) void cancelLogin();
                    setAddOpen(false);
                  }}
                >
                  {loginInProgress ? "Cancel sign-in" : "Cancel"}
                </button>
                <button
                  type="button"
                  className={primaryBtnCls}
                  disabled={loginInProgress}
                  onClick={() => void handleAddSubmit()}
                >
                  {loginInProgress ? "Waiting for browser…" : "Sign in with Browser →"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
