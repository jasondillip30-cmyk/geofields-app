const OWNER_KEY = "gf.offline-drilling.owner";

// Seals offline drilling data on this phone: wipes setup (rates, lists) and sent confirmations,
// keeps unsent reports sealed to their owner. Never blocks or throws: logout must always complete.
export async function sealOfflineDrillingData(timeoutMs = 2000): Promise<void> {
  if (typeof window === "undefined") return;
  try {
    const url = "/offline-seal.mjs";
    const mod = await import(/* webpackIgnore: true */ url);
    await Promise.race([
      Promise.resolve(mod.sealOfflineData()),
      new Promise((resolve) => setTimeout(resolve, timeoutMs))
    ]);
  } catch {
    /* Offline module unavailable: fall through to the owner-key fallback. */
  }
  try { localStorage.removeItem(OWNER_KEY); } catch { /* Storage can be disabled. */ }
}
