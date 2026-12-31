// The subscription's limits as the CLI's /usage words them, read line by line.

/** One limit: "Current session", 34, "Nov 17 at 8pm (Asia/Tokyo)". */
export type UsageItem = { label: string; pct: number; resets: string | null };

/**
 * The limits in what /usage says. A line gives the share used, then details set apart by "·", of which
 * the reset is one: "Current session: 5% used · 17m of 5h · resets Dec 31 at 10:10pm (Asia/Tokyo)".
 * The others come and go between versions of the CLI, so they are passed over.
 */
export function parseUsage(text: string): UsageItem[] {
  const items: UsageItem[] = [];
  for (const line of text.split("\n")) {
    const m = line.trim().match(/^(Current [^:]+):\s*(\d+(?:\.\d+)?)% used\b(.*)$/);
    if (!m) continue;
    const resets = m[3].split("·").map((s) => s.trim()).find((s) => s.startsWith("resets "));
    items.push({ label: m[1], pct: Number(m[2]), resets: resets?.slice("resets ".length) ?? null });
  }
  return items;
}
