import { Search } from "lucide-react";
import { useT } from "../../i18n/useT";
import type { SettingsPage } from "../../stores/settingsModalStore";
import { Button, EmptyState } from "../ui/parts";
import type { SettingsSearchItem } from "./settingsSearch";
import { PAGE_ICONS } from "./SettingsRail";
import { MarkTile, SettingsDrillInRow, SettingsGroup, SettingsPageHeader, SettingsSection } from "./settingsShared";

/** The part of a title that matched, picked out. */
function Marked({ text, query }: { text: string; query: string }) {
  const q = query.trim();
  const at = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1;
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark className="rounded-[3px] bg-[var(--fill-pressed)] text-inherit">{text.slice(at, at + q.length)}</mark>
      {text.slice(at + q.length)}
    </>
  );
}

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
  // Grouped by page, in the order the best match of each page came back.
  const groups: Array<{ page: SettingsPage; breadcrumb: string; items: SettingsSearchItem[] }> = [];
  for (const item of results) {
    const group = groups.find((g) => g.breadcrumb === item.breadcrumb);
    if (group) group.items.push(item);
    else groups.push({ page: item.page, breadcrumb: item.breadcrumb, items: [item] });
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SettingsPageHeader
        title={t.settings_search_title(query.trim())}
        subtitle={t.settings_search_count(results.length)}
        onClose={onClose}
      />
      <div className="flex-1 overflow-y-auto px-6 py-5">
        {results.length === 0 ? (
          <EmptyState
            icon={<Search size={20} strokeWidth={1.75} />}
            title={t.settings_search_empty}
            action={
              <Button size="sm" tone="neutral" onClick={onClear}>
                {t.settings_search_clear}
              </Button>
            }
          />
        ) : (
          <div className="flex flex-col gap-5">
            {groups.map(({ page, breadcrumb, items }) => {
              const Icon = PAGE_ICONS[page];
              return (
                <SettingsSection key={breadcrumb} title={breadcrumb}>
                  <SettingsGroup>
                    {items.map((item) => (
                      <SettingsDrillInRow
                        key={item.id}
                        leading={<MarkTile name={breadcrumb}><Icon size={15} strokeWidth={1.75} /></MarkTile>}
                        label={<Marked text={item.title} query={query} />}
                        description={item.description}
                        onClick={() => onPick(item)}
                      />
                    ))}
                  </SettingsGroup>
                </SettingsSection>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
