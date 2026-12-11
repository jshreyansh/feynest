import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, RefreshCw, Search } from "lucide-react";
import {
  countFreeModels,
  filterDiscoveredModels,
  formatContextLength,
  hasFreeFilterChoice,
  type DiscoveredModel,
  type ModelDiscoveryRequest,
} from "../../shared/model-discovery";
import { useHarnessProfilesStore } from "../stores/harnessProfilesStore";

const inputCls =
  "w-full rounded-md border border-[var(--border)] bg-[var(--surface)]/60 px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-faint)] outline-none transition-colors duration-quick hover:border-[var(--border-hover)] focus:border-[var(--accent)]";

const MAX_RENDERED_ITEMS = 120;

export interface ModelPickerComboboxProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  ariaLabel: string;
  /** Pass null when no custom connection / endpoint is available (renders a standard input). */
  discoveryRequest: ModelDiscoveryRequest | null;
  /** Stable key identifying the target endpoint so cached results reset when switching providers. */
  endpointKey?: string;
}

/**
 * Searchable model picker combobox for Settings (Model Connections & Named Profiles).
 * Always allows typing any freeform model ID while offering live catalog discovery,
 * search, and an optional "Free only" filter (e.g. OpenRouter `:free` models).
 */
export function ModelPickerCombobox({
  value,
  onChange,
  placeholder,
  ariaLabel,
  discoveryRequest,
  endpointKey,
}: ModelPickerComboboxProps) {
  const discoverModels = useHarnessProfilesStore((s) => s.discoverModels);
  const cachedCatalog = useHarnessProfilesStore((s) =>
    discoveryRequest?.connectionId && !discoveryRequest.baseURL && !discoveryRequest.apiKey
      ? s.catalogByConnection[discoveryRequest.connectionId]
      : undefined,
  );

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [freeOnly, setFreeOnly] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [localModels, setLocalModels] = useState<DiscoveredModel[] | null>(null);
  const [fetchedKey, setFetchedKey] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const models = cachedCatalog?.models ?? localModels ?? [];
  const hasCatalog = cachedCatalog !== undefined || localModels !== null;

  // Reset local state when switching connection/provider endpoint.
  useEffect(() => {
    setLocalModels(null);
    setFetchedKey(null);
    setError(null);
    setFreeOnly(false);
    setQuery("");
  }, [endpointKey]);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (!containerRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  const fetchCatalog = async (forceRefresh: boolean) => {
    if (!discoveryRequest) return;
    setLoading(true);
    setError(null);
    try {
      const result = await discoverModels({ ...discoveryRequest, forceRefresh });
      if (result.ok) {
        setLocalModels(result.models);
        setFetchedKey(endpointKey ?? "__default__");
      } else {
        setError(result.error);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open || !discoveryRequest) return;
    const currentKey = endpointKey ?? "__default__";
    if (!cachedCatalog && fetchedKey !== currentKey && !loading) {
      void fetchCatalog(false);
    }
    const timer = window.setTimeout(() => searchInputRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, endpointKey]);

  const showFreeToggle = useMemo(() => hasFreeFilterChoice(models), [models]);
  const freeCount = useMemo(() => countFreeModels(models), [models]);
  const filtered = useMemo(
    () => filterDiscoveredModels(models, { query, freeOnly }),
    [models, query, freeOnly],
  );
  const visible = filtered.slice(0, MAX_RENDERED_ITEMS);

  if (!discoveryRequest) {
    return (
      <input
        type="text"
        aria-label={ariaLabel}
        className={inputCls}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  }

  return (
    <div ref={containerRef} className="relative">
      <div className="relative flex items-center">
        <input
          type="text"
          aria-label={ariaLabel}
          className={inputCls + " pr-16"}
          value={value}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
        />
        <button
          type="button"
          aria-label={`Browse models for ${ariaLabel}`}
          aria-expanded={open}
          title="Browse available models"
          className="absolute right-1 flex h-6 items-center gap-0.5 rounded px-1.5 text-[10.5px] text-[var(--text-metadata)] transition-colors duration-quick hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
          onClick={() => setOpen((v) => !v)}
        >
          <span>Models</span>
          <ChevronDown
            size={12}
            className={`transition-transform duration-quick ${open ? "rotate-180" : ""}`}
            aria-hidden="true"
          />
        </button>
      </div>

      {open && (
        <div
          role="dialog"
          aria-label={`${ariaLabel} catalog`}
          data-settings-popover-open="true"
          className="absolute right-0 z-50 mt-1 flex w-full flex-col overflow-hidden rounded-md border border-[var(--border-hover)] bg-[var(--bg)] shadow-lg"
          style={{ minWidth: 292 }}
        >
          <div className="flex items-center gap-1.5 border-b border-[var(--border)] bg-[var(--surface)]/50 px-2 py-1.5">
            <Search size={12} className="shrink-0 text-[var(--text-faint)]" aria-hidden="true" />
            <input
              ref={searchInputRef}
              type="text"
              aria-label={`Search models for ${ariaLabel}`}
              className="min-w-0 flex-1 bg-transparent text-[11.5px] text-[var(--text-primary)] placeholder:text-[var(--text-faint)] outline-none"
              placeholder="Search models…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {showFreeToggle && (
              <button
                type="button"
                aria-pressed={freeOnly}
                className={`shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-medium transition-colors duration-quick ${
                  freeOnly
                    ? "bg-[var(--green,#16a34a)]/18 text-[var(--green,#16a34a)] ring-1 ring-[var(--green,#16a34a)]/40"
                    : "border border-[var(--border)] text-[var(--text-metadata)] hover:border-[var(--border-hover)] hover:text-[var(--text-primary)]"
                }`}
                onClick={() => setFreeOnly((v) => !v)}
              >
                Free ({freeCount})
              </button>
            )}
            <button
              type="button"
              aria-label="Refresh model list"
              title="Refresh model list"
              disabled={loading}
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--text-metadata)] transition-colors duration-quick hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
              onClick={() => void fetchCatalog(true)}
            >
              <RefreshCw size={11} className={loading ? "animate-spin" : ""} aria-hidden="true" />
            </button>
          </div>

          <div className="max-h-[240px] overflow-y-auto p-1">
            {loading && !hasCatalog && (
              <div className="px-2.5 py-4 text-center text-[11.5px] text-[var(--text-metadata)]">
                Loading models…
              </div>
            )}

            {error && (
              <div className="flex flex-col gap-1.5 rounded px-2.5 py-2 text-[11.5px] text-[var(--danger,#e5484d)]">
                <span>{error}</span>
                <div>
                  <button
                    type="button"
                    className="rounded border border-[var(--border)] px-2 py-0.5 text-[10.5px] text-[var(--text-secondary)] hover:border-[var(--border-hover)] hover:text-[var(--text-primary)]"
                    onClick={() => void fetchCatalog(true)}
                  >
                    Retry
                  </button>
                </div>
              </div>
            )}

            {!loading && !error && hasCatalog && visible.length === 0 && (
              <div className="px-2.5 py-3 text-center text-[11.5px] text-[var(--text-metadata)]">
                {models.length === 0
                  ? "No models returned by this endpoint. You can still type a model ID manually."
                  : "No matching models."}
              </div>
            )}

            {visible.map((model) => {
              const selected = value.trim() === model.id;
              const ctx = formatContextLength(model.contextLength);
              return (
                <button
                  key={model.id}
                  type="button"
                  className={`flex w-full items-start gap-2 rounded px-2 py-1.5 text-left transition-colors duration-quick hover:bg-[var(--surface-hover)] ${
                    selected ? "bg-[var(--surface)]" : ""
                  }`}
                  onClick={() => {
                    onChange(model.id);
                    setOpen(false);
                  }}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                        {model.name}
                      </span>
                      {model.priceLabel && (
                        <span
                          className={`shrink-0 rounded px-1 py-0.2 text-[9.5px] font-medium ${
                            model.isFree
                              ? "bg-[var(--green,#16a34a)]/15 text-[var(--green,#16a34a)]"
                              : "bg-[var(--surface)] text-[var(--text-metadata)]"
                          }`}
                        >
                          {model.priceLabel}
                        </span>
                      )}
                      {ctx && (
                        <span className="shrink-0 text-[10px] text-[var(--text-faint)]">
                          {ctx}
                        </span>
                      )}
                    </div>
                    {(model.name !== model.id || model.description) && (
                      <div className="truncate font-mono text-[10.5px] text-[var(--text-metadata)]">
                        {model.name !== model.id ? model.id : model.description}
                      </div>
                    )}
                  </div>
                  {selected && (
                    <Check
                      size={12}
                      className="mt-1 shrink-0 text-[var(--accent)]"
                      aria-hidden="true"
                    />
                  )}
                </button>
              );
            })}

            {filtered.length > MAX_RENDERED_ITEMS && (
              <div className="px-2 py-1.5 text-center text-[10.5px] text-[var(--text-faint)]">
                Showing {MAX_RENDERED_ITEMS} of {filtered.length} — type to narrow results
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
