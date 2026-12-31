#!/usr/bin/env node
/**
 * Feynest 30-Day 1,000-User Moonshot Scoreboard
 *
 * Pulls live metrics from:
 *   1. PostHog (`surface = 'desktop'`): unique installs, 30d/7d/today active users
 *   2. PostHog (`surface = 'website'`): feynest.si visitors, download clicks, server-side downloads, top referrers
 *   3. GitHub Releases (`jshreyansh/feynest`): total + latest DMG/ZIP download counts
 *   4. GitHub Traffic API: rolling 14-day clones & repo views
 *
 * Usage:
 *   node scripts/moonshot-stats.mjs
 *   node scripts/moonshot-stats.mjs --days 30 --json
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const GOAL_USERS = 1000;
const REPO = "jshreyansh/feynest";
const args = process.argv.slice(2);
const asJson = args.includes("--json");
const daysIdx = args.indexOf("--days");
const windowDays =
  daysIdx !== -1 && Number.isFinite(Number(args[daysIdx + 1]))
    ? Math.max(1, Math.min(365, Math.floor(Number(args[daysIdx + 1]))))
    : 30;

function loadPostHogConfig() {
  const envFile = path.join(
    os.homedir(),
    ".config",
    "feynest-analytics",
    "posthog.env",
  );
  const parsed = {};
  try {
    const raw = fs.readFileSync(envFile, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      const k = trimmed.slice(0, eq).trim();
      let v = trimmed.slice(eq + 1).trim();
      if (
        (v.startsWith('"') && v.endsWith('"')) ||
        (v.startsWith("'") && v.endsWith("'"))
      ) {
        v = v.slice(1, -1);
      }
      parsed[k] = v;
    }
  } catch {
    // Fall back to process.env if file is absent.
  }

  return {
    apiKey: (
      process.env.POSTHOG_PERSONAL_API_KEY ??
      parsed.POSTHOG_PERSONAL_API_KEY ??
      ""
    ).trim(),
    host: (
      process.env.POSTHOG_HOST ??
      parsed.POSTHOG_HOST ??
      "https://us.posthog.com"
    ).replace(/\/+$/, ""),
  };
}

async function runHogQL(config, query) {
  if (!config.apiKey) {
    return { ok: false, error: "POSTHOG_PERSONAL_API_KEY not found" };
  }
  try {
    const res = await fetch(`${config.host}/api/projects/@current/query/`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        query: { kind: "HogQLQuery", query },
      }),
    });
    if (!res.ok) {
      return { ok: false, error: `HTTP ${res.status}` };
    }
    const data = await res.json();
    return { ok: true, results: data.results ?? [], columns: data.columns ?? [] };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

function ghJson(endpoint) {
  try {
    const out = execFileSync("gh", ["api", endpoint], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { ok: true, data: JSON.parse(out) };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message.split("\n")[0] : String(error),
    };
  }
}

function progressBar(current, target, width = 24) {
  const ratio = Math.max(0, Math.min(1, current / Math.max(1, target)));
  const filled = Math.round(ratio * width);
  const pct = ((current / Math.max(1, target)) * 100).toFixed(1);
  return `[${"#".repeat(filled)}${"-".repeat(width - filled)}] ${current}/${target} (${pct}%)`;
}

async function main() {
  const ph = loadPostHogConfig();

  const [desktopSummary, websiteSummary, topReferrers] = await Promise.all([
    runHogQL(
      ph,
      `
      SELECT
        countDistinctIf(distinct_id, event = 'app_installed') AS total_installs_all_time,
        countDistinctIf(distinct_id, event IN ('app_active_day', 'app_installed') AND timestamp >= now() - INTERVAL ${windowDays} DAY) AS active_window,
        countDistinctIf(distinct_id, event IN ('app_active_day', 'app_installed') AND timestamp >= now() - INTERVAL 7 DAY) AS active_7d,
        countDistinctIf(distinct_id, event IN ('app_active_day', 'app_installed') AND toDate(timestamp) = today()) AS active_today
      FROM events
      WHERE properties.surface = 'desktop'
      `,
    ),
    runHogQL(
      ph,
      `
      SELECT
        countDistinctIf(distinct_id, event = '$pageview' AND timestamp >= now() - INTERVAL ${windowDays} DAY) AS visitors_window,
        countDistinctIf(distinct_id, event = '$pageview' AND timestamp >= now() - INTERVAL 7 DAY) AS visitors_7d,
        countIf(event = 'download_started' AND properties.is_bot = false AND timestamp >= now() - INTERVAL ${windowDays} DAY) AS downloads_window,
        countIf(event = 'download_clicked' AND timestamp >= now() - INTERVAL ${windowDays} DAY) AS download_clicks_window,
        countIf(event = 'demo_video_clicked' AND timestamp >= now() - INTERVAL ${windowDays} DAY) AS demo_clicks_window
      FROM events
      WHERE properties.surface = 'website'
        AND properties.$host LIKE '%feynest.si'
        AND coalesce(properties.placement, '') != 'qa_test'
      `,
    ),
    runHogQL(
      ph,
      `
      SELECT
        coalesce(nullIf(properties.$referring_domain, ''), '(direct)') AS referrer,
        countDistinct(distinct_id) AS visitors
      FROM events
      WHERE properties.surface = 'website'
        AND event = '$pageview'
        AND properties.$host LIKE '%feynest.si'
        AND timestamp >= now() - INTERVAL ${windowDays} DAY
      GROUP BY referrer
      ORDER BY visitors DESC
      LIMIT 8
      `,
    ),
  ]);

  const releasesRes = ghJson(`repos/${REPO}/releases?per_page=100`);
  const clonesRes = ghJson(`repos/${REPO}/traffic/clones`);
  const viewsRes = ghJson(`repos/${REPO}/traffic/views`);

  let totalDmg = 0;
  let totalZip = 0;
  let latestRelease = null;
  if (releasesRes.ok && Array.isArray(releasesRes.data)) {
    for (const rel of releasesRes.data) {
      let dmg = 0;
      let zip = 0;
      for (const asset of rel.assets ?? []) {
        const name = String(asset.name ?? "");
        const count = Number(asset.download_count ?? 0);
        if (name.endsWith(".dmg")) dmg += count;
        else if (name.endsWith(".zip")) zip += count;
      }
      totalDmg += dmg;
      totalZip += zip;
      if (!latestRelease && !rel.draft) {
        latestRelease = { tag: rel.tag_name, dmg, zip };
      }
    }
  }

  const dRow = desktopSummary.ok ? desktopSummary.results[0] ?? [0, 0, 0, 0] : null;
  const wRow = websiteSummary.ok ? websiteSummary.results[0] ?? [0, 0, 0, 0, 0] : null;

  const report = {
    generatedAt: new Date().toISOString(),
    windowDays,
    goalActiveUsers: GOAL_USERS,
    desktop: dRow
      ? {
          totalInstallsAllTime: Number(dRow[0] ?? 0),
          activeWindow: Number(dRow[1] ?? 0),
          active7d: Number(dRow[2] ?? 0),
          activeToday: Number(dRow[3] ?? 0),
        }
      : { error: desktopSummary.error },
    website: wRow
      ? {
          visitorsWindow: Number(wRow[0] ?? 0),
          visitors7d: Number(wRow[1] ?? 0),
          downloadsWindow: Number(wRow[2] ?? 0),
          downloadClicksWindow: Number(wRow[3] ?? 0),
          demoClicksWindow: Number(wRow[4] ?? 0),
          topReferrers: topReferrers.ok
            ? topReferrers.results.map(([referrer, visitors]) => ({
                referrer,
                visitors: Number(visitors ?? 0),
              }))
            : [],
        }
      : { error: websiteSummary.error },
    github: {
      releases: releasesRes.ok
        ? { totalDmg, totalZip, latestRelease }
        : { error: releasesRes.error },
      clones14d: clonesRes.ok
        ? { count: clonesRes.data.count ?? 0, uniques: clonesRes.data.uniques ?? 0 }
        : { error: clonesRes.error },
      views14d: viewsRes.ok
        ? { count: viewsRes.data.count ?? 0, uniques: viewsRes.data.uniques ?? 0 }
        : { error: viewsRes.error },
    },
  };

  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log(`\nFeynest Moonshot Scoreboard (last ${windowDays}d) — ${report.generatedAt}`);
  console.log("=".repeat(64));

  if ("error" in report.desktop) {
    console.log(`Desktop Active Users: unavailable (${report.desktop.error})`);
  } else {
    console.log(`Moonshot Goal (${windowDays}d active): ${progressBar(report.desktop.activeWindow, GOAL_USERS)}`);
    console.log(
      `  Desktop installs (all-time): ${report.desktop.totalInstallsAllTime} | 7d active: ${report.desktop.active7d} | today: ${report.desktop.activeToday}`,
    );
  }

  console.log("");
  if ("error" in report.website) {
    console.log(`Website (feynest.si): unavailable (${report.website.error})`);
  } else {
    console.log(
      `Website (feynest.si, ${windowDays}d): ${report.website.visitorsWindow} visitors (${report.website.visitors7d} in 7d) | ${report.website.downloadsWindow} real downloads | ${report.website.downloadClicksWindow} download clicks | ${report.website.demoClicksWindow} demo clicks`,
    );
    if (report.website.topReferrers.length > 0) {
      const refs = report.website.topReferrers
        .map((r) => `${r.referrer} (${r.visitors})`)
        .join(", ");
      console.log(`  Top referrers: ${refs}`);
    }
  }

  console.log("");
  if ("error" in report.github.releases) {
    console.log(`GitHub Releases: unavailable (${report.github.releases.error})`);
  } else {
    const latest = report.github.releases.latestRelease;
    console.log(
      `GitHub Releases: ${report.github.releases.totalDmg} total DMG downloads | ${report.github.releases.totalZip} auto-update ZIPs` +
        (latest ? ` | latest ${latest.tag}: ${latest.dmg} DMG / ${latest.zip} ZIP` : ""),
    );
  }

  if (!("error" in report.github.clones14d)) {
    console.log(
      `GitHub Clones (14d): ${report.github.clones14d.uniques} unique cloners (${report.github.clones14d.count} total)` +
        (!("error" in report.github.views14d)
          ? ` | Repo views (14d): ${report.github.views14d.uniques} unique (${report.github.views14d.count} total)`
          : ""),
    );
  }
  console.log("");
}

void main();
