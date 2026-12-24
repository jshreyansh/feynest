import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  BrowserLoginSummary,
  ChromeImportableLoginPreview,
  LoginAskPolicy,
} from "../../shared/browser-logins";
import type { ImportableBrowserProfile } from "../../shared/browser-profile-import";
import { useIdentityStore } from "../stores/identityStore";
import { useCanvasRegistryStore } from "../stores/canvasRegistryStore";
import { Button, Checkbox, Dropdown, EmptyState, SearchInput, StatusChip, TextInput } from "./ui/parts";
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
      setError(e instanceof Error ? e.message : "Could not load saved logins.");
    } finally {
      setBusy(false);
    }
  }, []);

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
      setNotice("Login saved encrypted on this Mac.");
      await reload(selectedIdentityId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save login.");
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
      setError(e instanceof Error ? e.message : "Could not delete login.");
    }
  };

  const handleCopyPassword = async (login: BrowserLoginSummary) => {
    if (!window.feynest?.browserLogins) return;
    setError(null);
    try {
      const res = await window.feynest.browserLogins.copyPassword(login.id);
      if (res.copied) {
        setCopiedId(login.id);
        setNotice(`Password copied to concealed clipboard (clears in ${res.clearAfterSec}s).`);
        setTimeout(() => setCopiedId((prev) => (prev === login.id ? null : prev)), 2500);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not copy password.");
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
      setError(e instanceof Error ? e.message : "Could not scan Chrome profiles.");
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
      setError(e instanceof Error ? e.message : "Could not read saved sites from that Chrome profile.");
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
      const parts = [`Imported ${res.imported} ${res.imported === 1 ? "login" : "logins"}`];
      if (res.unsupported > 0) parts.push(`${res.unsupported} app-bound skipped`);
      if (res.failed > 0) parts.push(`${res.failed} failed`);
      setNotice(`${parts.join(", ")}.`);
      await reload(selectedIdentityId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Chrome password import failed.");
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

  return (
    <div className="flex flex-col gap-4 border-t border-[var(--divider)] pt-6">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="text-[13px] font-medium text-[var(--text-primary)]">Saved logins</div>
          <p className="mt-0.5 text-[12px] leading-relaxed text-[var(--text-metadata)]">
            Encrypted with your Mac Keychain and scoped to each browser profile. Agents can ask Feynest to sign in without ever seeing the password.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Button size="sm" tone="quiet" onClick={() => void openChromeImport()} disabled={!status.available}>
            Import from Chrome
          </Button>
          <Button
            size="sm"
            tone="primary"
            onClick={() => {
              setChromeOpen(false);
              setEditing({ ...EMPTY_DRAFT });
              setError(null);
            }}
            disabled={!status.available}
          >
            Add login
          </Button>
        </div>
      </div>

      {!status.available && (
        <div className="rounded-[var(--radius-sm)] border border-[var(--control-border)] bg-[var(--surface-inset)] px-3 py-2 text-[12px] text-[var(--status-err-ink)]">
          Secure storage is unavailable on this Mac. Feynest will not save passwords unencrypted.
        </div>
      )}

      {error && (
        <div className="rounded-[var(--radius-sm)] border border-[var(--control-border)] bg-[var(--surface-inset)] px-3 py-2 text-[12px] text-[var(--status-err-ink)]">
          {error}
        </div>
      )}

      {notice && (
        <div className="rounded-[var(--radius-sm)] border border-[var(--control-border)] bg-[var(--surface-inset)] px-3 py-2 text-[12px] text-[var(--status-ok-ink)]">
          {notice}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2.5">
        <div className="min-w-[160px]">
          <Dropdown
            label="Browser profile"
            value={selectedIdentityId}
            options={identities.map((id) => ({ value: id.id, label: id.name }))}
            onChange={(val) => {
              setSelectedIdentityId(val);
              setEditing(null);
            }}
          />
        </div>
        <div className="flex-1 min-w-[180px]">
          <SearchInput
            value={query}
            onChange={setQuery}
            placeholder="Filter by site or username"
          />
        </div>
      </div>

      {editing && (
        <div className="rounded-[var(--radius-md)] border border-[var(--control-border)] bg-[var(--surface-card)] p-4 flex flex-col gap-3">
          <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
            {editing.id ? "Edit saved login" : "Add saved login"}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="flex flex-col gap-1">
              <span className="text-[11.5px] text-[var(--text-metadata)]">Site (exact HTTPS host or localhost)</span>
              <TextInput
                size="sm"
                value={editing.site}
                onChange={(e) => setEditing({ ...editing, site: e.target.value })}
                placeholder="vercel.com"
                autoComplete="off"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11.5px] text-[var(--text-metadata)]">Username or email</span>
              <TextInput
                size="sm"
                value={editing.username}
                onChange={(e) => setEditing({ ...editing, username: e.target.value })}
                placeholder="you@company.com"
                autoComplete="off"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11.5px] text-[var(--text-metadata)]">
                {editing.id ? "New password (leave blank to keep current)" : "Password"}
              </span>
              <TextInput
                size="sm"
                type="password"
                value={editing.password}
                onChange={(e) => setEditing({ ...editing, password: e.target.value })}
                placeholder={editing.id ? "Unchanged" : "Enter password"}
                autoComplete="new-password"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11.5px] text-[var(--text-metadata)]">Label (optional)</span>
              <TextInput
                size="sm"
                value={editing.label}
                onChange={(e) => setEditing({ ...editing, label: e.target.value })}
                placeholder="Staging bot account"
                autoComplete="off"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="min-w-[220px]">
              <Dropdown
                label="When an agent asks to sign in"
                value={editing.askPolicy}
                options={[
                  { value: "ask", label: "Ask (can allow for task or site)" },
                  { value: "always_touch_id", label: "Ask every time with Touch ID" },
                ]}
                onChange={(v) => setEditing({ ...editing, askPolicy: v as LoginAskPolicy })}
              />
            </div>
            {canvases.length > 1 && (
              <div className="flex flex-col gap-1.5">
                <span className="text-[11px] text-[var(--text-metadata)]">
                  Limit to workdesks (leave all unchecked for any workdesk)
                </span>
                <div className="flex flex-wrap gap-3">
                  {canvases.map((c) => (
                    <Checkbox
                      key={c.id}
                      checked={editing.workdeskIds.includes(c.id)}
                      onChange={() => toggleWorkdesk(c.id)}
                      label={<span className="text-[12px]">{c.name}</span>}
                    />
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <Button size="sm" tone="quiet" onClick={() => setEditing(null)} disabled={saving}>
              Cancel
            </Button>
            <Button
              size="sm"
              tone="primary"
              disabled={saving || !editing.site.trim() || !editing.username.trim() || (!editing.id && !editing.password)}
              onClick={() => void handleSave()}
            >
              {saving ? "Saving..." : "Save login"}
            </Button>
          </div>
        </div>
      )}

      {chromeOpen && (
        <div className="rounded-[var(--radius-md)] border border-[var(--control-border)] bg-[var(--surface-card)] p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-[12.5px] font-medium text-[var(--text-primary)]">Import chosen logins from Chrome</div>
              <p className="text-[11.5px] text-[var(--text-metadata)]">
                Pick only the sites you want to copy into this profile. macOS will ask for Chrome Safe Storage only when you click Import.
              </p>
            </div>
            <Button size="sm" tone="quiet" onClick={() => setChromeOpen(false)}>
              Close
            </Button>
          </div>

          {chromeProfiles.length > 0 && (
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="min-w-[180px]">
                <Dropdown
                  label="Chrome profile"
                  value={chromeProfileId}
                  options={chromeProfiles.map((p) => ({
                    value: p.profileId,
                    label: p.accountHint ? `${p.name} (${p.accountHint})` : p.name,
                  }))}
                  onChange={(v) => void loadChromeProfilePreview(v)}
                />
              </div>
              <div className="flex-1 min-w-[180px]">
                <SearchInput
                  value={chromeQuery}
                  onChange={setChromeQuery}
                  placeholder="Search Chrome sites"
                />
              </div>
            </div>
          )}

          {chromeLoading ? (
            <p className="py-4 text-[12px] text-[var(--text-metadata)]">Scanning sites in Chrome profile...</p>
          ) : filteredChrome.length === 0 ? (
            <p className="py-3 text-[12px] text-[var(--text-metadata)]">No matching HTTPS logins found in this Chrome profile.</p>
          ) : (
            <div className="max-h-[220px] overflow-y-auto rounded-[var(--radius-sm)] border border-[var(--divider)] divide-y divide-[var(--divider)]">
              {filteredChrome.map((item) => {
                const checked = chromeSelected.has(item.key);
                return (
                  <div key={item.key} className="px-3 py-2 hover:bg-[var(--surface-inset)]">
                    <Checkbox
                      checked={checked}
                      onChange={(next) => {
                        setChromeSelected((prev) => {
                          const copy = new Set(prev);
                          if (next) copy.add(item.key);
                          else copy.delete(item.key);
                          return copy;
                        });
                      }}
                      label={
                        <span className="flex items-center gap-2 min-w-0">
                          <span className="tc-mono text-[12px] text-[var(--text-primary)]">{item.site}</span>
                          <span className="text-[12px] text-[var(--text-secondary)] truncate">{item.username}</span>
                        </span>
                      }
                    />
                  </div>
                );
              })}
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-1">
            <span className="text-[11.5px] text-[var(--text-metadata)] tabular-nums">
              {chromeSelected.size} selected
            </span>
            <div className="flex items-center gap-2">
              {chromeSelected.size > 0 && (
                <Button size="sm" tone="quiet" onClick={() => setChromeSelected(new Set())}>
                  Clear
                </Button>
              )}
              <Button
                size="sm"
                tone="primary"
                disabled={chromeImporting || chromeSelected.size === 0}
                onClick={() => void handleChromeImport()}
              >
                {chromeImporting ? "Importing..." : `Import selected (${chromeSelected.size})`}
              </Button>
            </div>
          </div>
        </div>
      )}

      {busy && logins.length === 0 ? (
        <p className="py-3 text-[12px] text-[var(--text-metadata)]">Loading saved logins...</p>
      ) : filteredLogins.length === 0 ? (
        <EmptyState
          title={logins.length === 0 ? "No saved logins in this profile" : "No logins match your filter"}
          description={
            logins.length === 0
              ? "Sign in on a site inside Feynest to save it, add one above, or import chosen sites from Chrome."
              : "Try a different site or username."
          }
        />
      ) : (
        <div className="rounded-[var(--radius-md)] border border-[var(--divider)] divide-y divide-[var(--divider)] bg-[var(--surface-card)]">
          {filteredLogins.map((login) => (
            <div key={login.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
              <div className="min-w-0 flex flex-col gap-0.5">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="tc-mono text-[12.5px] font-medium text-[var(--text-primary)] truncate">
                    {login.site}
                  </span>
                  {login.label && (
                    <span className="text-[11.5px] text-[var(--text-secondary)] truncate">
                      ({login.label})
                    </span>
                  )}
                  {login.effectivePolicy === "always_touch_id" && (
                    <StatusChip tone="warn">
                      {login.moneySite ? "Bank / Touch ID" : "Touch ID"}
                    </StatusChip>
                  )}
                  {login.source === "chrome_import" && (
                    <StatusChip tone="neutral">Chrome</StatusChip>
                  )}
                </div>
                <div className="text-[12px] text-[var(--text-metadata)] truncate">
                  {login.username}
                  {login.workdeskIds && login.workdeskIds.length > 0
                    ? ` · ${login.workdeskIds.length} ${login.workdeskIds.length === 1 ? "workdesk" : "workdesks"}`
                    : ""}
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <Button size="sm" tone="quiet" onClick={() => void handleCopyPassword(login)}>
                  {copiedId === login.id ? "Copied" : status.touchIdAvailable ? "Copy (Touch ID)" : "Copy password"}
                </Button>
                <Button
                  size="sm"
                  tone="quiet"
                  onClick={() => {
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
                  }}
                >
                  Edit
                </Button>
                <Button size="sm" tone="quiet" onClick={() => setDeleteTarget(login)}>
                  Delete
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      {neverSave.length > 0 && (
        <div className="flex flex-col gap-2 pt-1">
          <div className="text-[11.5px] font-medium text-[var(--text-metadata)]">
            Never offer to save on these sites
          </div>
          <div className="flex flex-wrap gap-1.5">
            {neverSave.map((site) => (
              <span
                key={site}
                className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--control-border)] bg-[var(--surface-inset)] px-2 py-1 text-[11.5px] text-[var(--text-secondary)]"
              >
                <span className="tc-mono">{site}</span>
                <button
                  type="button"
                  className="text-[var(--text-metadata)] hover:text-[var(--text-primary)]"
                  aria-label={`Remove ${site} from never-save list`}
                  onClick={async () => {
                    await window.feynest?.browserLogins?.removeNeverSave(selectedIdentityId, site);
                    await reload(selectedIdentityId);
                  }}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete saved login?"
        body={
          deleteTarget
            ? `Remove the saved login for ${deleteTarget.site} (${deleteTarget.username}) from this Mac?`
            : ""
        }
        confirmLabel="Delete"
        confirmTone="danger"
        focusCancel
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void handleDelete()}
      />
    </div>
  );
}
