import { ChevronRight, Search } from "lucide-react";
import { useT } from "../../i18n/useT";
import { Button, EmptyState } from "../ui/parts";
import type { SettingsSearchItem } from "./settingsSearch";
import { SettingsGroup, SettingsPageHeader } from "./settingsShared";

export function SearchResultsView({
  query,
  results,
  onPick,
  onClear,
  onClose,
}: {
  query: string;
  results: readonly SettingsSearchItem[];
  onPick: (item: SettingsSearchItem) => void;
  onClear: () => void;
  onClose: () => void;
}) {
  const t = useT();
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SettingsPageHeader
        title={`Search · "${query.trim()}"`}
        subtitle={`${results.length} ${results.length === 1 ? "result" : "results"}`}
        onClose={onClose}
      />
      <div className="flex-1 overflow-y-auto px-6 py-5">
        {results.length === 0 ? (
          <EmptyState
            icon={<Search size={20} strokeWidth={1.75} />}
            title={t.settings_search_empty}
            action={
              <Button size="sm" tone="neutral" onClick={onClear}>
                {t.shortcuts_clear}
              </Button>
            }
          />
        ) : (
          <SettingsGroup>
            {results.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => onPick(item)}
                className="flex w-full items-center justify-between gap-4 px-4 py-3 text-left transition-colors duration-quick hover:bg-[var(--fill-hover)] focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)] focus-visible:-outline-offset-2"
              >
                <div className="flex min-w-0 flex-col gap-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="tc-body-sm font-medium text-[var(--text-primary)]">
                      {item.title}
                    </span>
                    <span className="rounded-full bg-[var(--surface-inset)] px-2 py-0.5 text-[10.5px] text-[var(--text-metadata)]">
                      {item.breadcrumb}
                    </span>
                  </div>
                  <span className="tc-meta">{item.description}</span>
                </div>
                <ChevronRight
                  size={15}
                  strokeWidth={1.75}
                  className="shrink-0 text-[var(--text-muted)]"
                  aria-hidden="true"
                />
              </button>
            ))}
          </SettingsGroup>
        )}
      </div>
    </div>
  );
}
