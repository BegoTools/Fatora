import { supabase } from '@/services/supabase';
import type { AIProvider } from '@/types';
import type { AIImageAttachment } from '@/types/ai';

export type AIProviderId =
  | 'gemini'
  | 'groq'
  | 'openrouter'
  | 'mistral'
  | 'cerebras'
  | 'github_models'
  | 'cohere'
  | 'cloudflare'
  | 'huggingface'
  | 'sambanova'
  | 'nvidia'
  | 'together'
  | 'custom';

export interface AIProviderCatalogEntry {
  id: AIProviderId;
  name: string;
  tierLabel: string;
  tierLabelAr: string;
  defaultModel: string;
  models: string[];
  supportsVision: boolean;
  visionModel?: string;
  keyUrl: string;
  requiresAccountId?: boolean;
  requiresCustomBaseUrl?: boolean;
}

export const AI_PROVIDER_CATALOG: AIProviderCatalogEntry[] = [
  {
    id: 'gemini',
    name: 'Google Gemini (AI Studio)',
    tierLabel: 'Permanent Free Tier',
    tierLabelAr: 'باقة مجانية دائمة',
    defaultModel: 'gemini-2.5-flash',
    models: ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash', 'gemini-1.5-flash'],
    supportsVision: true,
    visionModel: 'gemini-2.5-flash',
    keyUrl: 'https://aistudio.google.com/apikey',
  },
  {
    id: 'groq',
    name: 'Groq Cloud',
    tierLabel: 'Free Ultra-Fast Tier',
    tierLabelAr: 'باقة مجانية فائقة السرعة',
    defaultModel: 'llama-3.3-70b-versatile',
    models: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'meta-llama/llama-4-scout-17b-16e-instruct', 'qwen/qwen3-32b'],
    supportsVision: true,
    visionModel: 'meta-llama/llama-4-scout-17b-16e-instruct',
    keyUrl: 'https://console.groq.com/keys',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter (:free models)',
    tierLabel: 'Free Open-Weight Aggregator',
    tierLabelAr: 'مجمّع نماذج مجانية متعددة',
    defaultModel: 'meta-llama/llama-3.3-70b-instruct:free',
    models: [
      'meta-llama/llama-3.3-70b-instruct:free',
      'qwen/qwen-2.5-72b-instruct:free',
      'qwen/qwen2.5-vl-72b-instruct:free',
      'google/gemma-3-27b-it:free',
      'deepseek/deepseek-chat-v3-0324:free',
    ],
    supportsVision: true,
    visionModel: 'qwen/qwen2.5-vl-72b-instruct:free',
    keyUrl: 'https://openrouter.ai/keys',
  },
  {
    id: 'mistral',
    name: 'Mistral AI (La Plateforme)',
    tierLabel: 'Free Experimental Tier',
    tierLabelAr: 'باقة مجانية تجريبية',
    defaultModel: 'mistral-small-latest',
    models: ['mistral-small-latest', 'open-mistral-nemo', 'pixtral-12b-2409'],
    supportsVision: true,
    visionModel: 'pixtral-12b-2409',
    keyUrl: 'https://console.mistral.ai/api-keys',
  },
  {
    id: 'cerebras',
    name: 'Cerebras Inference',
    tierLabel: 'Free High-Speed Tier',
    tierLabelAr: 'استدلال مجاني فائق السرعة',
    defaultModel: 'llama-3.3-70b',
    models: ['llama-3.3-70b', 'llama3.1-8b', 'qwen-3-32b'],
    supportsVision: false,
    keyUrl: 'https://cloud.cerebras.ai/',
  },
  {
    id: 'github_models',
    name: 'GitHub Models',
    tierLabel: 'Free Developer Tier',
    tierLabelAr: 'باقة مجانية عبر GitHub',
    defaultModel: 'gpt-4o-mini',
    models: ['gpt-4o-mini', 'gpt-4o', 'Meta-Llama-3.3-70B-Instruct', 'DeepSeek-V3'],
    supportsVision: true,
    visionModel: 'gpt-4o-mini',
    keyUrl: 'https://github.com/marketplace/models',
  },
  {
    id: 'cohere',
    name: 'Cohere',
    tierLabel: 'Free Trial API Key',
    tierLabelAr: 'مفتاح تجريبي مجاني',
    defaultModel: 'command-a-03-2025',
    models: ['command-a-03-2025', 'command-r-plus-08-2024', 'command-a-vision-07-2025'],
    supportsVision: true,
    visionModel: 'command-a-vision-07-2025',
    keyUrl: 'https://dashboard.cohere.com/api-keys',
  },
  {
    id: 'cloudflare',
    name: 'Cloudflare Workers AI',
    tierLabel: '10,000 Free Neurons / Day',
    tierLabelAr: 'حصة يومية مجانية (10 آلاف وحدة)',
    defaultModel: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    models: [
      '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
      '@cf/qwen/qwen2.5-coder-32b-instruct',
      '@cf/meta/llama-3.2-11b-vision-instruct',
    ],
    supportsVision: true,
    visionModel: '@cf/meta/llama-3.2-11b-vision-instruct',
    keyUrl: 'https://dash.cloudflare.com/?to=/:account/ai/workers-ai',
    requiresAccountId: true,
  },
  {
    id: 'huggingface',
    name: 'Hugging Face Inference',
    tierLabel: 'Free Serverless Inference',
    tierLabelAr: 'واجهة مجانية مفتوحة المصدر',
    defaultModel: 'Qwen/Qwen2.5-72B-Instruct',
    models: ['Qwen/Qwen2.5-72B-Instruct', 'meta-llama/Llama-3.3-70B-Instruct', 'Qwen/Qwen2.5-VL-7B-Instruct'],
    supportsVision: true,
    visionModel: 'Qwen/Qwen2.5-VL-7B-Instruct',
    keyUrl: 'https://huggingface.co/settings/tokens',
  },
  {
    id: 'sambanova',
    name: 'SambaNova Cloud',
    tierLabel: 'Free Developer Credits',
    tierLabelAr: 'رصيد مجاني للمطورين',
    defaultModel: 'Meta-Llama-3.3-70B-Instruct',
    models: ['Meta-Llama-3.3-70B-Instruct', 'Meta-Llama-3.1-8B-Instruct', 'Llama-3.2-11B-Vision-Instruct'],
    supportsVision: true,
    visionModel: 'Llama-3.2-11B-Vision-Instruct',
    keyUrl: 'https://cloud.sambanova.ai/apis',
  },
  {
    id: 'nvidia',
    name: 'NVIDIA NIM',
    tierLabel: 'Free Developer Credits',
    tierLabelAr: 'رصيد مجاني عبر NVIDIA NIM',
    defaultModel: 'meta/llama-3.3-70b-instruct',
    models: ['meta/llama-3.3-70b-instruct', 'qwen/qwen2.5-72b-instruct', 'meta/llama-3.2-90b-vision-instruct'],
    supportsVision: true,
    visionModel: 'meta/llama-3.2-90b-vision-instruct',
    keyUrl: 'https://build.nvidia.com/',
  },
  {
    id: 'together',
    name: 'Together AI',
    tierLabel: 'Free Models & Credits',
    tierLabelAr: 'نماذج مجانية ورصيد تجريبي',
    defaultModel: 'meta-llama/Llama-3.3-70B-Instruct-Turbo-Free',
    models: ['meta-llama/Llama-3.3-70B-Instruct-Turbo-Free', 'meta-llama/Llama-Vision-Free'],
    supportsVision: true,
    visionModel: 'meta-llama/Llama-Vision-Free',
    keyUrl: 'https://api.together.xyz/settings/api-keys',
  },
  {
    id: 'custom',
    name: 'Custom OpenAI-Compatible Endpoint',
    tierLabel: 'Any OpenAI-Compatible API',
    tierLabelAr: 'أي مزود متوافق مع OpenAI',
    defaultModel: 'gpt-4o-mini',
    models: ['gpt-4o-mini'],
    supportsVision: true,
    visionModel: 'gpt-4o-mini',
    keyUrl: '',
    requiresCustomBaseUrl: true,
  },
];

export interface AIGatewayProviderConfigItem {
  enabled?: boolean;
  model?: string;
  customBaseUrl?: string;
  accountId?: string;
}

export interface AIGatewaySecretStatus {
  hasKey: boolean;
  maskedHint?: string;
  updatedAt?: string;
}

export interface AIGatewayAdminConfig {
  activeProvider: string;
  activeModel: string;
  visionProvider: string;
  fallbackOrder: AIProviderId[];
  providerConfigs: Partial<Record<AIProviderId, AIGatewayProviderConfigItem>>;
  maxRequestsPerHour: number;
  maxRequestsPerDay: number;
  secrets: Partial<Record<AIProviderId, AIGatewaySecretStatus>>;
  updatedAt?: string;
}

let cachedAssistantStatus: { available: boolean; visionAvailable: boolean; fetchedAt: number } | null = null;
const STATUS_CACHE_TTL_MS = 60_000;

export async function refreshAIAssistantStatus(force = false): Promise<{ available: boolean; visionAvailable: boolean }> {
  if (!force && cachedAssistantStatus && Date.now() - cachedAssistantStatus.fetchedAt < STATUS_CACHE_TTL_MS) {
    return { available: cachedAssistantStatus.available, visionAvailable: cachedAssistantStatus.visionAvailable };
  }
  try {
    const { data, error } = await supabase.rpc('get_ai_assistant_status');
    if (error || !data || typeof data !== 'object') {
      return { available: true, visionAvailable: true };
    }
    const status = {
      available: Boolean((data as { available?: boolean }).available),
      visionAvailable: Boolean((data as { visionAvailable?: boolean }).visionAvailable),
      fetchedAt: Date.now(),
    };
    cachedAssistantStatus = status;
    return { available: status.available, visionAvailable: status.visionAvailable };
  } catch {
    return { available: true, visionAvailable: true };
  }
}

export function clearAIAssistantStatusCache(): void {
  cachedAssistantStatus = null;
}

export class GatewayAIProvider implements AIProvider {
  name = 'Fatora AI';

  isAvailable(): boolean {
    if (cachedAssistantStatus) {
      return cachedAssistantStatus.available;
    }
    // Optimistically allow gateway invocation; server returns explicit status if unconfigured
    return true;
  }

  async generateResponse(
    prompt: string,
    context?: string,
    image?: AIImageAttachment | { base64: string; mimeType: string },
  ): Promise<string> {
    const { data, error } = await supabase.functions.invoke('ai-assistant', {
      body: {
        action: 'chat',
        prompt,
        context,
        image: image ? { base64: image.base64, mimeType: image.mimeType } : null,
      },
    });

    if (error) {
      throw new Error(error.message || 'AI gateway connection error');
    }

    const payload = data as { ok?: boolean; text?: string; error?: string } | null;
    if (!payload?.ok || !payload.text) {
      if (payload?.error === 'ai_rate_limited') {
        throw new Error('ai_rate_limited');
      }
      if (payload?.error === 'no_provider_configured') {
        cachedAssistantStatus = { available: false, visionAvailable: false, fetchedAt: Date.now() };
        throw new Error('no_provider_configured');
      }
      throw new Error(payload?.error || 'AI gateway returned empty response');
    }

    return payload.text;
  }

  async analyzeInvoiceTemplate(fileBase64: string, mimeType: string): Promise<string> {
    if (!fileBase64 || !mimeType) throw new Error('ملف القالب غير صالح');

    const { data, error } = await supabase.functions.invoke('ai-assistant', {
      body: {
        action: 'analyze_invoice_template',
        image: { base64: fileBase64, mimeType },
      },
    });

    if (error) {
      throw new Error(error.message || 'تعذر تحليل قالب الفاتورة بالذكاء الاصطناعي.');
    }

    const payload = data as { ok?: boolean; text?: string; error?: string } | null;
    if (!payload?.ok || !payload.text) {
      throw new Error(payload?.error || 'تعذر تحليل قالب الفاتورة بالذكاء الاصطناعي.');
    }
    return payload.text;
  }
}

export async function getPlatformAdminStatus(): Promise<boolean> {
  try {
    const { data, error } = await supabase.rpc('get_my_platform_admin_status');
    if (error) return false;
    return Boolean(data);
  } catch {
    return false;
  }
}

export async function adminGetAIGatewayConfig(): Promise<AIGatewayAdminConfig | null> {
  try {
    const { data, error } = await supabase.rpc('admin_get_ai_gateway_config');
    if (error || !data) return null;
    return data as AIGatewayAdminConfig;
  } catch {
    return null;
  }
}

export async function adminSaveAIGatewayConfig(config: {
  activeProvider: string;
  activeModel: string;
  visionProvider: string;
  fallbackOrder: AIProviderId[];
  providerConfigs: Partial<Record<AIProviderId, AIGatewayProviderConfigItem>>;
  maxRequestsPerHour: number;
  maxRequestsPerDay: number;
}): Promise<AIGatewayAdminConfig | null> {
  const { data, error } = await supabase.rpc('admin_save_ai_gateway_config', {
    p_active_provider: config.activeProvider,
    p_active_model: config.activeModel,
    p_vision_provider: config.visionProvider,
    p_fallback_order: config.fallbackOrder,
    p_provider_configs: config.providerConfigs,
    p_max_per_hour: config.maxRequestsPerHour,
    p_max_per_day: config.maxRequestsPerDay,
  });
  if (error) throw new Error(error.message);
  clearAIAssistantStatusCache();
  return data as AIGatewayAdminConfig;
}

export async function adminSetAIProviderSecret(
  providerId: AIProviderId,
  apiKey: string,
): Promise<{ providerId: string; hasKey: boolean; maskedHint?: string }> {
  const { data, error } = await supabase.rpc('admin_set_ai_provider_secret', {
    p_provider_id: providerId,
    p_api_key: apiKey,
  });
  if (error) throw new Error(error.message);
  clearAIAssistantStatusCache();
  return data as { providerId: string; hasKey: boolean; maskedHint?: string };
}

export async function adminTestAIProvider(
  providerId: AIProviderId,
  model?: string,
): Promise<{ ok: boolean; text?: string; error?: string; model?: string }> {
  const { data, error } = await supabase.functions.invoke('ai-assistant', {
    body: {
      action: 'test_provider',
      providerId,
      model: model?.trim() || undefined,
    },
  });
  if (error) {
    return { ok: false, error: error.message };
  }
  return (data as { ok: boolean; text?: string; error?: string; model?: string }) || { ok: false, error: 'unknown_error' };
}
