// React hook over the AI router. Exposes a generate() that routes to the best
// available provider, plus live connectivity + the provider used for the last call
// (handy for a "Online · Gemini" / "Offline · Gemma" badge in the UI).

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { ai } from "./router";
import { getForceGemma, subscribeForceGemma, getGemmaProgress, subscribeGemmaProgress } from "./providers";
import type { GenerateOptions } from "./types";

/** Result of a generate() call — includes which provider actually served it. */
export interface GenerateResult {
  text: string;
  provider: string;
}

export function useAI() {
  const [online, setOnline] = useState<boolean>(
    typeof navigator !== "undefined" ? navigator.onLine : true,
  );
  const [lastProvider, setLastProvider] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Reactive forceGemma — re-renders when the toggle flips
  const forceGemma = useSyncExternalStore(subscribeForceGemma, getForceGemma, () => false);

  // Reactive progress string for Gemma downloading/loading
  const gemmaProgress = useSyncExternalStore(subscribeGemmaProgress, getGemmaProgress, () => getGemmaProgress());

  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);

  const generate = useCallback(async (prompt: string, opts?: GenerateOptions): Promise<GenerateResult> => {
    setBusy(true);
    try {
      const { text, provider } = await ai.generate(prompt, opts);
      setLastProvider(provider);
      return { text, provider };
    } finally {
      setBusy(false);
    }
  }, []);

  return { generate, online, busy, lastProvider, forceGemma, gemmaProgress };
}
