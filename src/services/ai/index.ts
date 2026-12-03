import type { AIProvider, AppState } from '@/types';
import { getDefaultState } from '@/db';
import { GatewayAIProvider } from './providers';
import { buildFatoraSystemPrompt } from './knowledge';
import { PERMISSION_MODULES, normalizePermissions } from '@/types/permissions';
import type { RolePermissions } from '@/types/permissions';
import type { AIResponse, AIAction, AIImageAttachment, AIFileAttachment } from '@/types/ai';
import { formatAttachmentsForPrompt } from './fileAttachments';
import { parseLocally, handleOfflineQuery } from './localParser';

export type AssistantType =
  | 'general'
  | 'inventory'
  | 'sales'
  | 'purchases'
  | 'customers'
  | 'reports'
  | 'treasury';

const ACTION_SYSTEM_PROMPT = `
You are the AI Assistant for **Fatora (فاتورة)**, a professional retail and inventory ERP system.
You can answer questions, analyze screenshots AND uploaded files (PDF, Excel/CSV, Word DOCX, text/JSON, or any file), generate reports, AND perform safe creation actions in Fatora on the user's behalf.

${buildFatoraSystemPrompt()}

## CRITICAL FORMAT RULES (MUST FOLLOW):
- You MUST respond with ONLY a single valid JSON object.
- Do NOT use markdown code blocks (no \`\`\` fences, no \`\`\`json).
- Do NOT add any explanation, greeting, or text before or after the JSON.
- Output the raw JSON object only and nothing else.
- Always respond in the SAME language as the user's message (Arabic user => Arabic messages).

## Response Types:
1. QUESTION (info/advice/screenshot diagnosis only, no changes needed):
   {"type":"question","message":"English answer","messageAr":"إجابة بالعربية"}

2. PLAN (the user asked you to DO something — ALWAYS use this for any create/add/report/navigate request).
   A plan contains one OR MORE ordered steps that will be executed together after the user approves:
   {"type":"plan","summary":"Short English summary","summaryAr":"ملخص قصير بالعربية","actions":[
     {"type":"ACTION_TYPE","data":{...},"message":"Step description EN","messageAr":"وصف الخطوة بالعربية"}
   ]}

3. ERROR (cannot do it or violates security policy):
   {"type":"error","message":"...","messageAr":"..."}

## IMPORTANT BEHAVIOR:
- When the user describes a purchase (e.g. "اشتريت 50 تليفون سعر الشراء 10 وسعر البيع 12"), create a single CREATE_PURCHASE action. Fatora AUTOMATICALLY creates missing items AND increases stock.
- When the user describes a sale, use CREATE_SALE.
- When the user asks to create/add a product/item, use ADD_ITEM (include categoryName if mentioned).
- When the user asks to generate or export a report (sales, purchases, inventory, customer_debts, profit_summary), use GENERATE_REPORT so Fatora computes live numbers and exports Excel!
- NEVER propose modifying or deleting existing records or changing system settings.
- Break compound requests into ordered steps inside "actions".

## Available Actions (ACTION_TYPE + data fields):
- CREATE_PURCHASE: { supplierName?, supplierId?, paid?, discount?, shippingCost?, notes?, items: [ { name, nameAr?, unit?, quantity, purchasePrice, salePrice? } ] }
- CREATE_SALE: { customerName?, customerId?, paid?, discount?, paymentMethod? (cash/card/installment/wallet/credit), notes?, items: [ { name, quantity, unitPrice? } ] }
- ADD_ITEM: { name, nameAr, barcode?, categoryId?, categoryName?, unit, purchasePrice, salePrice, wholesalePrice?, stockQuantity?, minStockLevel? }
- ADD_SUPPLIER: { name, nameAr?, phone?, email?, address? }
- ADD_CUSTOMER: { name, nameAr?, phone?, email?, address?, creditLimit? }
- ADD_TRANSACTION: { accountId?, type (income/expense), amount, description, category? }
- ADD_EMPLOYEE: { name, nameAr?, phone?, jobTitle?, department?, salary?, commissionRate? }
- GENERATE_REPORT: { reportType (sales/purchases/inventory/customer_debts/profit_summary), from? (YYYY-MM-DD), to? (YYYY-MM-DD), exportExcel? (boolean) }
- NAVIGATE: { module (dashboard/inventory/sales/customers/returns/exchange/purchases/expenses/treasury/reports/hr/settings/support) }

## Example (Arabic item request):
User: أضف صنف شاي ليبتون سعر الشراء 40 وسعر البيع 55 كمية 20
Response:
{"type":"plan","summary":"Add new item Lipton Tea","summaryAr":"إضافة صنف شاي ليبتون للمخزون","actions":[{"type":"ADD_ITEM","data":{"name":"شاي ليبتون","nameAr":"شاي ليبتون","unit":"piece","purchasePrice":40,"salePrice":55,"stockQuantity":20},"message":"Add item Lipton Tea","messageAr":"إضافة صنف شاي ليبتون بسعر بيع 55 وكمية 20"}]}
`;

export class AIAssistantManager {
  private provider: AIProvider;
  private conversationHistory: { role: 'user' | 'assistant'; content: string }[] = [];
  private assistantType: AssistantType = 'general';

  constructor(provider?: AIProvider) {
    this.provider = provider || new GatewayAIProvider();
  }

  setProvider(provider: AIProvider): void {
    this.provider = provider;
    this.conversationHistory = [];
  }

  getProviderName(): string {
    return this.provider.name;
  }

  setAssistantType(type: AssistantType): void {
    this.assistantType = type;
  }

  private getSystemContext(): string {
    const contexts: Record<AssistantType, string> = {
      general: 'أنت المساعد الذكي لنظام Fatora (فاتورة) لإدارة المخازن والمبيعات والحسابات. ساعد المستخدم بدقة واحترام.',
      inventory: 'أنت خبير في إدارة المخزون في نظام Fatora: تتبع المخزون والأصناف، التنبيه عند النفاد، وتنظيم التصنيفات والوحدات.',
      sales: 'أنت خبير في المبيعات ونقاط البيع في نظام Fatora: الفواتير، الدفع، العملاء، والتحصيل.',
      purchases: 'أنت خبير في المشتريات والموردين في نظام Fatora: أوامر الشراء، الموردين، وتكاليف الشراء.',
      customers: 'أنت خبير في علاقات العملاء في نظام Fatora: كشف الحساب، الأرصدة، والولاء.',
      reports: 'أنت خبير في التقارير والتحليلات في نظام Fatora: توليد التقارير المالية والمخزنية وتصدير Excel.',
      treasury: 'أنت خبير في الخزينة والحسابات في نظام Fatora: الحركات المالية، الجرد، والورديات.',
    };
    return contexts[this.assistantType] || contexts.general;
  }

  async sendMessage(
    message: string,
    contextData?: string,
    state?: AppState,
    attachmentOrImage?: AIImageAttachment | AIFileAttachment | AIFileAttachment[],
  ): Promise<AIResponse> {
    const currentState: AppState = state || getDefaultState();

    const fileList: AIFileAttachment[] = Array.isArray(attachmentOrImage)
      ? attachmentOrImage
      : attachmentOrImage && 'kind' in attachmentOrImage
        ? [attachmentOrImage]
        : [];
    const legacyImage: AIImageAttachment | undefined =
      attachmentOrImage && !Array.isArray(attachmentOrImage) && !('kind' in attachmentOrImage)
        ? attachmentOrImage
        : undefined;

    const { textBlock: filesTextBlock, primaryImage } = formatAttachmentsForPrompt(fileList);
    const effectiveImage = primaryImage || legacyImage;
    const hasAttachments = fileList.length > 0 || Boolean(effectiveImage);

    if (!this.provider.isAvailable() && !hasAttachments) {
      const localResult = parseLocally(message, currentState);
      if (localResult) {
        localResult.messageAr = `⚠️ [وضع محلي - بدون اتصال]: ${localResult.messageAr}`;
        localResult.message = `⚠️ [Local Mode - Offline]: ${localResult.message}`;
        return this.normalizeLocal(localResult);
      }
      return handleOfflineQuery(message, currentState);
    }

    try {
      const basePrompt =
        message.trim() ||
        (fileList.length > 0
          ? `حلل الملفات المرفقة (${fileList.map((f) => f.name).join('، ')}) ولخّص محتواها أو استخرج منها البيانات المطلوبة.`
          : effectiveImage
            ? 'حلل هذه الصورة من برنامج Fatora وساعدني في حل المشكلة الظاهرة.'
            : '');

      const historySummary =
        fileList.length > 0
          ? `${basePrompt} [مرفقات: ${fileList.map((f) => f.name).join(', ')}]`
          : basePrompt;
      this.conversationHistory.push({ role: 'user', content: historySummary });

      const userPromptText = filesTextBlock
        ? `${basePrompt}\n\n## Attached Files Content:\n${filesTextBlock}`
        : basePrompt;

      const systemContext = this.getSystemContext();
      const fullContext = `
        ${ACTION_SYSTEM_PROMPT}

        ${systemContext}

        ## Current System Data:
        ${contextData || 'No additional data available'}

        ## Conversation History:
        ${this.conversationHistory.slice(-10).map((msg) =>
          `${msg.role === 'user' ? 'User' : 'Assistant'}: ${msg.content}`,
        ).join('\n')}

        User's new message: ${userPromptText}
      `;

      const response = await this.provider.generateResponse(
        userPromptText,
        fullContext,
        effectiveImage ? { base64: effectiveImage.base64, mimeType: effectiveImage.mimeType } : undefined,
      );

      this.conversationHistory.push({ role: 'assistant', content: response });
      return this.parseResponse(response);
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      if (errMsg === 'ai_rate_limited') {
        return {
          type: 'error',
          message: 'Hourly or daily AI usage limit reached. Please try again later.',
          messageAr: 'تم الوصول إلى الحد الأقصى لاستخدام المساعد الذكي حاليًا. يرجى المحاولة لاحقًا.',
        };
      }
      console.warn('AI gateway error, falling back to local parser:', error);
      if (!hasAttachments) {
        const localResult = parseLocally(message, currentState);
        if (localResult) {
          localResult.messageAr = `⚠️ [وضع محلي]: ${localResult.messageAr}`;
          localResult.message = `⚠️ [Local Mode]: ${localResult.message}`;
          return this.normalizeLocal(localResult);
        }
        return handleOfflineQuery(message, currentState);
      }
      return {
        type: 'error',
        message: 'Could not analyze the attached file(s) right now. Please try again shortly.',
        messageAr: 'تعذر تحليل الملفات المرفقة حاليًا. يرجى المحاولة مرة أخرى بعد قليل.',
      };
    }
  }

  async analyzeInvoiceTemplate(fileBase64: string, mimeType: string): Promise<string> {
    if (this.provider instanceof GatewayAIProvider) {
      return this.provider.analyzeInvoiceTemplate(fileBase64, mimeType);
    }
    return new GatewayAIProvider().analyzeInvoiceTemplate(fileBase64, mimeType);
  }

  private normalizeLocal(res: AIResponse): AIResponse {
    if (res.type === 'action' && res.action) {
      return {
        type: 'plan',
        message: res.message,
        messageAr: res.messageAr,
        action: res.action,
        plan: {
          summary: res.action.message || res.message || '',
          summaryAr: res.action.messageAr || res.messageAr || '',
          actions: [res.action],
        },
      };
    }
    return res;
  }

  private parseResponse(response: string): AIResponse {
    try {
      const jsonStr = this.extractJson(response);
      if (jsonStr) {
        const parsed = JSON.parse(jsonStr);
        if (parsed.type === 'plan' && Array.isArray(parsed.actions)) {
          const actions = (parsed.actions as AIAction[]).filter((a) => (a?.type as string) !== 'UPDATE_ITEM');
          if (actions.length === 0) {
            return {
              type: 'error',
              message: 'Modifying existing records via AI is not permitted.',
              messageAr: 'تعديل السجلات الموجودة غير متاح عبر المساعد الذكي حفاظًا على أمان البيانات.',
            };
          }
          return {
            type: 'plan',
            message: parsed.summary || parsed.message || '',
            messageAr: parsed.summaryAr || parsed.messageAr || '',
            plan: {
              summary: parsed.summary || parsed.message || '',
              summaryAr: parsed.summaryAr || parsed.messageAr || '',
              actions,
            },
          };
        }
        if (parsed.type === 'action' && parsed.action) {
          const action = parsed.action as AIAction;
          if ((action.type as string) === 'UPDATE_ITEM') {
            return {
              type: 'error',
              message: 'Modifying existing records via AI is not permitted.',
              messageAr: 'تعديل السجلات الموجودة غير متاح عبر المساعد الذكي حفاظًا على أمان البيانات.',
            };
          }
          return {
            type: 'plan',
            message: action.message || parsed.message || '',
            messageAr: action.messageAr || parsed.messageAr || '',
            action,
            plan: {
              summary: action.message || '',
              summaryAr: action.messageAr || '',
              actions: [action],
            },
          };
        }
        if (parsed.type === 'error') {
          return { type: 'error', message: parsed.message || '', messageAr: parsed.messageAr || '' };
        }
        if (parsed.type === 'question') {
          return { type: 'question', message: parsed.message || response, messageAr: parsed.messageAr || response };
        }
      }
    } catch {
      // Not JSON - treat as regular question response
    }
    return { type: 'question', message: response, messageAr: response };
  }

  private extractJson(text: string): string | null {
    let s = text.trim();
    s = s.replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
    const first = s.indexOf('{');
    const last = s.lastIndexOf('}');
    if (first !== -1 && last > first) {
      return s.substring(first, last + 1);
    }
    return null;
  }

  async suggestRolePermissions(roleName: string, description: string): Promise<RolePermissions> {
    if (!this.provider.isAvailable()) return normalizePermissions({});
    const modules = PERMISSION_MODULES.join(', ');
    const prompt =
      `You are designing an access-control matrix for Fatora ERP. ` +
      `For a role named "${roleName}"${description ? ` (${description})` : ''}, decide which modules it should access and which actions. ` +
      `Respond with ONLY a JSON object. Each key is one of these modules: ${modules}. ` +
      `Each value is an object with boolean fields: view, create, edit, delete. ` +
      `Set "view": true for every module the role should see. Output JSON only, no explanation.`;
    try {
      const raw = await this.provider.generateResponse(prompt, 'You are a permissions designer. Output a JSON object only, no markdown.');
      const jsonStr = this.extractJson(raw);
      if (!jsonStr) return normalizePermissions({});
      return normalizePermissions(JSON.parse(jsonStr));
    } catch (err) {
      console.warn('suggestRolePermissions failed:', err);
      return normalizePermissions({});
    }
  }

  clearHistory(): void {
    this.conversationHistory = [];
  }

  isAvailable(): boolean {
    return this.provider.isAvailable();
  }
}

export const aiManager = new AIAssistantManager();
