import { useEffect, useMemo, useState } from "react";
import { Check, Folder, RefreshCw, UserRoundPlus } from "lucide-react";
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
import type { connectionsWords } from "../i18n/connections.en";
import { useT } from "../i18n/useT";
import { Blank, Block, Gauge, Item, List, Note, RowMenu } from "./settings/settingsKit";
import { MarkTile, OptionCards } from "./settings/settingsShared";
import { Button, Checkbox, Dropdown, Field, Modal, StatusChip, TextInput, type ChipTone } from "./ui/parts";

type Words = (typeof connectionsWords)["accounts"];

function untilReset(iso: string | undefined, w: Words): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso) - Date.now();
  if (!Number.isFinite(ms) || ms <= 0) return w.justReset;
  const mins = Math.round(ms / 60_000);
  const hours = Math.floor(mins / 60);
  const days = Math.floor(hours / 24);
  const pair = (big: string, small: number, unit: (n: number) => string) => (small > 0 ? `${big} ${unit(small)}` : big);
  return w.resetsIn(
    mins < 60 ? w.minutes(mins)
    : hours < 24 ? pair(w.hours(hours), mins % 60, w.minutes)
    : pair(w.days(days), hours % 24, w.hours),
  );
}

const STATUS_TONES: Partial<Record<AccountStatus, ChipTone>> = {
  connected: "ok",
  near_limit: "warn",
  rate_limited: "err",
  expired: "err",
  signed_out: "neutral",
  api_key_mode: "info",
};

/** How much of a limit is used, and when it comes back. */
function Quota({ label, name, utilization, resetsAt }: { label: string; name: string; utilization: number; resetsAt: string }) {
  const w = useT().cx.accounts;
  const pct = Math.max(0, Math.min(100, Math.round(utilization * 100)));
  const tone = utilization >= ACCOUNT_CRIT_THRESHOLD ? "err" : utilization >= ACCOUNT_WARN_THRESHOLD ? "warn" : "ok";
  const reset = untilReset(resetsAt, w);
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span className="flex items-baseline justify-between gap-2 text-[length:var(--text-xs)] tabular-nums text-[var(--text-metadata)]">
        <span className="truncate">
          <span className="text-[var(--text-secondary)]">{label}</span>
          {reset && ` · ${reset}`}
        </span>
        <span className="font-medium text-[var(--text-primary)]">{pct}%</span>
      </span>
      <Gauge value={pct} tone={tone} label={w.usedOf(name, label)} />
    </div>
  );
}

const HARNESS_GROUPS: ReadonlyArray<{ id: AccountHarnessId; name: string }> = [
  { id: "claude", name: "Claude Code" },
  { id: "codex", name: "OpenAI Codex" },
  { id: "antigravity", name: "Antigravity" },
];

function harnessLabel(harness: AccountHarnessId): string {
  if (harness === "claude") return "Claude";
  if (harness === "antigravity") return "Antigravity";
  return "Codex";
}

export function AccountsSettings() {
  const w = useT().cx.accounts;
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
            ? w.switchedAntigravity(acct.label)
            : w.switched(harnessLabel(acct.harness), acct.label),
      });
    } else if (res.error) {
      setFeedback({ kind: "error", text: res.error });
    }
  };

  const handleReauth = async (acct: AccountView) => {
    setFeedback(null);
    const res = await reauth(acct.id);
    if (res.ok) {
      setFeedback({ kind: "ok", text: w.reauthed(acct.label) });
    } else {
      setFeedback({ kind: "error", text: res.error ?? w.reauthFailed });
    }
  };

  const handleRenameSubmit = async (acct: AccountView) => {
    const trimmed = renameDraft.trim();
    if (!trimmed) return;
    const res = await rename(acct.id, trimmed);
    setRenamingId(null);
    if (res.ok) {
      setFeedback({ kind: "ok", text: w.renamed(trimmed) });
    } else if (res.error) {
      setFeedback({ kind: "error", text: res.error });
    }
  };

  const handleRemove = async (acct: AccountView) => {
    setFeedback(null);
    const res = await remove(acct.id);
    if (res.ok) {
      setFeedback({ kind: "ok", text: w.removed(acct.label) });
    } else if (res.error) {
      setFeedback({ kind: "error", text: res.error });
    }
  };

  const handleAddSubmit = async () => {
    setAddError(null);
    const label = addLabel.trim();
    if (!label) {
      setAddError(w.needName);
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
            ? w.addedAntigravity(label)
            : w.added(harnessLabel(addHarness), label),
      });
    } else {
      setAddError(res.error ?? w.notCompleted);
    }
  };

  const parallel = grouped.filter((g) => isParallelAccountHarnessId(g.id) && g.items.length > 1);

  return (
    <div className="flex flex-col gap-6" data-testid="accounts-settings">
      <div className="flex flex-col gap-2.5">
        <div className="flex items-end justify-between gap-4 px-1">
          <div className="min-w-0">
            <h2 className="text-[length:var(--text-md)] font-semibold text-[var(--text-primary)]">{w.title}</h2>
            <p className="tc-meta max-w-[56ch] text-pretty">{w.subtitle}</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button size="sm" busy={refreshing} leading={<RefreshCw size={12} strokeWidth={1.75} />} onClick={() => void refresh({ forceQuota: true })}>
              {w.refresh}
            </Button>
            <Button
              size="sm"
              tone="primary"
              onClick={() => {
                setAddError(null);
                setAddOpen(true);
              }}
            >
              {w.add}
            </Button>
          </div>
        </div>

        {migrationNotices.length > 0 && (
          <Note tone="warn">
            {migrationNotices.map((n, idx) => (
              <div key={idx}>{n}</div>
            ))}
          </Note>
        )}
        {feedback && (
          <Note tone={feedback.kind === "ok" ? "ok" : "err"} role={feedback.kind === "ok" ? "status" : "alert"}>{feedback.text}</Note>
        )}
      </div>

      {grouped.map((group) => {
        const ready = group.items.filter((a) => a.status !== "signed_out" && a.status !== "expired").length;
        const mark = agentIcon(group.id);
        return (
          <Block
            key={group.id}
            title={
              <span className="flex items-center gap-2">
                {mark && <img src={mark} alt="" width={16} height={16} className="h-4 w-4 object-contain" draggable={false} />}
                {group.name}
              </span>
            }
            action={
              group.items.length > 0 && (
                <span className="tc-meta tabular-nums">
                  {w.active(ready, group.items.length)}
                  {group.id === "antigravity" && ` · ${w.oneAtATime}`}
                </span>
              )
            }
          >
            {group.items.length === 0 ? (
              <Blank icon={UserRoundPlus} title={w.none} />
            ) : (
              <List label={group.name}>
                {group.items.map((acct) => {
                  const needsAuth = acct.status === "expired" || acct.status === "signed_out";
                  const facts = [
                    acct.email,
                    acct.orgName && acct.orgName !== acct.label ? acct.orgName : null,
                    acct.planTier,
                  ].filter(Boolean);
                  const more = [
                    acct.quota?.source === "jsonl" ? w.lastTurn : null,
                    acct.quota?.stale ? w.stale : null,
                    acct.activeSessions > 0 ? w.runningChats(acct.activeSessions) : null,
                  ].filter(Boolean);
                  return (
                    <Item
                      key={acct.id}
                      tile={<MarkTile name={acct.label} />}
                      muted={acct.status === "signed_out"}
                      title={
                        renamingId === acct.id ? (
                          <form
                            className="flex items-center gap-1.5 p-0.5"
                            onSubmit={(e) => {
                              e.preventDefault();
                              void handleRenameSubmit(acct);
                            }}
                          >
                            <TextInput
                              size="sm"
                              className="!w-44"
                              aria-label={w.renameLabel}
                              value={renameDraft}
                              onChange={(e) => setRenameDraft(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key !== "Escape") return;
                                e.stopPropagation();
                                e.nativeEvent.stopImmediatePropagation();
                                setRenamingId(null);
                              }}
                              autoFocus
                            />
                            <Button type="submit" size="sm" tone="primary">{w.save}</Button>
                            <Button size="sm" tone="quiet" onClick={() => setRenamingId(null)}>{w.cancel}</Button>
                          </form>
                        ) : (
                          acct.label
                        )
                      }
                      chips={<StatusChip tone={STATUS_TONES[acct.status] ?? "neutral"}>{(w.status as Record<string, string>)[acct.status] ?? w.status.unknown}</StatusChip>}
                      meta={facts.length > 0 ? facts.join(" · ") : undefined}
                      actions={
                        <>
                          {needsAuth ? (
                            <Button size="sm" disabled={loginInProgress} onClick={() => void handleReauth(acct)}>{w.signInAgain}</Button>
                          ) : acct.isDefault ? (
                            <span className="flex items-center gap-1 px-2 text-[length:var(--text-sm)] font-medium text-[var(--text-primary)]">
                              <Check size={13} strokeWidth={2} aria-hidden="true" />
                              {w.isDefault}
                            </span>
                          ) : (
                            <Button size="sm" tone="quiet" onClick={() => void handleSetDefault(acct)}>{w.makeDefault}</Button>
                          )}
                          <RowMenu
                            label={w.more(acct.label)}
                            items={[
                              { label: w.signInAgain, note: acct.isSystemDefault ? w.systemNote : undefined, disabled: loginInProgress, onSelect: () => void handleReauth(acct) },
                              {
                                label: w.rename,
                                onSelect: () => {
                                  setRenameDraft(acct.label);
                                  setRenamingId(acct.id);
                                },
                              },
                              ...(acct.isSystemDefault
                                ? []
                                : [{ label: w.remove, note: acct.activeSessions > 0 ? w.busy : undefined, danger: true, onSelect: () => void handleRemove(acct) }]),
                            ]}
                          />
                        </>
                      }
                    >
                      <div className="flex flex-col gap-2 pl-[42px]">
                        {acct.status === "api_key_mode" ? (
                          <span className="tc-meta">{w.apiKeyLine}</span>
                        ) : acct.status === "signed_out" ? (
                          acct.isSystemDefault && <span className="tc-meta">{w.signedOutSystem}</span>
                        ) : acct.quota ? (
                          <div className="grid max-w-[560px] grid-cols-2 gap-6">
                            <Quota label={w.fiveHours} name={acct.label} utilization={acct.quota.fiveHour.utilization} resetsAt={acct.quota.fiveHour.resetsAt} />
                            <Quota label={w.sevenDays} name={acct.label} utilization={acct.quota.sevenDay.utilization} resetsAt={acct.quota.sevenDay.resetsAt} />
                          </div>
                        ) : null}
                        <span className="st-item-meta">
                          <span className="st-code !text-[var(--text-metadata)]">{acct.sourceLabel}</span>
                          {more.length > 0 && ` · ${more.join(" · ")}`}
                        </span>
                      </div>
                    </Item>
                  );
                })}
              </List>
            )}
          </Block>
        );
      })}

      {/* Only agents that can run several sign-ins at once can differ by folder. */}
      {projects.length > 0 && parallel.length > 0 && (
        <Block title={w.foldersTitle} hint={w.foldersHint}>
          <List>
            {projects.map((proj) => {
              const current = folderDefaults[proj.path] ?? {};
              return (
                <Item
                  key={proj.id}
                  icon={Folder}
                  title={proj.name}
                  meta={<span className="st-code !text-[var(--text-metadata)]">{proj.path}</span>}
                  actions={parallel.map((g) => (
                    <span key={g.id} className="flex items-center gap-1.5" title={harnessLabel(g.id)}>
                      <img src={agentIcon(g.id)} alt="" width={14} height={14} className="h-3.5 w-3.5 object-contain" />
                      <Dropdown
                        size="sm"
                        width={132}
                        label={w.folderFor(harnessLabel(g.id), proj.name)}
                        value={current[g.id] ?? ""}
                        onChange={(next) => void setFolderDefault(proj.path, g.id, next || null)}
                        options={[{ value: "", label: w.globalDefault }, ...g.items.map((acct) => ({ value: acct.id, label: acct.label }))]}
                      />
                    </span>
                  ))}
                />
              );
            })}
          </List>
        </Block>
      )}

      {readOnlySummaries.length > 0 && (
        <Block title={w.otherTitle}>
          <List>
            {readOnlySummaries.map((item) => (
              <Item
                key={item.harness}
                tile={<MarkTile src={agentIcon(item.harness)} name={item.title} />}
                title={item.title}
                chips={<StatusChip>{item.badge}</StatusChip>}
                meta={[item.detail, item.note].filter(Boolean).join(" · ")}
              />
            ))}
          </List>
        </Block>
      )}

      <Modal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        title={w.dialogTitle}
        subtitle={w.dialogSubtitle}
        width="min(560px, 92vw)"
        busy={loginInProgress}
        footer={
          <>
            <Button
              onClick={() => {
                if (loginInProgress) void cancelLogin();
                setAddOpen(false);
              }}
            >
              {loginInProgress ? w.cancelSignIn : w.cancel}
            </Button>
            <Button tone="primary" busy={loginInProgress} disabled={loginInProgress} onClick={() => void handleAddSubmit()}>
              {loginInProgress ? w.waitingButton : w.signIn}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4 p-5">
          <Field label={w.whichAgent}>
            <fieldset disabled={loginInProgress} className="min-w-0 disabled:opacity-50">
              <OptionCards
                label={w.whichAgent}
                value={addHarness}
                onChange={setAddHarness}
                options={HARNESS_GROUPS.map((g) => ({
                  value: g.id,
                  label: harnessLabel(g.id),
                  hint: w.accountKind[g.id as keyof Words["accountKind"]],
                  tile: <MarkTile src={agentIcon(g.id)} name={g.name} />,
                }))}
              />
            </fieldset>
          </Field>

          <Field label={w.name} htmlFor="add-sign-in-name" error={addError} hint={addHarness === "antigravity" ? w.nameHintAntigravity : w.nameHint}>
            <TextInput
              id="add-sign-in-name"
              placeholder={w.namePlaceholder}
              value={addLabel}
              disabled={loginInProgress}
              onChange={(e) => setAddLabel(e.target.value)}
            />
          </Field>

          {addHarness === "antigravity" ? (
            <Note>
              <div className="font-medium text-[var(--text-primary)]">{w.switchingTitle}</div>
              {w.switchingBody}
            </Note>
          ) : (
            <div className="flex flex-col gap-2.5">
              <Checkbox checked={addCopyFromDefault} onChange={setAddCopyFromDefault} disabled={loginInProgress} label={w.copy} />
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 pl-6 text-[length:var(--text-xs)] text-[var(--text-metadata)]">
                <dt className="font-medium text-[var(--text-secondary)]">{w.copies}</dt>
                <dd>{addHarness === "claude" ? w.copyClaude : w.copyCodex}</dd>
                <dt className="font-medium text-[var(--text-secondary)]">{w.neverCopies}</dt>
                <dd>{addHarness === "claude" ? w.neverClaude : w.neverCodex}</dd>
              </dl>
            </div>
          )}

          {loginInProgress && <Note tone="warn" role="status">{w.waiting}</Note>}
        </div>
      </Modal>
    </div>
  );
}
