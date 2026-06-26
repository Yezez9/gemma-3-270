// GETS AI providers. Three implementations of AIProvider:
//   1. GeminiFlashProvider — online, high quality. Calls YOUR backend, never the
//      Google API directly (so the API key never ships in the APK).
//   2. GemmaProvider — offline, in-browser. Runs Gemma 3 270M via
//      @huggingface/transformers (WebGPU → WASM fallback).
//   3. MockProvider — final fallback so the app/demo always responds, even with
//      no backend and no on-device model yet.

import type { AIProvider, GenerateOptions, Lang } from "./types";

// ── Force-Gemma toggle ──────────────────────────────────────────────────────────
// Module-level flag: when true the router will prefer Gemma even while online.
// Persisted in localStorage("gets-force-gemma") by the UI; restored on load.
let _forceGemma = false;
const _forceGemmaListeners = new Set<() => void>();

export function getForceGemma(): boolean { return _forceGemma; }
export function setForceGemma(value: boolean) {
  _forceGemma = value;
  _forceGemmaListeners.forEach((l) => l());
}
/** Subscribe to forceGemma changes (for useSyncExternalStore). */
export function subscribeForceGemma(cb: () => void) {
  _forceGemmaListeners.add(cb);
  return () => { _forceGemmaListeners.delete(cb); };
}

// Restore persisted preference on module load
try {
  const stored = typeof localStorage !== "undefined" && localStorage.getItem("gets-force-gemma");
  if (stored === "true") _forceGemma = true;
} catch { /* SSR / no storage */ }

// ── 1. Gemini Flash (online, via backend proxy) ─────────────────────────────────
// Point VITE_AI_ENDPOINT at your backend route. The backend holds the API key and
// calls Gemini Flash; the app only ever talks to your own server.
const AI_ENDPOINT = (import.meta as any).env?.VITE_AI_ENDPOINT ?? "/api/generate";

export class GeminiFlashProvider implements AIProvider {
  readonly name = "gemini-flash";

  isAvailable(): boolean {
    // Disabled when the user forces on-device Gemma
    if (_forceGemma) return false;
    return typeof navigator !== "undefined" && navigator.onLine;
  }

  async generate(prompt: string, opts?: GenerateOptions): Promise<string> {
    const res = await fetch(AI_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt,
        lang: opts?.lang,
        system: opts?.system,
        strategy: opts?.strategy,
      }),
      signal: opts?.signal,
    });
    if (!res.ok) throw new Error(`gemini-flash backend ${res.status}`);
    const data = await res.json();
    const text = data.text ?? data.output ?? data.content ?? "";
    if (!text) throw new Error("gemini-flash empty response");
    return text;
  }
}

// ── 2. Gemma (offline, in-browser via @huggingface/transformers) ─────────────────
// Lazily loads onnx-community/gemma-3-270m-it the first time generate() is called.
// Uses WebGPU when available, falls back to WASM. The model is cached by the
// browser (Cache API / IndexedDB) so subsequent offline sessions load instantly.
const GEMMA_MODEL_ID = "HuggingFaceTB/SmolLM2-360M-Instruct";

export let pipelineReady = false;
export let pipelineLoading = false;

let pipelineInstance: any = null;
let loadPromise: Promise<any> | null = null;
let reloadAttempted = false;

// Progress tracking for UI
let _gemmaProgress = "Nilo-load ang on-device AI... sandali lang.";
const _progressListeners = new Set<() => void>();

export function getGemmaProgress() { return _gemmaProgress; }
function setGemmaProgress(msg: string) {
  _gemmaProgress = msg;
  _progressListeners.forEach((l) => l());
}
export function subscribeGemmaProgress(cb: () => void) {
  _progressListeners.add(cb);
  return () => { _progressListeners.delete(cb); };
}

export function getGemmaState() {
  return { ready: pipelineReady, loading: pipelineLoading };
}

export function preloadGemma() {
  if (pipelineReady || pipelineLoading) return;
  getGemmaPipeline(); // fire and forget
}

async function getGemmaPipeline() {
  if (pipelineReady && pipelineInstance) return pipelineInstance;
  if (loadPromise) return loadPromise;

  pipelineLoading = true;

  loadPromise = (async () => {
    const { pipeline } = await import("@huggingface/transformers");

    const progress_callback = (progress: any) => {
      if (progress.status === 'downloading') {
        const pct = progress.total ? Math.round((progress.loaded / progress.total) * 100) : 0;
        setGemmaProgress(`Dina-download ang on-device AI... ${pct}%`);
      } else if (progress.status === 'loading' || progress.status === 'ready' || progress.status === 'init') {
        setGemmaProgress('Nilo-load ang on-device AI... sandali lang.');
      }
    };

    let pipe;
    try {
      pipe = await pipeline("text-generation", GEMMA_MODEL_ID, {
        device: "webgpu",
        dtype: "fp32",
        progress_callback,
      });
    } catch {
      // Fallback to CPU/WASM if WebGPU silently fails or throws
      pipe = await pipeline("text-generation", GEMMA_MODEL_ID, {
        device: "wasm",
        dtype: "q4",
        progress_callback,
      });
    }
    
    pipelineInstance = pipe;
    pipelineReady = true;
    pipelineLoading = false;
    return pipe;
  })();

  try {
    await loadPromise;
  } catch (err) {
    loadPromise = null;
    pipelineLoading = false;
    pipelineReady = false;
    if (!reloadAttempted) {
      reloadAttempted = true;
      return getGemmaPipeline();
    }
    throw new Error("Failed to load Gemma model");
  }
  return pipelineInstance;
}

export class GemmaProvider implements AIProvider {
  readonly name = "gemma-browser";

  isAvailable(): boolean {
    // Available when user forces Gemma OR when device is offline
    if (_forceGemma) return true;
    return typeof navigator !== "undefined" && !navigator.onLine;
  }

  async generate(prompt: string, _opts?: GenerateOptions): Promise<string> {
    const generator = await getGemmaPipeline();

    const messages = [
      { role: 'user', content: prompt }
    ];

    const result = await generator(messages, {
      max_new_tokens: 512,
      temperature: 1.0,
      top_k: 64,
      top_p: 0.95,
    });

    console.log('[Gemma raw output]', JSON.stringify(result, null, 2));

    const output = result?.[0]?.generated_text;
    let extracted = '';

    // If it's an array of message objects (chat format):
    if (Array.isArray(output)) {
      extracted = output.findLast((m: any) => m.role === 'assistant')?.content?.trim() ?? '';
    } else {
      // If it's a plain string (text-generation format):
      extracted = (output || '').trim();
    }

    if (!extracted || extracted.length === 0) {
      throw new Error('Gemma returned empty output');
    }

    return extracted;
  }
}

// ── 3. Mock (always-available fallback) ──────────────────────────────────────────
// Keeps the UI/demo working before the backend + on-device model exist. Replace
// nothing here — once GeminiFlash/Gemma are reachable, the router prefers them.
const MOCK_REPLY: Record<Lang, string> = {
  tl: "Magandang tanong! Ang aming mga aralin ay naka-align sa MATATAG curriculum. Nais mo bang matuto pa?",
  en: "Great question! Our lessons are aligned with the MATATAG curriculum. Want to learn more?",
  ceb: "Maayong pangutana! Ang among mga leksiyon nahiuyon sa MATATAG curriculum. Gusto pa ba nimo magtuon?",
  hil: "Maayo nga pamangkot! Ang amon mga leksyon nahisanto sa MATATAG curriculum. Luyag mo pa magtuon?",
};

export class MockProvider implements AIProvider {
  readonly name = "mock";

  isAvailable(): boolean {
    return true;
  }

  async generate(_prompt: string, opts?: GenerateOptions): Promise<string> {
    await new Promise((r) => setTimeout(r, 450)); // simulate latency
    // Prefer a caller-supplied domain fallback (e.g. the teacher co-pilot's tailored
    // canned answer); otherwise a generic, language-aware line.
    return opts?.fallback ?? MOCK_REPLY[opts?.lang ?? "tl"] ?? MOCK_REPLY.tl;
  }
}
