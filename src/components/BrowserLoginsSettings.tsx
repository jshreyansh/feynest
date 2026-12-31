import { useCallback, useEffect, useMemo, useState } from "react";
import { Fingerprint, KeyRound, MessageCircleQuestion, ShieldCheck, X } from "lucide-react";
import type {
  BrowserLoginSummary,
  ChromeImportableLoginPreview,
  LoginAskPolicy,
} from "../../shared/browser-logins";
import type { ImportableBrowserProfile } from "../../shared/browser-profile-import";
import { useIdentityStore } from "../stores/identityStore";
import { useCanvasRegistryStore } from "../stores/canvasRegistryStore";
import { useT } from "../i18n/useT";
import { Blank, Block, Item, List, MarkTile, Note, OptionCards, RowMenu } from "./settings/settingsKit";
import { Button, Checkbox, Dropdown, Field, IconButton, SearchInput, StatusChip, TextInput } from "./ui/parts";
import { ConfirmDialog } from "./ui/ConfirmDialog";

interface EditDraft {
  id?: string;
  site: string;
  username: string;
  password: string;
  label: string;
  askPolicy: LoginAskPolicy;
  workdeskIds: string[];
}

const EMPTY_DRAFT: EditDraft = {
  site: "",
  username: "",
  password: "",
  label: "",
  askPolicy: "ask",
  workdeskIds: [],
};

/**
 * Saved Logins management inside Settings -> Browser (Step 1).
 *
 * Keeps passwords encrypted in main (macOS Keychain via safeStorage):
 * - Lists only site, username, label, and approval policy.
 * - Copying a password requires Touch ID (or OS confirmation if Touch ID is absent).
 * - Chrome password import is strictly opt-in and per-site: preview reads only
 *   sites/usernames, and only checked rows are decrypted and saved.
 */
export function BrowserLoginsSettings() {
  const w = useT().cx.logins;
  const identitiesMap = useIdentityStore((s) => s.identities);
  const activeIdentityId = useIdentityStore((s) => s.activeIdentityId);
  const canvases = useCanvasRegistryStore((s) => s.canvases);

  const identities = useMemo(() => Object.values(identitiesMap), [identitiesMap]);
  const [selectedIdentityId, setSelectedIdentityId] = useState<string>(activeIdentityId || identities[0]?.id || "default");
  const [status, setStatus] = useState<{ available: boolean; touchIdAvailable: boolean }>({ available: true, touchIdAvailable: false });
  const [logins, setLogins] = useState<BrowserLoginSummary[]>([]);
  const [neverSave, setNeverSave] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Add / edit form state
  const [editing, setEditing] = useState<EditDraft | null>(null);
  const [saving, setSaving] = useState(false);

  // Delete confirmation
  const [deleteTarget, setDeleteTarget] = useState<BrowserLoginSummary | null>(null);

  // Copy password feedback
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Opt-in Chrome import state
  const [chromeOpen, setChromeOpen] = useState(false);
  const [chromeProfiles, setChromeProfiles] = useState<ImportableBrowserProfile[]>([]);
  const [chromeProfileId, setChromeProfileId] = useState<string>("");
  const [chromePreviews, setChromePreviews] = useState<ChromeImportableLoginPreview[]>([]);
  const [chromeQuery, setChromeQuery] = useState("");
  const [chromeSelected, setChromeSelected] = useState<Set<string>>(new Set());
  const [chromeLoading, setChromeLoading] = useState(false);
  const [chromeImporting, setChromeImporting] = useState(false);

  useEffect(() => {
    if (!identitiesMap[selectedIdentityId] && identities[0]) {
      setSelectedIdentityId(identities[0].id);
    }
  }, [identities, identitiesMap, selectedIdentityId]);

  const reload = useCallback(async (identityId: string) => {
    const api = window.feynest?.browserLogins;
    if (!api) return;
    setBusy(true);
    setError(null);
    try {
      const [st, items, never] = await Promise.all([
        api.status(),
        api.list({ identityId }),
        api.listNeverSave(identityId),
      ]);
      setStatus(st);
      setLogins(items);
      setNeverSave(never);
    } catch (e) {
      setError(e instanceof Error ? e.message : w.errors.load);
    } finally {
      setBusy(false);
    }
  }, [w]);

  useEffect(() => {
    void reload(selectedIdentityId);
  }, [reload, selectedIdentityId]);

  const filteredLogins = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return logins;
    return logins.filter(
      (l) =>
        l.site.toLowerCase().includes(q) ||
        l.username.toLowerCase().includes(q) ||
        (l.label ?? "").toLowerCase().includes(q),
    );
  }, [logins, query]);

  const filteredChrome = useMemo(() => {
    const q = chromeQuery.trim().toLowerCase();
    if (!q) return chromePreviews;
    return chromePreviews.filter(
      (p) => p.site.toLowerCase().includes(q) || p.username.toLowerCase().includes(q),
    );
  }, [chromePreviews, chromeQuery]);

  const handleSave = async () => {
    if (!editing || !window.feynest?.browserLogins) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      await window.feynest.browserLogins.save({
        ...(editing.id ? { id: editing.id } : {}),
        identityId: selectedIdentityId,
        site: editing.site,
        username: editing.username,
        ...(editing.password ? { password: editing.password } : {}),
        ...(editing.label.trim() ? { label: editing.label.trim() } : {}),
        ...(editing.workdeskIds.length > 0 ? { workdeskIds: editing.workdeskIds } : {}),
        askPolicy: editing.askPolicy,
      });
      setEditing(null);
      setNotice(w.saved);
      await reload(selectedIdentityId);
    } catch (e) {
      setError(e instanceof Error ? e.message : w.errors.save);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget || !window.feynest?.browserLogins) return;
    setError(null);
    try {
      await window.feynest.browserLogins.delete(deleteTarget.id);
      setDeleteTarget(null);
      await reload(selectedIdentityId);
    } catch (e) {
      setError(e instanceof Error ? e.message : w.errors.remove);
    }
  };

  const handleCopyPassword = async (login: BrowserLoginSummary) => {
    if (!window.feynest?.browserLogins) return;
    setError(null);
    try {
      const res = await window.feynest.browserLogins.copyPassword(login.id);
      if (res.copied) {
        setCopiedId(login.id);
        setNotice(w.copiedNotice(res.clearAfterSec));
        setTimeout(() => setCopiedId((prev) => (prev === login.id ? null : prev)), 2500);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : w.errors.copy);
    }
  };

  const openChromeImport = async () => {
    setChromeOpen(true);
    setChromeLoading(true);
    setError(null);
    setNotice(null);
    setChromePreviews([]);
    setChromeSelected(new Set());
    try {
      const list = (await window.feynest?.browserIdentity?.listImportProfiles()) ?? [];
      setChromeProfiles(list);
      const firstId = list[0]?.profileId ?? "";
      setChromeProfileId(firstId);
      if (firstId && window.feynest?.browserLogins) {
        const preview = await window.feynest.browserLogins.previewChrome(firstId);
        setChromePreviews(preview);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : w.errors.scan);
    } finally {
      setChromeLoading(false);
    }
  };

  const loadChromeProfilePreview = async (profileId: string) => {
    setChromeProfileId(profileId);
    setChromeLoading(true);
    setError(null);
    setChromeSelected(new Set());
    try {
      const preview = (await window.feynest?.browserLogins?.previewChrome(profileId)) ?? [];
      setChromePreviews(preview);
    } catch (e) {
      setChromePreviews([]);
      setError(e instanceof Error ? e.message : w.errors.preview);
    } finally {
      setChromeLoading(false);
    }
  };

  const handleChromeImport = async () => {
    if (!window.feynest?.browserLogins || !chromeProfileId || chromeSelected.size === 0) return;
    setChromeImporting(true);
    setError(null);
    try {
      const res = await window.feynest.browserLogins.importChrome({
        chromeProfileId,
        targetIdentityId: selectedIdentityId,
        selectedKeys: [...chromeSelected],
      });
      setChromeOpen(false);
      setChromeSelected(new Set());
      const parts = [w.imported(res.imported)];
      if (res.unsupported > 0) parts.push(w.unsupported(res.unsupported));
      if (res.failed > 0) parts.push(w.failed(res.failed));
      setNotice(w.join(parts));
      await reload(selectedIdentityId);
    } catch (e) {
      setError(e instanceof Error ? e.message : w.errors.import);
    } finally {
      setChromeImporting(false);
    }
  };

  const toggleWorkdesk = (canvasId: string) => {
    setEditing((prev) => {
      if (!prev) return prev;
      const exists = prev.workdeskIds.includes(canvasId);
      return {
        ...prev,
        workdeskIds: exists
          ? prev.workdeskIds.filter((id) => id !== canvasId)
          : [...prev.workdeskIds, canvasId],
      };
    });
  };

  const openAdd = () => {
    setChromeOpen(false);
    setEditing({ ...EMPTY_DRAFT });
    setError(null);
  };
  const openEdit = (login: BrowserLoginSummary) => {
    setChromeOpen(false);
    setEditing({
      id: login.id,
      site: login.site,
      username: login.username,
      password: "",
      label: login.label ?? "",
      askPolicy: login.askPolicy,
      workdeskIds: login.workdeskIds ?? [],
    });
    setError(null);
  };
  const patch = (next: Partial<EditDraft>) => setEditing((prev) => (prev ? { ...prev, ...next } : prev));
  const empty = logins.length === 0;
  const actions = (
    <>
      <Button size="sm" tone={empty ? "quiet" : "neutral"} onClick={() => void openChromeImport()} disabled={!status.available}>{w.import}</Button>
      <Button size="sm" onClick={openAdd} disabled={!status.available}>{w.add}</Button>
    </>
  );
  const showBlank = !busy && empty && !editing && !chromeOpen;

  return (
    <Block title={w.title} count={logins.length} hint={w.hint} action={!showBlank && actions}>
      {!status.available && <Note tone="err">{w.noStorage}</Note>}
      {error && <Note tone="err" role="alert">{error}</Note>}
      {notice && <Note tone="ok" icon={ShieldCheck} role="status">{notice}</Note>}

      {(identities.length > 1 || !empty) && (
        <div className="flex items-center gap-2">
          <Dropdown
            size="md"
            width={200}
            label={w.profile}
            value={selectedIdentityId}
            options={identities.map((id) => ({ value: id.id, label: id.name }))}
            onChange={(val) => {
              setSelectedIdentityId(val);
              setEditing(null);
            }}
          />
          <div className="min-w-0 flex-1">
            <SearchInput value={query} onChange={setQuery} placeholder={w.search} aria-label={w.search} />
          </div>
        </div>
      )}

      {editing && (
        <div className="st-list st-formcard">
          <div className="st-form">
            <span className="st-card-title">{editing.id ? w.editTitle : w.newTitle}</span>
            <div className="grid grid-cols-2 gap-3">
              <Field label={w.site} htmlFor="login-site" hint={w.siteHint}>
                <TextInput id="login-site" value={editing.site} onChange={(e) => patch({ site: e.target.value })} placeholder="vercel.com" autoComplete="off" />
              </Field>
              <Field label={w.label} htmlFor="login-label">
                <TextInput id="login-label" value={editing.label} onChange={(e) => patch({ label: e.target.value })} placeholder={w.labelPlaceholder} autoComplete="off" />
              </Field>
              <Field label={w.username} htmlFor="login-username">
                <TextInput id="login-username" value={editing.username} onChange={(e) => patch({ username: e.target.value })} placeholder="you@company.com" autoComplete="off" />
              </Field>
              <Field label={editing.id ? w.newPassword : w.password} htmlFor="login-password">
                <TextInput
                  id="login-password"
                  type="password"
                  value={editing.password}
                  onChange={(e) => patch({ password: e.target.value })}
                  placeholder={editing.id ? w.keepPassword : ""}
                  autoComplete="new-password"
                />
              </Field>
            </div>
            <Field label={w.policy}>
              <OptionCards<LoginAskPolicy>
                columns={2}
                label={w.policy}
                value={editing.askPolicy}
                onChange={(askPolicy) => patch({ askPolicy })}
                options={[
                  { value: "ask", label: w.ask, hint: w.askHint, tile: <MarkTile name=""><MessageCircleQuestion size={15} strokeWidth={1.75} /></MarkTile> },
                  { value: "always_touch_id", label: w.touchId, hint: w.touchIdHint, tile: <MarkTile name=""><Fingerprint size={15} strokeWidth={1.75} /></MarkTile> },
                ]}
              />
            </Field>
            {canvases.length > 1 && (
              <Field label={w.workdesks} hint={w.workdesksHint}>
                <div className="flex flex-wrap gap-x-4 gap-y-2 py-1">
                  {canvases.map((c) => (
                    <Checkbox key={c.id} checked={editing.workdeskIds.includes(c.id)} onChange={() => toggleWorkdesk(c.id)} label={c.name} />
                  ))}
                </div>
              </Field>
            )}
          </div>
          <div className="st-form-foot">
            <Button size="sm" tone="quiet" onClick={() => setEditing(null)} disabled={saving}>{w.cancel}</Button>
            <Button
              size="sm"
              tone="primary"
              busy={saving}
              disabled={saving || !editing.site.trim() || !editing.username.trim() || (!editing.id && !editing.password)}
              onClick={() => void handleSave()}
            >
              {w.save}
            </Button>
          </div>
        </div>
      )}

      {chromeOpen && (
        <div className="st-list st-formcard">
          <div className="st-form">
            <div className="flex flex-col gap-0.5">
              <span className="st-card-title">{w.chromeTitle}</span>
              <p className="tc-meta">{w.chromeHint}</p>
            </div>
            {chromeProfiles.length > 0 && (
              <div className="flex items-center gap-2">
                <Dropdown
                  size="md"
                  width={220}
                  label={w.chromeProfile}
                  value={chromeProfileId}
                  options={chromeProfiles.map((p) => ({ value: p.profileId, label: p.name, detail: p.accountHint || undefined }))}
                  onChange={(v) => void loadChromeProfilePreview(v)}
                />
                <div className="min-w-0 flex-1">
                  <SearchInput value={chromeQuery} onChange={setChromeQuery} placeholder={w.chromeSearch} aria-label={w.chromeSearch} />
                </div>
              </div>
            )}
            {chromeLoading ? (
              <p role="status" className="tc-meta py-6 text-center">{w.scanning}</p>
            ) : filteredChrome.length === 0 ? (
              <p className="tc-meta py-6 text-center">{w.chromeNone}</p>
            ) : (
              <div className="st-picklist">
                {filteredChrome.map((item) => (
                  <Checkbox
                    key={item.key}
                    checked={chromeSelected.has(item.key)}
                    onChange={(next) => {
                      setChromeSelected((prev) => {
                        const copy = new Set(prev);
                        if (next) copy.add(item.key);
                        else copy.delete(item.key);
                        return copy;
                      });
                    }}
                    label={
                      <span className="flex min-w-0 items-baseline gap-2">
                        <span className="shrink-0 text-[var(--text-primary)]">{item.site}</span>
                        <span className="tc-meta truncate">{item.username}</span>
                      </span>
                    }
                  />
                ))}
              </div>
            )}
          </div>
          <div className="st-form-foot">
            <span className="tc-meta mr-auto tabular-nums">{w.selected(chromeSelected.size)}</span>
            {chromeSelected.size > 0 && <Button size="sm" tone="quiet" onClick={() => setChromeSelected(new Set())}>{w.clear}</Button>}
            <Button size="sm" tone="quiet" onClick={() => setChromeOpen(false)}>{w.cancel}</Button>
            <Button size="sm" tone="primary" busy={chromeImporting} disabled={chromeImporting || chromeSelected.size === 0} onClick={() => void handleChromeImport()}>
              {w.importSelected(chromeSelected.size)}
            </Button>
          </div>
        </div>
      )}

      {busy && empty ? (
        <p role="status" className="tc-meta py-6 text-center">{w.loading}</p>
      ) : showBlank ? (
        <Blank icon={KeyRound} title={w.none} action={actions}>{w.noneHint}</Blank>
      ) : !empty && filteredLogins.length === 0 ? (
        <Blank icon={KeyRound} title={w.noMatch}>{w.noMatchHint}</Blank>
      ) : !empty && (
        <List>
          {filteredLogins.map((login) => (
            <Item
              key={login.id}
              tile={<MarkTile name={login.site.replace(/^www\./, "")} />}
              title={login.site}
              chips={
                <>
                  {login.label && <span className="tc-meta truncate">{login.label}</span>}
                  {login.effectivePolicy === "always_touch_id" && <StatusChip>{login.moneySite ? w.bank : w.touchIdChip}</StatusChip>}
                </>
              }
              meta={[login.username, login.workdeskIds?.length ? w.inWorkdesks(login.workdeskIds.length) : null, login.source === "chrome_import" ? w.fromChrome : null].filter(Boolean).join(" · ")}
              actions={
                <>
                  <Button
                    size="sm"
                    tone="quiet"
                    leading={status.touchIdAvailable ? <Fingerprint size={13} strokeWidth={1.75} /> : undefined}
                    title={status.touchIdAvailable ? w.copyTouchId : undefined}
                    aria-label={copiedId === login.id ? undefined : w.copyNamed(login.site)}
                    onClick={() => void handleCopyPassword(login)}
                  >
                    {copiedId === login.id ? w.copied : w.copy}
                  </Button>
                  <Button size="sm" tone="quiet" onClick={() => openEdit(login)}>{w.edit}</Button>
                  <RowMenu label={w.more(login.site)} items={[{ label: w.remove, danger: true, onSelect: () => setDeleteTarget(login) }]} />
                </>
              }
            />
          ))}
        </List>
      )}

      {neverSave.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 px-1 pt-1">
          <span className="tc-meta mr-1">{w.never}</span>
          {neverSave.map((site) => (
            <span key={site} className="st-token">
              {site}
              <IconButton
                label={w.neverRemove(site)}
                onClick={async () => {
                  await window.feynest?.browserLogins?.removeNeverSave(selectedIdentityId, site);
                  await reload(selectedIdentityId);
                }}
              >
                <X size={12} strokeWidth={1.75} />
              </IconButton>
            </span>
          ))}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={w.removeTitle}
        body={deleteTarget ? w.removeBody(deleteTarget.site, deleteTarget.username) : ""}
        confirmLabel={w.remove}
        confirmTone="danger"
        focusCancel
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void handleDelete()}
      />
    </Block>
  );
}
