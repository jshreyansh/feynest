/** Focus view's mark: one card at full strength between two set aside. */
export function FocusGlyph({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden="true">
      <rect x="5.5" y="2.5" width="5" height="11" rx="1.4" />
      <path d="M2.6 5.4v5.2M13.4 5.4v5.2" opacity="0.42" strokeLinecap="round" />
    </svg>
  );
}
