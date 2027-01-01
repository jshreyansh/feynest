import { useMemo, useState } from "react";
import { useT } from "../../i18n/useT";

const MAX_FAILURE_SAMPLE = 2_000;
const MAX_FAILURE_TAIL = 1_000;
const MAX_TEXT_CHARS = 8_000;
const PAGE_SIZE = 100;
const COUNT_CAP = 1_000;

const EXPLICIT_TIMEOUT = /\b(?:timed?[\s-]+out|etimedout|deadline\s+exceeded|request\s+timeout|gateway\s+timeout|read\s+timeout|connect\s+timeout|operation\s+timed\s+out|timeout\s+(?:of\s+)?\d+\s*m?s\s+exceeded|timeout\s+exceeded|aborted\s+due\s+to\s+timeout)\b/i;

function boundedHeadTail(raw: string): string {
  if (raw.length <= MAX_FAILURE_SAMPLE + MAX_FAILURE_TAIL) return raw;
  return `${raw.slice(0, MAX_FAILURE_SAMPLE)}\n${raw.slice(-MAX_FAILURE_TAIL)}`;
}

/** Pulls a small bounded text sample (head + tail) from a tool result without serializing huge objects. */
function sampleErrorText(result: unknown): string {
  if (typeof result === "string") return boundedHeadTail(result);
  if (result === null || result === undefined) return "";
  if (typeof result !== "object") return String(result).slice(0, MAX_FAILURE_SAMPLE);
  const rec = result as Record<string, unknown>;
  const parts: string[] = [];
  let len = 0;
  for (const key of ["status", "code", "error", "message", "reason", "stderr", "detail", "summary"]) {
    const val = rec[key];
    if (typeof val === "string" && val) {
      const slice = boundedHeadTail(val).slice(0, Math.max(0, MAX_FAILURE_SAMPLE + MAX_FAILURE_TAIL - len));
      if (slice) {
        parts.push(slice);
        len += slice.length + 1;
      }
      if (len >= MAX_FAILURE_SAMPLE + MAX_FAILURE_TAIL) break;
    }
  }
  if (parts.length > 0) return parts.join(" ");
  // Shallow fallback over first few scalar fields, bounded to MAX_FAILURE_SAMPLE.
  let seen = 0;
  for (const key in rec) {
    if (!Object.prototype.hasOwnProperty.call(rec, key)) continue;
    const val = rec[key];
    if (typeof val === "string" || typeof val === "number") {
      const s = String(val).slice(0, Math.max(0, MAX_FAILURE_SAMPLE - len));
      if (s) {
        parts.push(s);
        len += s.length + 1;
      }
    }
    if (++seen >= 16 || len >= MAX_FAILURE_SAMPLE) break;
  }
  return parts.join(" ");
}

/** Error summaries stay short and translated; the complete message remains in Output. */
export function toolFailureKind(result: unknown): "timeout" | "invalid" | "failed" {
  if (result && typeof result === "object" && !Array.isArray(result)) {
    const rec = result as Record<string, unknown>;
    const status = typeof rec.status === "string" ? rec.status.toLowerCase() : "";
    const code = typeof rec.code === "string" ? rec.code.toUpperCase() : "";
    if (status === "timeout" || status === "timed_out" || code === "ETIMEDOUT" || code === "TIMEOUT") return "timeout";
  }
  const text = sampleErrorText(result);
  if (EXPLICIT_TIMEOUT.test(text)) return "timeout";
  if (/invalid[_ -](?:request|input|arguments)|validation error/i.test(text)) return "invalid";
  return "failed";
}

export function parsePayload(value: unknown): unknown {
  if (typeof value !== "string") return value;
  if (value.length > 256_000) return value;
  try { return JSON.parse(value); } catch { return value; }
}

/** True when a tool call actually carries arguments worth showing under Input. */
export function hasToolInput(argsText: string | undefined, args: unknown): boolean {
  const raw = argsText !== undefined && argsText !== "" ? argsText : args;
  if (raw === undefined || raw === null) return false;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed || trimmed === "{}" || trimmed === "[]") return false;
    return true;
  }
  if (typeof raw === "object") {
    if (Array.isArray(raw)) return raw.length > 0;
    for (const key in raw as Record<string, unknown>) {
      if (Object.prototype.hasOwnProperty.call(raw, key)) return true;
    }
    return false;
  }
  return true;
}

function countOwnKeysCapped(obj: object, cap: number): { count: number; capped: boolean } {
  if (Array.isArray(obj)) return { count: obj.length, capped: false };
  let count = 0;
  for (const key in obj) {
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
      count += 1;
      if (count > cap) return { count: cap, capped: true };
    }
  }
  return { count, capped: false };
}

function takeEntries(obj: object, limit: number): { items: [string, unknown][]; remaining: number; totalCapped: boolean } {
  if (Array.isArray(obj)) {
    const end = Math.min(obj.length, limit);
    const items: [string, unknown][] = new Array(end);
    for (let i = 0; i < end; i += 1) items[i] = [String(i), obj[i]];
    return { items, remaining: Math.max(0, obj.length - end), totalCapped: false };
  }
  const rec = obj as Record<string, unknown>;
  const items: [string, unknown][] = [];
  let remaining = 0;
  for (const key in rec) {
    if (!Object.prototype.hasOwnProperty.call(rec, key)) continue;
    if (items.length < limit) items.push([key, rec[key]]);
    else remaining += 1;
  }
  return { items, remaining, totalCapped: false };
}

function DisclosureChevron({ open }: { open: boolean }) {
  return (
    <svg
      width="10"
      height="10"
      viewBox="0 0 10 10"
      fill="none"
      aria-hidden="true"
      className="tc-tool-payload-chev"
      style={{ transform: open ? "rotate(90deg)" : undefined }}
    >
      <path d="M3.2 2.2L6.8 5L3.2 7.8" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function PayloadText({ raw }: { raw: string }) {
  const t = useT();
  const [showAll, setShowAll] = useState(false);
  const [copied, setCopied] = useState(false);
  const truncated = !showAll && raw.length > MAX_TEXT_CHARS;
  const shown = truncated ? raw.slice(0, MAX_TEXT_CHARS) : raw;
  const copy = () => {
    void navigator.clipboard?.writeText(raw).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }).catch(() => {});
  };
  return (
    <>
      <pre className="tc-tool-payload-text">{shown}</pre>
      {truncated && (
        <div className="tc-tool-payload-trunc">
          <span>{t.chat_inspection.showingChars(MAX_TEXT_CHARS, raw.length)}</span>
          <button type="button" className="tc-tool-payload-more" onClick={() => setShowAll(true)}>
            {t.chat_inspection.showAll}
          </button>
          {typeof navigator !== "undefined" && navigator.clipboard && (
            <button type="button" className="tc-tool-payload-more" onClick={copy}>
              {copied ? t.chat_inspection.copied : t.chat_inspection.copy}
            </button>
          )}
        </div>
      )}
    </>
  );
}

/** Nested values expand independently and paginate, so inspecting a large response stays inexpensive. */
function PayloadCollectionValue({ value }: { value: object }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const { count, capped } = useMemo(() => countOwnKeysCapped(value, COUNT_CAP), [value]);
  if (count === 0) {
    return <pre className="tc-tool-payload-text">{Array.isArray(value) ? "[]" : "{}"}</pre>;
  }
  const summary = Array.isArray(value) ? `[${count}]` : `{${count}${capped ? "+" : ""}}`;
  return (
    <div className="tc-tool-payload-nested">
      <button
        type="button"
        className="tc-tool-payload-disclosure"
        aria-expanded={open}
        aria-label={`${open ? t.chat_inspection.collapse : t.chat_inspection.expand} ${summary}`}
        onClick={() => setOpen(!open)}
      >
        <DisclosureChevron open={open} />
        <span>{summary}</span>
      </button>
      {open && <PayloadFields collection={value} />}
    </div>
  );
}

/** Dispatches scalar vs collection into distinct hook-safe components so type changes never alter hook order. */
function PayloadValue({ value }: { value: unknown }) {
  if (value === null || typeof value !== "object") {
    return <PayloadText raw={typeof value === "string" ? value : String(value)} />;
  }
  return <PayloadCollectionValue value={value} />;
}

function PayloadFields({ collection }: { collection: object }) {
  const t = useT();
  const [limit, setLimit] = useState(PAGE_SIZE);
  const { items, remaining } = useMemo(() => takeEntries(collection, limit), [collection, limit]);
  if (items.length === 0) {
    return <pre className="tc-tool-payload-text">{Array.isArray(collection) ? "[]" : "{}"}</pre>;
  }
  return (
    <>
      <dl className="tc-tool-payload-fields">
        {items.map(([key, value]) => (
          <div key={key} className="tc-tool-payload-field">
            <dt>{key}</dt>
            <dd><PayloadValue value={value} /></dd>
          </div>
        ))}
      </dl>
      {remaining > 0 && (
        <button type="button" className="tc-tool-payload-more" onClick={() => setLimit((n) => n + PAGE_SIZE)}>
          {t.chat_inspection.showMore(remaining)}
        </button>
      )}
    </>
  );
}

export function ToolPayload({ label, value, error = false }: { label: string; value: unknown; error?: boolean }) {
  const parsed = useMemo(() => parsePayload(value), [value]);
  return (
    <section className="tc-tool-payload" data-error={error || undefined} aria-label={label}>
      <h4>{label}</h4>
      <div className="tc-tool-payload-scroll" tabIndex={0}>
        {parsed !== null && typeof parsed === "object" ? <PayloadFields collection={parsed} /> : <PayloadValue value={parsed} />}
      </div>
    </section>
  );
}
