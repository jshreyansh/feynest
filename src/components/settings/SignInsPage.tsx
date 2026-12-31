import { useState } from "react";
import type { AccountHarnessId, AccountStatus } from "../../../shared/accounts";
import { useT } from "../../i18n/useT";
import { useAccountsStore } from "../../stores/accountsStore";
import { usePreferencesStore } from "../../stores/preferencesStore";
import { agentIcon } from "../../toolbar/agentIcons";
import { AccountsSettings } from "../AccountsSettings";
import { Button, StatusChip } from "../ui/parts";
import { MarkTile, SettingsPageHeader } from "./settingsShared";

const PROVIDERS: ReadonlyArray<{ id: AccountHarnessId; name: string }> = [
  { id: "claude", name: "Claude" },
  { id: "codex", name: "Codex" },
  { id: "antigravity", name: "Antigravity" },
];

/** Each provider's mark, and whether its accounts are ready to work. The list below has the details. */
function ProviderStrip() {
  const t = useT();
  const accounts = useAccountsStore((s) => s.accounts);
  const loaded = useAccountsStore((s) => s.loaded);
  if (!loaded) return null;
  return (
    <div className="st-grid st-grid-3">
      {PROVIDERS.map(({ id, name }) => {
        const mine = accounts.filter((a) => a.harness === id);
        const has = (...states: AccountStatus[]) => mine.some((a) => states.includes(a.status));
        const [tone, words] =
          mine.length === 0 || mine.every((a) => a.status === "signed_out") ? (["neutral", t.sv.accountsNone] as const)
          : has("expired", "signed_out") ? (["warn", t.sv.accountsAction] as const)
          : has("rate_limited") ? (["err", t.sv.accountsLimited] as const)
          : has("near_limit") ? (["warn", t.sv.accountsNear] as const)
          : has("connected", "api_key_mode") ? (["ok", t.sv.accountsReady] as const)
          : (["neutral", t.sv.accountsUnchecked] as const);
        return (
          <div key={id} className="st-card">
            <div className="flex items-center gap-3 p-3.5">
              <MarkTile src={agentIcon(id)} name={name} large />
              <div className="flex min-w-0 flex-col items-start gap-1">
                <span className="flex items-baseline gap-1.5">
                  <span className="st-card-title">{name}</span>
                  {mine.length > 1 && <span className="tc-meta">{t.sv.accountsCount(mine.length)}</span>}
                </span>
                {tone === "neutral" ? <span className="tc-meta">{words}</span> : <StatusChip tone={tone}>{words}</StatusChip>}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function SignInsPage({ onClose }: { onClose: () => void }) {
  const t = useT();
  const apiKeyConfigured = usePreferencesStore((s) => s.apiKeyConfigured);
  const apiKeyMaskedHint = usePreferencesStore((s) => s.apiKeyMaskedHint);
  const clearAgentApiKey = usePreferencesStore((s) => s.clearAgentApiKey);
  const [deletingKey, setDeletingKey] = useState(false);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SettingsPageHeader title={t.settings_sign_ins} onClose={onClose} />
      <div className="flex flex-1 flex-col gap-5 overflow-y-auto px-6 py-5">
        <ProviderStrip />
        <div data-settings-section="sign-ins-accounts" className="st-embed [&>div]:!border-t-0 [&>div]:!pt-0">
          <AccountsSettings />
        </div>

        {/* Founder Decision 2: Never silently delete a saved legacy Agent API key.
            Show a quiet one-time notice ONLY when an older key is still configured. */}
        {apiKeyConfigured && (
          <div
            role="status"
            data-testid="legacy-api-key-notice"
            className="flex items-center justify-between gap-3 rounded-[var(--radius-card)] border border-[var(--divider)] bg-[var(--surface-inset)] px-4 py-2.5"
          >
            <span className="text-[length:var(--text-sm)] text-[var(--text-secondary)]">
              {t.settings_legacy_api_key_notice(apiKeyMaskedHint)}
            </span>
            <Button
              size="sm"
              tone="quiet"
              busy={deletingKey}
              className="!text-[var(--status-err-ink)] shrink-0"
              onClick={async () => {
                setDeletingKey(true);
                try {
                  await clearAgentApiKey();
                } finally {
                  setDeletingKey(false);
                }
              }}
            >
              {t.settings_legacy_api_key_delete}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
