// ============================================================
// Fatora ERP - توافق خلفي لمزود الذكاء الاصطناعي عبر البوابة الآمنة
// ============================================================

import { GatewayAIProvider } from './providers';

/**
 * Legacy-compatible wrapper delegating securely to Fatora's multi-provider
 * server gateway (`ai-assistant` Edge Function). No client-side API keys are stored.
 */
export class GeminiProvider extends GatewayAIProvider {
  override name = 'Fatora AI';

  static saveApiKey(_key: string): void {
    // Deprecated: provider API keys are managed centrally by Technical Support admins.
  }

  static clearApiKey(): void {
    try {
      localStorage.removeItem('fatora_gemini_key');
      localStorage.removeItem('easy_store_gemini_key');
    } catch {
      /* ignore */
    }
  }
}
