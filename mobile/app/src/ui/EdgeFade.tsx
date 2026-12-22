import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";

/** Fades content out behind floating bars at the top or bottom edge, instead of cutting it off. */
export function EdgeFade({
  color,
  direction,
  strength = 1,
}: {
  color: string;
  direction: "top" | "bottom";
  /** Below 1, what's behind stays visible: over a wallpaper the edge should darken, not go solid. */
  strength?: number;
}) {
  const gradId = `edge-fade-${direction}-${color.replace(/[^a-zA-Z0-9]/g, "")}-${Math.round(strength * 100)}`;
  const stops =
    direction === "top"
      ? [
          { offset: "0%", opacity: 1 },
          { offset: "36%", opacity: 1 },
          { offset: "50%", opacity: 0.9 },
          { offset: "63%", opacity: 0.7 },
          { offset: "75%", opacity: 0.44 },
          { offset: "86%", opacity: 0.2 },
          { offset: "94%", opacity: 0.06 },
          { offset: "100%", opacity: 0 },
        ]
      : [
          { offset: "0%", opacity: 0 },
          { offset: "10%", opacity: 0.14 },
          { offset: "21%", opacity: 0.44 },
          { offset: "32%", opacity: 0.74 },
          { offset: "42%", opacity: 0.93 },
          { offset: "54%", opacity: 1 },
          { offset: "100%", opacity: 1 },
        ];
  return (
    <Svg width="100%" height="100%" preserveAspectRatio="none">
      <Defs>
        <LinearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          {stops.map((s) => (
            <Stop key={s.offset} offset={s.offset} stopColor={color} stopOpacity={s.opacity * strength} />
          ))}
        </LinearGradient>
      </Defs>
      <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${gradId})`} />
    </Svg>
  );
}
