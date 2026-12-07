const OWNER_KEY = "gf.offline-drilling.owner";

// Seals offline drilling data on this phone: wipes setup (rates, lists) and sent confirmations,
// keeps unsent reports sealed to their owner. Never blocks or throws: logout must always complete.
export async function sealOfflineDrillingData(timeoutMs = 2000): Promise<void> {
  if (typeof window === "undefined") return;
  try {
    const url = "/offline-seal.mjs";
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The time box covers the module import too, so a stalled fetch cannot delay logout.
    await Promise.race([
      import(/* webpackIgnore: true */ url).then((mod) => mod.sealOfflineData()),
      new Promise((resolve) => { timer = setTimeout(resolve, timeoutMs); })
    ]).finally(() => clearTimeout(timer));
  } catch {
    /* Offline module unavailable: fall through to the owner-key fallback. */
  }
  try { localStorage.removeItem(OWNER_KEY); } catch { /* Storage can be disabled. */ }
}
