import { useEffect, useRef, useState } from "react";
import { useT } from "../../i18n/useT";
import { AlwaysOnHostSettings } from "../AlwaysOnHostSettings";
import { PhoneSettings } from "../PhoneSettings";
import { Segmented } from "../ui/parts";
import { SettingsPageHeader } from "./settingsShared";

export function PhoneAlwaysOnPage({
  initialSection = "phone",
  onClose,
}: {
  initialSection?: "phone" | "host";
  onClose: () => void;
}) {
  const t = useT();
  const [section, setSection] = useState<"phone" | "host">(initialSection);
  const phoneRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setSection(initialSection);
    if (initialSection === "host") {
      requestAnimationFrame(() => {
        hostRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    }
  }, [initialSection]);

  const jumpTo = (next: "phone" | "host") => {
    setSection(next);
    const target = next === "host" ? hostRef.current : phoneRef.current;
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SettingsPageHeader
        title={t.settings_phone_always_on}
        onClose={onClose}
        actions={
          <Segmented
            as="tabs"
            label={t.settings_phone_always_on}
            value={section}
            options={[
              { value: "phone", label: t.settings_phone },
              { value: "host", label: t.settings_host },
            ]}
            onChange={jumpTo}
          />
        }
      />
      <div className="flex flex-1 flex-col gap-8 overflow-y-auto px-6 py-5">
        <div ref={phoneRef} className="flex flex-col gap-3">
          <div className="flex flex-col gap-0.5">
            <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">
              {t.ph.title}
            </h2>
            <p className="tc-meta">{t.ph.subtitle}</p>
          </div>
          <PhoneSettings hideHeader />
        </div>

        <div
          ref={hostRef}
          className="flex flex-col gap-3 border-t border-[var(--divider)] pt-6"
        >
          <div className="flex flex-col gap-0.5">
            <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">
              {t.host.title}
            </h2>
            <p className="tc-meta">{t.host.subtitle}</p>
          </div>
          <AlwaysOnHostSettings hideHeader />
        </div>
      </div>
    </div>
  );
}
