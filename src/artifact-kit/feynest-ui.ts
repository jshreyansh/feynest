/**
 * Feynest Artifact Craft Kit v1 - feynest-ui.js
 * Compiled Quiet Surface specimen primitives (Preact + htm) served at
 * `/__feynest/kit/v1/feynest-ui.js` so interactive artifacts and Design Boards
 * compose authentic Feynest UI instead of hand-drawn approximations.
 *
 * Uses only semantic CSS tokens from `/__feynest/kit/v1/tokens.css` (zero #hex).
 */
import type { ComponentChildren } from "preact";
import { html, render, useState, useEffect, useMemo, useCallback, useRef } from "./preact";

const STYLE_ID = "feynest-ui-specimen-css";

const SPECIMEN_CSS = `
.fui-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;border-radius:var(--radius-ctrl,8px);border:1px solid var(--control-border,var(--divider-strong));background:var(--surface-card);color:var(--text-primary);font-family:var(--font-sans);font-weight:500;cursor:pointer;transition:background 120ms ease,border-color 120ms ease}
.fui-btn[data-size="sm"]{height:30px;padding:0 11px;font-size:13px}
.fui-btn[data-size="md"]{height:36px;padding:0 14px;font-size:14px}
.fui-btn:hover:not(:disabled){background:var(--surface-card-hover)}
.fui-btn[data-tone="primary"]{background:var(--accent);color:var(--accent-foreground);border-color:transparent}
.fui-btn[data-tone="primary"]:hover:not(:disabled){opacity:.92}
.fui-btn[data-tone="quiet"]{background:transparent;border-color:transparent;color:var(--text-secondary)}
.fui-btn[data-tone="quiet"]:hover:not(:disabled){background:var(--fill-hover);color:var(--text-primary)}
.fui-btn[data-tone="danger"]{background:var(--status-err-soft);color:var(--status-err-ink);border-color:transparent}
.fui-btn:disabled{opacity:.48;cursor:default}

.fui-chip{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 9px;border-radius:var(--radius-pill,999px);border:1px solid var(--divider);background:var(--surface-inset);color:var(--text-metadata);font-size:12px;font-weight:500;white-space:nowrap}
.fui-chip-dot{width:6px;height:6px;border-radius:999px;background:currentColor;flex:none}
.fui-chip[data-tone="ok"]{background:var(--status-ok-soft);color:var(--status-ok-ink);border-color:transparent}
.fui-chip[data-tone="warn"]{background:var(--status-warn-soft);color:var(--status-warn-ink);border-color:transparent}
.fui-chip[data-tone="err"]{background:var(--status-err-soft);color:var(--status-err-ink);border-color:transparent}
.fui-chip[data-tone="info"]{background:var(--status-info-soft);color:var(--status-info-ink);border-color:transparent}

.fui-seg{display:inline-flex;align-items:center;gap:2px;padding:3px;border-radius:var(--radius-ctrl,8px);background:var(--surface-inset);border:1px solid var(--divider)}
.fui-seg-item{min-height:28px;padding:0 11px;border:0;border-radius:6px;background:transparent;color:var(--text-secondary);font-size:13px;font-weight:500;cursor:pointer;white-space:nowrap}
.fui-seg-item[aria-selected="true"]{background:var(--surface-card);color:var(--text-primary);box-shadow:var(--shadow-elev-1)}

.fui-switch{position:relative;display:inline-flex;align-items:center;width:36px;height:20px;padding:2px;border-radius:999px;border:1px solid var(--control-border,var(--divider-strong));background:var(--surface-inset);cursor:pointer;transition:background 140ms ease,border-color 140ms ease}
.fui-switch[aria-checked="true"]{background:var(--accent);border-color:transparent}
.fui-switch-thumb{width:14px;height:14px;border-radius:999px;background:var(--text-secondary);transition:transform 140ms ease,background 140ms ease}
.fui-switch[aria-checked="true"] .fui-switch-thumb{transform:translateX(16px);background:var(--accent-foreground)}

.fui-search{position:relative;display:inline-flex;align-items:center;width:100%}
.fui-search-input{width:100%;height:34px;padding:0 30px 0 32px;border-radius:var(--radius-ctrl,8px);border:1px solid var(--control-border,var(--divider-strong));background:var(--surface-inset);color:var(--text-primary);font-size:13px}
.fui-search-input::placeholder{color:var(--text-muted)}
.fui-search-icon{position:absolute;left:10px;color:var(--text-muted);pointer-events:none}
.fui-search-clear{position:absolute;right:6px;width:22px;height:22px;border:0;border-radius:6px;background:transparent;color:var(--text-muted);cursor:pointer;display:grid;place-items:center}
.fui-search-clear:hover{background:var(--fill-hover);color:var(--text-primary)}

.fui-panel-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;border-bottom:1px solid var(--divider);background:var(--surface-pane)}
.fui-panel-title{font-size:14px;font-weight:600;color:var(--text-primary);letter-spacing:-0.01em}
.fui-panel-meta{font-size:12px;color:var(--text-muted)}

.fui-section-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 2px;font-size:12px;font-weight:600;color:var(--text-muted);letter-spacing:0.02em}

.fui-card{background:var(--surface-card);border:1px solid var(--divider);border-radius:var(--radius-card,12px);padding:16px 18px}

.fui-row{display:flex;align-items:center;gap:10px;width:100%;padding:10px 12px;border-radius:var(--radius-ctrl,8px);border:1px solid transparent;background:transparent;color:var(--text-primary);text-align:left;cursor:pointer;transition:background 120ms ease}
.fui-row:hover{background:var(--fill-hover)}
.fui-row[data-active="true"]{background:var(--surface-card);border-color:var(--divider)}
.fui-row-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.fui-row-title{font-size:13.5px;font-weight:500;color:var(--text-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fui-row-sub{font-size:12px;color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

.fui-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:36px 24px;text-align:center;color:var(--text-muted)}
.fui-empty-title{font-size:14px;font-weight:600;color:var(--text-primary)}
.fui-empty-body{font-size:13px;max-width:340px;color:var(--text-secondary)}

.fui-device{border:1px solid var(--divider-strong);background:var(--surface-pane);overflow:hidden;box-shadow:var(--shadow-elev-2,var(--shadow-elev-1))}
.fui-device[data-kind="mac"]{border-radius:var(--radius-card,12px)}
.fui-device-bar{display:flex;align-items:center;gap:8px;height:34px;padding:0 12px;border-bottom:1px solid var(--divider);background:var(--surface-inset)}
.fui-device-dots{display:inline-flex;gap:6px}
.fui-device-dots span{width:9px;height:9px;border-radius:999px;background:var(--divider-strong)}
.fui-device-label{font-size:12px;color:var(--text-muted);font-weight:500;margin-left:4px}
.fui-device[data-kind="iphone"]{width:390px;max-width:100%;border-radius:36px;padding:10px;background:var(--surface-inset)}
.fui-device-screen{border-radius:26px;background:var(--surface-pane);border:1px solid var(--divider);overflow:hidden;display:flex;flex-direction:column}
.fui-device-island{width:96px;height:22px;margin:10px auto 6px;border-radius:999px;background:var(--text-primary);opacity:.16}
`;

export function ensureSpecimenStyles(doc: Document | undefined = typeof document !== "undefined" ? document : undefined): void {
  if (!doc || !doc.head || doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement("style");
  style.id = STYLE_ID;
  style.textContent = SPECIMEN_CSS;
  doc.head.appendChild(style);
}

ensureSpecimenStyles();

export interface ButtonProps {
  tone?: "primary" | "neutral" | "quiet" | "danger";
  size?: "sm" | "md";
  disabled?: boolean;
  onClick?: () => void;
  title?: string;
  className?: string;
  children?: ComponentChildren;
}

export function Button({ tone = "neutral", size = "sm", disabled, onClick, title, className = "", children }: ButtonProps) {
  return html`<button type="button" class=${`fui-btn ${className}`.trim()} data-tone=${tone} data-size=${size} disabled=${disabled} title=${title} onClick=${onClick}>${children}</button>`;
}

export interface StatusChipProps {
  tone?: "neutral" | "ok" | "warn" | "err" | "info";
  dot?: boolean;
  className?: string;
  children?: ComponentChildren;
}

export function StatusChip({ tone = "neutral", dot = false, className = "", children }: StatusChipProps) {
  return html`<span class=${`fui-chip ${className}`.trim()} data-tone=${tone}>${dot ? html`<span class="fui-chip-dot" aria-hidden="true"></span>` : null}${children}</span>`;
}

export interface SegmentedOption<T extends string = string> {
  value: T;
  label: string;
}

export interface SegmentedProps<T extends string = string> {
  options: Array<SegmentedOption<T>>;
  value: T;
  onChange: (next: T) => void;
  ariaLabel?: string;
  className?: string;
}

export function Segmented<T extends string = string>({ options, value, onChange, ariaLabel = "View", className = "" }: SegmentedProps<T>) {
  return html`
    <div class=${`fui-seg ${className}`.trim()} role="tablist" aria-label=${ariaLabel}>
      ${options.map(
        (opt) => html`
          <button
            key=${opt.value}
            type="button"
            role="tab"
            class="fui-seg-item"
            aria-selected=${opt.value === value ? "true" : "false"}
            onClick=${() => onChange(opt.value)}
          >
            ${opt.label}
          </button>
        `,
      )}
    </div>
  `;
}

export interface SwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label?: string;
  disabled?: boolean;
}

export function Switch({ checked, onChange, label, disabled }: SwitchProps) {
  return html`
    <button
      type="button"
      role="switch"
      class="fui-switch"
      aria-checked=${checked ? "true" : "false"}
      aria-label=${label}
      disabled=${disabled}
      onClick=${() => onChange(!checked)}
    >
      <span class="fui-switch-thumb" aria-hidden="true"></span>
    </button>
  `;
}

export interface SearchInputProps {
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  ariaLabel?: string;
}

export function SearchInput({ value, onChange, placeholder = "Search", ariaLabel = "Search" }: SearchInputProps) {
  return html`
    <div class="fui-search">
      <svg class="fui-search-icon" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
        <circle cx="7" cy="7" r="4.5"></circle>
        <path d="M10.5 10.5L14 14" stroke-linecap="round"></path>
      </svg>
      <input
        type="search"
        class="fui-search-input"
        value=${value}
        placeholder=${placeholder}
        aria-label=${ariaLabel}
        onInput=${(e: Event) => onChange((e.currentTarget as HTMLInputElement).value)}
      />
      ${value
        ? html`<button type="button" class="fui-search-clear" aria-label="Clear search" onClick=${() => onChange("")}>×</button>`
        : null}
    </div>
  `;
}

export function PanelHeader({ title, meta, actions }: { title: string; meta?: string; actions?: ComponentChildren }) {
  return html`
    <div class="fui-panel-head">
      <div>
        <div class="fui-panel-title">${title}</div>
        ${meta ? html`<div class="fui-panel-meta">${meta}</div>` : null}
      </div>
      ${actions ? html`<div class="fx-row">${actions}</div>` : null}
    </div>
  `;
}

export function SectionHeader({ title, right }: { title: string; right?: ComponentChildren }) {
  return html`<div class="fui-section-head"><span>${title}</span>${right ?? null}</div>`;
}

export function Card({ className = "", children }: { className?: string; children?: ComponentChildren }) {
  return html`<div class=${`fui-card ${className}`.trim()}>${children}</div>`;
}

export function ListRow({
  title,
  subtitle,
  leading,
  trailing,
  active,
  onClick,
}: {
  title: string;
  subtitle?: string;
  leading?: ComponentChildren;
  trailing?: ComponentChildren;
  active?: boolean;
  onClick?: () => void;
}) {
  return html`
    <button type="button" class="fui-row" data-active=${active ? "true" : undefined} onClick=${onClick}>
      ${leading ?? null}
      <span class="fui-row-main">
        <span class="fui-row-title">${title}</span>
        ${subtitle ? html`<span class="fui-row-sub">${subtitle}</span>` : null}
      </span>
      ${trailing ?? null}
    </button>
  `;
}

export function EmptyState({ title, body, action }: { title: string; body?: string; action?: ComponentChildren }) {
  return html`
    <div class="fui-empty">
      <div class="fui-empty-title">${title}</div>
      ${body ? html`<div class="fui-empty-body">${body}</div>` : null}
      ${action ?? null}
    </div>
  `;
}

export function DeviceFrame({ kind = "mac", label, children }: { kind?: "mac" | "iphone"; label?: string; children?: ComponentChildren }) {
  if (kind === "iphone") {
    return html`
      <div class="fui-device" data-kind="iphone" aria-label=${label ?? "iPhone preview"}>
        <div class="fui-device-screen">
          <div class="fui-device-island" aria-hidden="true"></div>
          ${children}
        </div>
      </div>
    `;
  }
  return html`
    <div class="fui-device" data-kind="mac" aria-label=${label ?? "Desktop preview"}>
      <div class="fui-device-bar">
        <span class="fui-device-dots" aria-hidden="true"><span></span><span></span><span></span></span>
        ${label ? html`<span class="fui-device-label">${label}</span>` : null}
      </div>
      ${children}
    </div>
  `;
}

export { html, render, useState, useEffect, useMemo, useCallback, useRef };
