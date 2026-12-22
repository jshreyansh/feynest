import { Image } from "expo-image";
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { AppState, StyleSheet, View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withRepeat,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import type { MobileAgent } from "../../../../shared/mobile-protocol";
import { ORBIT_ROUND, orbitStill, orbitToStill, type OrbitFrame } from "./agentOrbitModel";
import { useTheme } from "./theme";

const FEYNEST_MARK = require("../../assets/agents/feynest-mark.png") as number;

const LOGOS: Record<string, number> = {
  claude: require("../../assets/agents/claude.png") as number,
  codex: require("../../assets/agents/codex.png") as number,
  antigravity: require("../../assets/agents/antigravity.png") as number,
  opencode: require("../../assets/agents/opencode.png") as number,
  terminal: require("../../assets/agents/shell.png") as number,
};

/**
 * Desktop Feynest's official agent marks (Claude, Codex, Antigravity, OpenCode, Terminal).
 */
export function AgentLogo({
  agent,
  size = 24,
  framed = false,
}: {
  agent: MobileAgent | string;
  size?: number;
  framed?: boolean;
}) {
  const { dark } = useTheme();
  const source = LOGOS[agent] ?? LOGOS.terminal;
  const isSquareBadge = agent === "opencode";
  const imgSize = framed ? Math.round(size * 0.64) : size;

  if (!framed) {
    return (
      <Image
        source={source}
        style={{ width: imgSize, height: imgSize, borderRadius: isSquareBadge ? Math.round(imgSize * 0.22) : 0 }}
        contentFit="contain"
        transition={0}
      />
    );
  }

  const radius = Math.round(size * 0.3);
  return (
    <View
      style={[
        styles.frame,
        {
          width: size,
          height: size,
          borderRadius: radius,
          backgroundColor: dark ? "rgba(255, 255, 255, 0.08)" : "rgba(255, 255, 255, 0.72)",
          borderColor: dark ? "rgba(255, 255, 255, 0.14)" : "rgba(28, 25, 23, 0.09)",
        },
      ]}
    >
      <Image
        source={source}
        style={{ width: imgSize, height: imgSize, borderRadius: isSquareBadge ? Math.round(imgSize * 0.22) : 0 }}
        contentFit="contain"
        transition={0}
      />
    </View>
  );
}

/**
 * Desktop Feynest's ManagerMark lockup (src/toolbar/ManagerMark.tsx):
 * Feynest's geometric tile mark with the actual agent logo nestled in a
 * circular cutout badge on the bottom-right corner. Pass `bare` to render the
 * Feynest mark directly with no surrounding tile box (used in the chat header).
 */
export function ManagerMark({
  agent,
  size = 36,
  ringColor,
  bare = false,
}: {
  agent: MobileAgent | string;
  size?: number;
  ringColor?: string;
  bare?: boolean;
}) {
  const { c, dark } = useTheme();
  const badge = Math.round(size * (bare ? 0.6 : 0.56));
  const offset = Math.round(badge * (bare ? 0.26 : 0.2));
  const vOffset = Math.round(badge * (bare ? 0.18 : 0.14));
  const ring = ringColor ?? (bare ? c.bg : dark ? "#171614" : "#eceae6");
  const markSize = bare ? size : Math.round(size * 0.56);
  const radius = Math.round(size * 0.3);
  const logoSize = bare ? Math.round((badge - 4) * 0.78) : Math.round(badge * 0.72);

  return (
    <View style={{ width: size + offset, height: size + vOffset, position: "relative" }}>
      {bare ? (
        <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
          <Image
            source={FEYNEST_MARK}
            style={{ width: markSize, height: markSize }}
            tintColor={c.text}
            contentFit="contain"
            transition={0}
          />
        </View>
      ) : (
        <View
          style={[
            styles.managerTile,
            {
              width: size,
              height: size,
              borderRadius: radius,
              backgroundColor: dark ? "rgba(255, 255, 255, 0.09)" : "rgba(28, 25, 23, 0.07)",
              borderColor: dark ? "rgba(255, 255, 255, 0.12)" : "rgba(28, 25, 23, 0.09)",
            },
          ]}
        >
          <Image
            source={FEYNEST_MARK}
            style={{ width: markSize, height: markSize }}
            tintColor={c.textSecondary}
            contentFit="contain"
            transition={0}
          />
        </View>
      )}
      <View
        style={[
          styles.managerBadge,
          {
            width: badge,
            height: badge,
            borderRadius: badge / 2,
            backgroundColor: dark ? "#18181b" : "#ffffff",
            borderColor: ring,
          },
        ]}
      >
        <AgentLogo agent={agent} size={logoSize} />
      </View>
    </View>
  );
}

/** How long the orbit runs before it starts over. The tiles only line up with themselves at the very start, so the seam is far away. */
const ORBIT_SPAN = ORBIT_ROUND * 400;
/** The logo's share of the orbit's box while the tiles are around it. */
const ORBIT_ICON = 0.56;
/** Long enough for the tiles to finish retracting (or lining up) before the clock stops under them. */
const WIND_DOWN = 620;

/**
 * Desktop Feynest's animated AgentOrbit (src/components/AgentOrbit.tsx):
 * Three Feynest tiles orbit in 3D depth behind and in front of the agent's
 * logo, align into a ring, gather into the center (swelling the icon), and
 * burst back out — driven 100% on the Reanimated UI thread (zero JS re-renders).
 *
 * With `mix` it can also rest: at 0 it's only the logo, at `restIcon`; toward 1
 * the logo eases down while the tiles bloom out of it. One mounted view the
 * whole way, so starting and finishing work never swaps anything.
 */
export function AgentOrbit({
  agent,
  size = 34,
  still = false,
  tileColor,
  active = true,
  mix,
  restIcon,
}: {
  agent: MobileAgent | string;
  size?: number;
  /** Line the tiles up around the logo and hold them there. */
  still?: boolean;
  tileColor?: string;
  /** Whether the orbit is wanted at all; the clock only runs while it is. */
  active?: boolean;
  mix?: SharedValue<number>;
  restIcon?: number;
}) {
  const { c } = useTheme();
  const [focused, setFocused] = useState(true);
  const [appActive, setAppActive] = useState(AppState.currentState !== "background");
  const clock = useSharedValue(0);
  const stillMix = useSharedValue(still ? 1 : 0);
  const always = useSharedValue(1);
  const amount = mix ?? always;

  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );

  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => setAppActive(s !== "background"));
    return () => sub.remove();
  }, []);

  useEffect(() => {
    stillMix.value = withTiming(still ? 1 : 0, { duration: 480, easing: Easing.inOut(Easing.cubic) });
  }, [still, stillMix]);

  const visible = focused && appActive;
  const moving = active && !still;
  useEffect(() => {
    if (!visible) return;
    if (!moving) {
      const stop = setTimeout(() => cancelAnimation(clock), WIND_DOWN);
      return () => clearTimeout(stop);
    }
    // Carries on from where it stopped, so nothing jumps.
    const from = clock.value % ORBIT_SPAN;
    clock.value = from;
    clock.value = withRepeat(
      withTiming(from + ORBIT_SPAN, { duration: Math.round(ORBIT_SPAN * 1000), easing: Easing.linear }),
      -1,
      false,
    );
  }, [moving, visible, clock]);
  useEffect(() => {
    if (!visible) cancelAnimation(clock);
    return () => cancelAnimation(clock);
  }, [visible, clock]);

  const color = tileColor ?? c.text;
  const orbitIcon = Math.round(size * ORBIT_ICON * 10) / 10;
  // Drawn at its larger size and scaled down, so it stays crisp at both ends.
  const iconSize = Math.max(orbitIcon, restIcon ?? orbitIcon);
  const orbitScale = orbitIcon / iconSize;
  const restScale = (restIcon ?? orbitIcon) / iconSize;

  const frame = useDerivedValue<OrbitFrame>(() =>
    amount.value <= 0 ? orbitStill() : orbitToStill(clock.value, stillMix.value),
  );
  const iconStyle = useAnimatedStyle(() => ({
    transform: [{ scale: restScale + (orbitScale * frame.value.icon - restScale) * amount.value }],
  }));

  return (
    <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
      <OrbitTileView index={0} size={size} color={color} frame={frame} amount={amount} />
      <OrbitTileView index={1} size={size} color={color} frame={frame} amount={amount} />
      <OrbitTileView index={2} size={size} color={color} frame={frame} amount={amount} />

      <Animated.View style={[{ zIndex: 1 }, iconStyle]}>
        <AgentLogo agent={agent} size={iconSize} />
      </Animated.View>
    </View>
  );
}

function OrbitTileView({
  index,
  size,
  color,
  frame,
  amount,
}: {
  index: 0 | 1 | 2;
  size: number;
  color: string;
  frame: SharedValue<OrbitFrame>;
  amount: SharedValue<number>;
}) {
  const scaleUnit = size / 24;
  // Base pixel square matching tile.size ≈ 3 in 24×24 space; scaled dynamically on GPU.
  const basePx = Math.max(4, 3 * scaleUnit);

  const animStyle = useAnimatedStyle(() => {
    const tile = frame.value.tiles[index];
    const k = amount.value;
    // Blooms out of the logo and retracts into it.
    const reach = 0.35 + 0.65 * k;
    const x = 12 + (tile.x - 12) * reach;
    const y = 12 + (tile.y - 12) * reach;
    const hidden = tile.size <= 0.1 || k <= 0;
    return {
      opacity: hidden ? 0 : tile.light * k,
      zIndex: !hidden && tile.front ? 2 : 0,
      transform: [
        { translateX: x * scaleUnit - basePx / 2 },
        { translateY: y * scaleUnit - basePx / 2 },
        { rotate: `${tile.rotate}deg` },
        { scale: hidden ? 0.01 : ((tile.size * scaleUnit) / basePx) * (0.4 + 0.6 * k) },
      ],
    };
  });

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        {
          position: "absolute",
          left: 0,
          top: 0,
          width: basePx,
          height: basePx,
          borderRadius: basePx * 0.3,
          borderCurve: "continuous",
          backgroundColor: color,
        },
        animStyle,
      ]}
    />
  );
}

const styles = StyleSheet.create({
  frame: {
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  managerTile: {
    position: "absolute",
    left: 0,
    top: 0,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: StyleSheet.hairlineWidth,
  },
  managerBadge: {
    position: "absolute",
    right: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2,
    overflow: "hidden",
  },
});
