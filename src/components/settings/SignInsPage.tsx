import { useState } from "react";
import { useT } from "../../i18n/useT";
import { usePreferencesStore } from "../../stores/preferencesStore";
import { AccountsSettings } from "../AccountsSettings";
import { Button } from "../ui/parts";
import { SettingsPageHeader } from "./settingsShared";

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
        <div className="[&>div]:!border-t-0 [&>div]:!pt-0">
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
