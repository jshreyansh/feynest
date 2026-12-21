import { useEffect, useState } from "react";
import QRCode from "qrcode";
import type { MobileStatus } from "../../shared/mobile-protocol";
import { useT } from "../i18n/useT";
import { Button, Field, StatusChip, Switch, TextInput } from "./ui/parts";
import { ConfirmDialog } from "./ui/ConfirmDialog";

const MONO_STYLE = { fontFamily: '"Geist Mono", monospace' } as const;

/** Feynest on the phone: turn it on, pair a phone by scanning a QR code, remove one. */
export function PhoneSettings({ hideHeader = false }: { hideHeader?: boolean } = {}) {
  const t = useT();
  const words = t.ph;
  const api = window.feynest?.mobile;
  const [status, setStatus] = useState<MobileStatus | null>(null);
  const [removing, setRemoving] = useState<{ deviceId: string; name: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [qr, setQr] = useState<string | null>(null);
  const [macNameDraft, setMacNameDraft] = useState("");
  const [macNameSaved, setMacNameSaved] = useState(false);

  useEffect(() => {
    if (!api) return;
    void api.status().then((s) => {
      setStatus(s);
      if (s) setMacNameDraft(s.macName);
    });
    return api.onChange((s) => {
      setStatus(s);
      setMacNameDraft((prev) => (prev ? prev : s.macName));
    });
  }, [api]);

  // The code's minutes left, and its end.
  useEffect(() => {
    if (!status?.pairing) return;
    const timer = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(timer);
  }, [status?.pairing]);

  // The pairing link as a QR code the iPhone camera opens.
  const link = status?.pairing?.link ?? null;
  useEffect(() => {
    setQr(null);
    if (!link) return;
    let live = true;
    void QRCode.toDataURL(link, { errorCorrectionLevel: "M", margin: 1, width: 360 }).then((url) => live && setQr(url)).catch(() => {});
    return () => {
      live = false;
    };
  }, [link]);

  if (!api || !status) return null;

  const minutesLeft = status.pairing ? Math.max(0, Math.ceil((Date.parse(status.pairing.expiresAt) - now) / 60_000)) : 0;
  const pairing = status.pairing && minutesLeft > 0 ? status.pairing : null;
  const tone = status.relay === "live" ? "live" : status.relay === "error" ? "error" : status.relay === "not_configured" ? "ask" : "neutral";
  const date = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const trimmedName = macNameDraft.trim();
  const macNameDirty = trimmedName !== status.macName;

  const commitMacName = () => {
    if (!api.setMacName || !macNameDirty) return;
    void api.setMacName(trimmedName).then((next) => {
      if (!next) return;
      setStatus(next);
      setMacNameDraft(next.macName);
      setMacNameSaved(true);
      setTimeout(() => setMacNameSaved(false), 1800);
    });
  };

  return (
    <div className="flex flex-col gap-5" data-settings-section="phone">
      {!hideHeader && (
        <div className="flex flex-col gap-1">
          <span className="tc-body-sm text-[var(--text-primary)]">{words.title}</span>
          <span className="tc-meta">{words.subtitle}</span>
        </div>
      )}

      <div className="flex items-center justify-between gap-6">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="tc-body-sm text-[var(--text-primary)]">{words.enable}</span>
          <span className="tc-meta">{words.enableDesc}</span>
        </div>
        <Switch checked={status.enabled} onChange={(on) => void api.setEnabled(on).then((s) => s && setStatus(s))} label={words.enable} />
      </div>

      {status.enabled && (
        <>
          <div>
            <StatusChip tone={tone}>{words.relay[status.relay]}</StatusChip>
          </div>

          <Field label={words.macName} hint={words.macNameDesc}>
            <div className="flex items-center gap-2">
              <TextInput
                value={macNameDraft}
                onChange={(e) => {
                  setMacNameDraft(e.target.value);
                  if (macNameSaved) setMacNameSaved(false);
                }}
                onBlur={commitMacName}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.currentTarget.blur();
                    commitMacName();
                  }
                }}
                placeholder={words.macNamePlaceholder}
                maxLength={64}
                className="flex-1"
              />
              {macNameDirty ? (
                <Button size="sm" tone="primary" onClick={commitMacName}>
                  {words.macNameSave}
                </Button>
              ) : macNameSaved ? (
                <span className="tc-meta shrink-0 text-[var(--status-live-ink)]">{words.macNameSaved}</span>
              ) : null}
            </div>
          </Field>

          {pairing ? (
            <div className="flex flex-col gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4">
              <span className="tc-meta">{words.pairDesc}</span>
              {qr && <img src={qr} alt={words.qrAlt} width={180} height={180} className="self-start rounded-md bg-white p-2" />}
              <span className="tc-meta">{words.codeLabel}</span>
              <span className="text-[20px] tracking-[0.18em] text-[var(--text-primary)]" style={MONO_STYLE} aria-live="polite">
                {pairing.code}
              </span>
              <div className="flex items-center justify-between gap-4">
                <span className="tc-meta">{words.pairExpires(minutesLeft)}</span>
                <button
                  type="button"
                  className="text-[11px] text-[var(--text-metadata)] transition-colors duration-quick hover:text-[var(--text-primary)]"
                  onClick={() => void api.cancelPairing().then((s) => s && setStatus(s))}
                >
                  {words.cancel}
                </button>
              </div>
            </div>
          ) : (
            <div>
              <button
                type="button"
                disabled={status.relay !== "live"}
                className="rounded-md bg-[var(--accent)] px-3 py-1.5 text-[12px] font-medium leading-none text-[var(--accent-foreground)] transition-all duration-quick hover:brightness-110 disabled:opacity-50"
                onClick={() => void api.startPairing().then((s) => s && setStatus(s))}
              >
                {words.pair}
              </button>
            </div>
          )}

          <div className="flex flex-col gap-2">
            <span className="tc-eyebrow" style={MONO_STYLE}>
              {words.devices}
            </span>
            {status.devices.length === 0 ? (
              <span className="tc-meta">{words.noDevices}</span>
            ) : (
              status.devices.map((d) => (
                <div key={d.deviceId} className="flex items-center justify-between gap-4">
                  <div className="flex min-w-0 flex-col">
                    <span className="tc-body-sm truncate text-[var(--text-primary)]">{d.name}</span>
                    <span className="tc-meta">
                      {words.pairedOn(date(d.pairedAt))}
                      {d.online ? `, ${words.onlineNow}` : d.lastSeenAt ? `, ${words.lastSeen(date(d.lastSeenAt))}` : ""}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="text-[11px] text-[var(--red)] transition-colors hover:text-[var(--text-primary)]"
                    onClick={() => setRemoving({ deviceId: d.deviceId, name: d.name })}
                  >
                    {words.remove}
                  </button>
                </div>
              ))
            )}
          </div>

          <span className="tc-meta">{words.rules}</span>
        </>
      )}

      {removing && (
        <ConfirmDialog
          open
          title={words.remove}
          body={words.removeConfirm(removing.name)}
          confirmLabel={words.remove}
          confirmTone="danger"
          onConfirm={() => {
            const id = removing.deviceId;
            setRemoving(null);
            void api.removeDevice(id).then((s) => s && setStatus(s));
          }}
          onCancel={() => setRemoving(null)}
        />
      )}
    </div>
  );
}
