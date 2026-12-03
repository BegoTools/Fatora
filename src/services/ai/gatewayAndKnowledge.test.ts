import { describe, it, expect } from 'vitest';
import { AI_PROVIDER_CATALOG } from '@/services/ai/providers';
import { buildFatoraSystemPrompt, FATORA_MODULES_KNOWLEDGE, FATORA_SECURITY_POLICY } from '@/services/ai/knowledge';
import { CLOSE_BACKUP_COUNTDOWN_SECONDS } from '@/components/backup/CloseBackupModal';

describe('AI multi-provider catalog, Fatora knowledge & close backup', () => {
  it('includes Google Gemini plus multiple free/freemium providers with valid models', () => {
    expect(AI_PROVIDER_CATALOG.length).toBeGreaterThanOrEqual(12);
    const ids = AI_PROVIDER_CATALOG.map((p) => p.id);
    expect(ids).toContain('gemini');
    expect(ids).toContain('groq');
    expect(ids).toContain('openrouter');
    expect(ids).toContain('mistral');
    expect(ids).toContain('cerebras');
    expect(ids).toContain('github_models');
    expect(ids).toContain('cohere');
    expect(ids).toContain('cloudflare');
    expect(ids).toContain('huggingface');
    expect(ids).toContain('sambanova');
    expect(ids).toContain('nvidia');
    expect(ids).toContain('together');

    const visionProviders = AI_PROVIDER_CATALOG.filter((p) => p.supportsVision);
    expect(visionProviders.length).toBeGreaterThanOrEqual(8);
  });

  it('identifies the application as Fatora (never Easy Store) and enforces security policy', () => {
    const prompt = buildFatoraSystemPrompt();
    expect(prompt).toContain('Fatora');
    expect(prompt).not.toContain('Easy Store');
    expect(FATORA_SECURITY_POLICY).toContain('NEVER modify, edit, or delete existing');
    expect(FATORA_SECURITY_POLICY).toContain('NEVER disclose');
    expect(FATORA_MODULES_KNOWLEDGE.map((m) => m.id)).toContain('support_updates');
    expect(FATORA_MODULES_KNOWLEDGE.map((m) => m.id)).toContain('reports');
  });

  it('sets close-app backup reminder countdown to exactly 60 seconds', () => {
    expect(CLOSE_BACKUP_COUNTDOWN_SECONDS).toBe(60);
  });
});
