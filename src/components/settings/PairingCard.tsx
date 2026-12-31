import { useEffect, useState, type ReactNode } from "react";
import QRCode from "qrcode";
import { useT } from "../../i18n/useT";

/** A phone pairs here: the code to scan beside the code to check. */
export function PairingCard({ link, code, note, footer }: { link: string; code: string; note?: ReactNode; footer: ReactNode }) {
  const words = useT().ph;
  const [qr, setQr] = useState<string | null>(null);
  useEffect(() => {
    setQr(null);
    let live = true;
    void QRCode.toDataURL(link, { errorCorrectionLevel: "M", margin: 1, width: 360 }).then((url) => live && setQr(url)).catch(() => {});
    return () => {
      live = false;
    };
  }, [link]);
  return (
    <>
      <div className="st-pair">
        {/* White in both themes: a camera needs the contrast. */}
        <span className="grid h-[180px] w-[180px] place-items-center overflow-hidden rounded-[12px] border border-[var(--divider)] bg-white p-2">
          {qr && <img src={qr} alt={words.qrAlt} width={164} height={164} />}
        </span>
        <div className="flex min-w-0 flex-col gap-3">
          <span className="tc-body-sm max-w-[44ch] text-pretty text-[var(--text-primary)]">{words.pairDesc}</span>
          <span className="tc-meta">{words.codeLabel}</span>
          <span className="st-pair-code" aria-live="polite">{code}</span>
          {note && <span className="tc-meta">{note}</span>}
        </div>
      </div>
      <div className="st-form-foot border-t border-[var(--divider)]">{footer}</div>
    </>
  );
}
