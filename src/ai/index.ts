export { useAI } from "./useAI";
export { speak, stopSpeaking, useSpeaking } from "./tts";
export { ai, AIRouter } from "./router";
export { GeminiFlashProvider, GemmaProvider, MockProvider, getForceGemma, setForceGemma, subscribeForceGemma, getGemmaState, preloadGemma, getGemmaProgress, subscribeGemmaProgress } from "./providers";
export type { AIProvider, GenerateOptions, Lang, TeachingStrategy } from "./types";
