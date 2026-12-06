import os from "node:os";
import path from "node:path";

export type FeynestInstance = "prod" | "dev";

function normalizeInstance(value: string | undefined): FeynestInstance | null {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) return null;
  if (normalized === "prod" || normalized === "production") return "prod";
  if (normalized === "dev" || normalized === "development") return "dev";
  return null;
}

export function getFeynestDataDir(instance: FeynestInstance): string {
  return path.join(os.homedir(), instance === "dev" ? ".feynest-dev" : ".feynest");
}

export function resolveFeynestInstance(
  env: Record<string, string | undefined> = process.env,
): FeynestInstance {
  return normalizeInstance(env.FEYNEST_INSTANCE) ?? "prod";
}

export function resolveFeynestPortFile(
  env: Record<string, string | undefined> = process.env,
): string {
  const explicit = env.FEYNEST_PORT_FILE?.trim();
  if (explicit) return explicit;
  return path.join(
    getFeynestDataDir(resolveFeynestInstance(env)),
    "port",
  );
}
