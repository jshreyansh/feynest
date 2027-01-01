import { useMemo, useState } from "react";

/** Error summaries stay short and translated; the complete message remains in Output. */
export function toolFailureKind(result: unknown): "timeout" | "invalid" | "failed" {
  const text = typeof result === "string" ? result : JSON.stringify(result) ?? "";
  if (/timed?\s*out|timeout|too long|in time/i.test(text)) return "timeout";
  if (/invalid[_ -](?:request|input|arguments)|validation error/i.test(text)) return "invalid";
  return "failed";
}

export function parsePayload(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return value; }
}

const MAX_TEXT_CHARS = 8000;

function formatTextValue(value: unknown): string {
  const raw = typeof value === "string" ? value : String(value);
  return raw.length > MAX_TEXT_CHARS ? `${raw.slice(0, MAX_TEXT_CHARS)}\n…` : raw;
}

/** Nested values expand independently, so inspecting a large response stays inexpensive. */
function PayloadValue({ value }: { value: unknown }) {
  const [open, setOpen] = useState(false);
  if (value === null || typeof value !== "object") {
    return <pre className="tc-tool-payload-text">{formatTextValue(value)}</pre>;
  }
  const entries = Object.entries(value);
  return (
    <div className="tc-tool-payload-nested">
      <button type="button" className="tc-tool-payload-disclosure" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? "−" : "+"} {Array.isArray(value) ? `[${entries.length}]` : `{${entries.length}}`}
      </button>
      {open && <PayloadFields entries={entries} />}
    </div>
  );
}

function PayloadFields({ entries }: { entries: [string, unknown][] }) {
  return (
    <dl className="tc-tool-payload-fields">
      {entries.map(([key, value]) => (
        <div key={key} className="tc-tool-payload-field">
          <dt>{key}</dt>
          <dd><PayloadValue value={value} /></dd>
        </div>
      ))}
    </dl>
  );
}

export function ToolPayload({ label, value, error = false }: { label: string; value: unknown; error?: boolean }) {
  const parsed = useMemo(() => parsePayload(value), [value]);
  return (
    <section className="tc-tool-payload" data-error={error || undefined} aria-label={label}>
      <h4>{label}</h4>
      <div className="tc-tool-payload-scroll" tabIndex={0}>
        {parsed !== null && typeof parsed === "object" ? <PayloadFields entries={Object.entries(parsed)} /> : <PayloadValue value={parsed} />}
      </div>
    </section>
  );
}
