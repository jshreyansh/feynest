import { Image } from "expo-image";
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { AppState, StyleSheet, View } from "react-native";
import Svg, { Rect } from "react-native-svg";
import type { MobileAgent } from "../../../../shared/mobile-protocol";
import { orbitAt, orbitStill, type OrbitFrame, type OrbitTile } from "./agentOrbitModel";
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
 * Feynest's geometric tile mark in a rounded squircle with the actual agent
 * logo nestled in a circular cutout badge on the bottom-right corner.
 */
export function ManagerMark({
  agent,
  size = 36,
  ringColor,
}: {
  agent: MobileAgent | string;
  size?: number;
  ringColor?: string;
}) {
  const { c, dark } = useTheme();
  const badge = Math.round(size * 0.56);
  const offset = Math.round(badge * 0.2);
  const ring = ringColor ?? (dark ? "#171614" : "#eceae6");
  const markSize = Math.round(size * 0.56);
  const radius = Math.round(size * 0.3);

  return (
    <View style={{ width: size + offset, height: size + Math.round(badge * 0.14), position: "relative" }}>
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
      <View
        style={[
          styles.managerBadge,
          {
            width: badge,
            height: badge,
            borderRadius: badge / 2,
            backgroundColor: dark ? "#1f1f22" : "#ffffff",
            borderColor: ring,
          },
        ]}
      >
        <AgentLogo agent={agent} size={Math.round(badge * 0.72)} />
      </View>
    </View>
  );
}

const ORBIT_FPS = 20;

/**
 * Desktop Feynest's animated AgentOrbit (src/components/AgentOrbit.tsx):
 * Three Feynest tiles orbit in 3D depth behind and in front of the agent's
 * logo, align into a ring, gather into the center (swelling the icon), and
 * burst back out — driven directly by desktop's `agentOrbitModel.ts`.
 */
export function AgentOrbit({
  agent,
  size = 34,
  still = false,
  tileColor,
}: {
  agent: MobileAgent | string;
  size?: number;
  still?: boolean;
  tileColor?: string;
}) {
  const { c } = useTheme();
  const [focused, setFocused] = useState(true);
  const [appActive, setAppActive] = useState(AppState.currentState === "active");
  const [frame, setFrame] = useState<OrbitFrame>(() => orbitStill());

  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );

  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => setAppActive(s === "active"));
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (still || !focused || !appActive) {
      setFrame(orbitStill());
      return;
    }
    const start = Date.now();
    setFrame(orbitAt(0));
    const timer = setInterval(() => {
      setFrame(orbitAt((Date.now() - start) / 1000));
    }, Math.round(1000 / ORBIT_FPS));
    return () => clearInterval(timer);
  }, [still, focused, appActive]);

  const color = tileColor ?? c.text;
  const iconSize = Math.round(size * 0.56);
  const backTiles = frame.tiles.filter((t) => !t.front);
  const frontTiles = frame.tiles.filter((t) => t.front);

  return (
    <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
      <Svg width={size} height={size} viewBox="0 0 24 24" style={StyleSheet.absoluteFill}>
        {backTiles.map((t, i) => (
          <OrbitRect key={`b-${i}`} tile={t} color={color} />
        ))}
      </Svg>

      <View style={{ transform: [{ scale: frame.icon }] }}>
        <AgentLogo agent={agent} size={iconSize} />
      </View>

      <Svg width={size} height={size} viewBox="0 0 24 24" style={StyleSheet.absoluteFill} pointerEvents="none">
        {frontTiles.map((t, i) => (
          <OrbitRect key={`f-${i}`} tile={t} color={color} />
        ))}
      </Svg>
    </View>
  );
}

function OrbitRect({ tile, color }: { tile: OrbitTile; color: string }) {
  if (tile.size <= 0.1) return null;
  const h = tile.size / 2;
  return (
    <Rect
      x={tile.x - h}
      y={tile.y - h}
      width={tile.size}
      height={tile.size}
      rx={tile.size * 0.3}
      fill={color}
      fillOpacity={tile.light}
      rotation={tile.rotate}
      origin={`${tile.x}, ${tile.y}`}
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
