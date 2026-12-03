import { useState, useRef, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import {
  Bot,
  X,
  Send,
  Loader2,
  AlertCircle,
  CheckCircle,
  ChevronDown,
  Pencil,
  Trash2,
  ImagePlus,
} from 'lucide-react';
import { aiManager } from '@/services/ai';
import { buildAIContext } from '@/services/ai/context';
import { executeActionPlan } from '@/services/ai/actions';
import { refreshAIAssistantStatus } from '@/services/ai/providers';
import { exportGeneratedAIReports, prepareAIImageAttachment } from '@/services/ai/reportExport';
import { useApp } from '@/context/AppContext';
import { useAuth } from '@/context/AuthContext';
import { AI_PERMISSIONS, ACTION_LABELS } from '@/types/ai';
import type { AIResponse, AIActionPlan, AIImageAttachment } from '@/types/ai';

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  imagePreview?: string;
  plan?: AIActionPlan;
}

export function AIChat() {
  const { i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const { state, dispatch, readOnly, mandatoryUpdateLock } = useApp();
  const { user, can } = useAuth();

  const [isOpen, setIsOpen] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [attachedImage, setAttachedImage] = useState<AIImageAttachment | null>(null);
  const [draggingOver, setDraggingOver] = useState(false);
  const [loading, setLoading] = useState(false);
  const [pendingPlan, setPendingPlan] = useState<AIActionPlan | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    aiManager.clearHistory();
    setMessages([]);
    setPendingPlan(null);
    setAttachedImage(null);
    if (user?.id) {
      void refreshAIAssistantStatus(true);
    }
  }, [user?.id, user?.teamId]);

  const userRole = user?.role || 'employee';
  const allowedActions = AI_PERMISSIONS[userRole] || AI_PERMISSIONS.employee;

  useEffect(() => {
    if (isOpen) {
      inputRef.current?.focus();
    }
  }, [isOpen]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const attachFile = async (file: File) => {
    try {
      const prepared = await prepareAIImageAttachment(file);
      setAttachedImage(prepared);
    } catch (err) {
      const code = err instanceof Error ? err.message : '';
      if (code === 'IMAGE_TOO_LARGE') {
        toast.error(isRTL ? 'حجم الصورة كبير جدًا (الحد الأقصى 5 ميجابايت).' : 'Image too large (max 5MB).');
      } else {
        toast.error(isRTL ? 'اختر صورة PNG أو JPG أو WebP صالحة.' : 'Please select a valid PNG, JPG, or WebP image.');
      }
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) await attachFile(file);
  };

  const handlePaste = async (e: React.ClipboardEvent) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of Array.from(items)) {
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) {
          e.preventDefault();
          await attachFile(file);
          break;
        }
      }
    }
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDraggingOver(false);
    const file = e.dataTransfer?.files?.[0];
    if (file && file.type.startsWith('image/')) {
      await attachFile(file);
    }
  };

  const sendMessage = async (text?: string) => {
    const msg = (text || input).trim();
    const imageToSend = attachedImage;
    if ((!msg && !imageToSend) || loading) return;

    const displayPrompt = msg || (isRTL ? 'تحليل لقطة الشاشة المرفقة' : 'Analyze attached screenshot');
    setInput('');
    setAttachedImage(null);
    setMessages((prev) => [
      ...prev,
      { role: 'user', content: displayPrompt, imagePreview: imageToSend?.previewUrl },
    ]);
    setLoading(true);

    try {
      const context = buildAIContext(state.data, {
        can,
        branchId: state.data.activeBranchId,
        currentModule: state.ui.currentModule,
      });
      const response: AIResponse = await aiManager.sendMessage(
        displayPrompt,
        context,
        state.data,
        imageToSend || undefined,
      );

      if (response.type === 'plan' && response.plan) {
        const plan = response.plan;
        const forbidden = plan.actions.filter((a) => !allowedActions.includes(a.type));
        if (forbidden.length > 0) {
          const names = forbidden
            .map((a) => (isRTL ? ACTION_LABELS[a.type]?.ar : ACTION_LABELS[a.type]?.en) || a.type)
            .join('، ');
          setMessages((prev) => [
            ...prev,
            {
              role: 'assistant',
              content: isRTL
                ? `⚠️ ليس لديك صلاحية لتنفيذ: ${names}. يرجى التواصل مع المدير.`
                : `⚠️ You don't have permission for: ${names}. Please contact your manager.`,
            },
          ]);
          setLoading(false);
          return;
        }
        setPendingPlan(plan);
        setMessages((prev) => [
          ...prev,
          {
            role: 'assistant',
            content: isRTL ? plan.summaryAr || plan.summary : plan.summary,
            plan,
          },
        ]);
      } else if (response.type === 'error') {
        setMessages((prev) => [
          ...prev,
          {
            role: 'assistant',
            content: isRTL
              ? `⚠️ ${response.messageAr || response.message}`
              : `⚠️ ${response.message}`,
          },
        ]);
      } else {
        setMessages((prev) => [
          ...prev,
          {
            role: 'assistant',
            content: isRTL ? response.messageAr || response.message : response.message,
          },
        ]);
      }
    } catch (err) {
      const errMsg =
        err instanceof Error
          ? err.message
          : isRTL
            ? 'حدث خطأ. يرجى المحاولة مرة أخرى.'
            : 'An error occurred. Please try again.';
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: isRTL ? `⚠️ ${errMsg}` : `⚠️ ${errMsg}`,
        },
      ]);
    }
    setLoading(false);
  };

  const confirmPlan = async () => {
    if (!pendingPlan) return;

    const mutating = pendingPlan.actions.some(
      (a) => a.type !== 'NAVIGATE' && a.type !== 'GENERATE_REPORT',
    );
    if (mutating && (readOnly || mandatoryUpdateLock)) {
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: isRTL
            ? '⚠️ التطبيق في وضع القراءة فقط حاليًا ولا يمكن إضافة عمليات جديدة.'
            : '⚠️ Application is in read-only mode; write actions are disabled.',
        },
      ]);
      setPendingPlan(null);
      return;
    }

    const { results, navigate } = executeActionPlan(
      pendingPlan.actions,
      (action) => dispatch(action as never),
      state.data,
      can,
    );
    if (navigate) {
      dispatch({
        type: 'SET_MODULE',
        payload: navigate as
          | 'dashboard'
          | 'inventory'
          | 'sales'
          | 'purchases'
          | 'treasury'
          | 'reports'
          | 'hr'
          | 'settings'
          | 'support',
      });
    }

    const exportedCount = await exportGeneratedAIReports(results, state.data);
    if (exportedCount > 0) {
      toast.success(isRTL ? 'تم تصدير التقرير إلى ملف Excel بنجاح.' : 'Report exported to Excel.');
    }

    const lines = results.map((r, i) => `${r.success ? '✅' : '❌'} ${i + 1}. ${r.message}`).join('\n');
    const allOk = results.every((r) => r.success);
    setMessages((prev) => [
      ...prev,
      {
        role: 'assistant',
        content:
          (isRTL
            ? allOk
              ? 'تم تنفيذ كل الخطوات بنجاح:'
              : 'اكتمل التنفيذ مع بعض المشاكل:'
            : allOk
              ? 'All steps executed successfully:'
              : 'Completed with some issues:') +
          '\n' +
          lines,
      },
    ]);
    setPendingPlan(null);
  };

  const editPlan = () => {
    if (!pendingPlan) return;
    setInput(isRTL ? pendingPlan.summaryAr || pendingPlan.summary : pendingPlan.summary);
    setMessages((prev) => [
      ...prev,
      {
        role: 'assistant',
        content: isRTL
          ? '✏️ عدّل طلبك في مربع الكتابة ثم أرسله من جديد لأعيد التخطيط.'
          : '✏️ Edit your request in the input box then send it again to re-plan.',
      },
    ]);
    setPendingPlan(null);
    inputRef.current?.focus();
  };

  const deletePlan = () => {
    setMessages((prev) => [
      ...prev,
      {
        role: 'assistant',
        content: isRTL ? '🗑️ تم حذف الأمر ولم يتم تنفيذ أي شيء.' : '🗑️ Command deleted. Nothing was executed.',
      },
    ]);
    setPendingPlan(null);
  };

  const clearChat = () => {
    setMessages([]);
    aiManager.clearHistory();
    setPendingPlan(null);
    setAttachedImage(null);
  };

  if (!isOpen) {
    return (
      <button
        onClick={() => setIsOpen(true)}
        className="fixed bottom-6 left-6 z-50 w-14 h-14 rounded-full bg-gradient-to-br from-primary to-[#00355f] text-white shadow-2xl hover:shadow-primary/30 hover:scale-105 transition-all duration-300 flex items-center justify-center group"
        title={isRTL ? 'المساعد الذكي' : 'AI Assistant'}
      >
        <Bot size={28} className="group-hover:animate-pulse" />
      </button>
    );
  }

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setDraggingOver(true);
      }}
      onDragLeave={() => setDraggingOver(false)}
      onDrop={(e) => void handleDrop(e)}
      className={`fixed bottom-6 left-6 z-50 w-[395px] max-w-[calc(100vw-2rem)] bg-card rounded-2xl shadow-2xl border ${
        draggingOver ? 'border-primary ring-2 ring-primary/40' : 'border-border'
      } flex flex-col overflow-hidden transition-all duration-300 animate-in slide-in-from-bottom-4`}
    >
      {/* Header — Brand neutral: Bot icon + المساعد الذكي only */}
      <div className="bg-gradient-to-r from-primary to-[#00355f] text-primary-foreground px-4 py-3 flex items-center justify-between">
        <div className={`flex items-center gap-2 ${isRTL ? 'flex-row-reverse' : ''}`}>
          <Bot size={20} />
          <div>
            <h3 className="text-sm font-semibold">
              {isRTL ? 'المساعد الذكي' : 'AI Assistant'}
            </h3>
          </div>
        </div>
        <div className={`flex items-center gap-1 ${isRTL ? 'flex-row-reverse' : ''}`}>
          <button
            onClick={clearChat}
            className="p-1.5 rounded-lg hover:bg-white/20 transition-colors"
            aria-label={isRTL ? 'مسح المحادثة' : 'Clear chat'}
          >
            <ChevronDown size={16} />
          </button>
          <button
            onClick={() => setIsOpen(false)}
            className="p-1.5 rounded-lg hover:bg-white/20 transition-colors"
          >
            <X size={18} />
          </button>
        </div>
      </div>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto max-h-[400px] p-4 space-y-3">
        {messages.length === 0 && (
          <div className="text-center py-8 text-muted-foreground">
            <Bot size={40} className="mx-auto mb-3 opacity-30" />
            <p className="text-sm font-medium">
              {isRTL ? 'مرحباً! كيف يمكنني مساعدتك في Fatora؟' : 'Hello! How can I help you in Fatora?'}
            </p>
            <p className="text-xs mt-1">
              {isRTL
                ? 'يمكنك إضافة أصناف وفواتير، إنشاء تقارير، أو رفع لقطة شاشة لأي مشكلة'
                : 'Add items & invoices, generate reports, or upload a screenshot for help'}
            </p>
          </div>
        )}

        {messages.map((msg, idx) => (
          <div
            key={idx}
            className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'} ${isRTL ? 'flex-row-reverse' : ''}`}
          >
            <div
              className={`max-w-[85%] rounded-2xl px-4 py-2.5 text-sm ${
                msg.role === 'user'
                  ? 'bg-primary text-primary-foreground rounded-br-md'
                  : 'bg-muted text-foreground rounded-bl-md'
              }`}
            >
              {msg.imagePreview && (
                <img
                  src={msg.imagePreview}
                  alt="screenshot"
                  className="mb-2 max-h-40 rounded-lg border border-white/20 object-contain"
                />
              )}
              <p className="whitespace-pre-wrap">{msg.content}</p>

              {msg.plan && (
                <ol className={`mt-3 pt-2 border-t border-border/50 space-y-1.5 ${isRTL ? 'text-right' : 'text-left'}`}>
                  {msg.plan.actions.map((a, i) => (
                    <li key={i} className="flex items-start gap-2 text-xs">
                      <span className="flex-shrink-0 w-5 h-5 rounded-full bg-primary/15 text-primary flex items-center justify-center font-semibold">
                        {i + 1}
                      </span>
                      <span className="flex-1">
                        <span className="font-medium">
                          {(isRTL ? ACTION_LABELS[a.type]?.ar : ACTION_LABELS[a.type]?.en) || a.type}:{' '}
                        </span>
                        {isRTL ? a.messageAr || a.message : a.message}
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </div>
        ))}

        {loading && (
          <div className="flex justify-start">
            <div className="bg-muted rounded-2xl rounded-bl-md px-4 py-3">
              <Loader2 size={18} className="animate-spin text-primary" />
            </div>
          </div>
        )}

        {/* Plan Confirmation */}
        {pendingPlan && (
          <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-xl p-3">
            <div className={`flex items-start gap-2 ${isRTL ? 'flex-row-reverse' : ''}`}>
              <AlertCircle size={18} className="text-amber-500 mt-0.5 flex-shrink-0" />
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-amber-800 dark:text-amber-200">
                  {isRTL ? 'مراجعة قبل التنفيذ' : 'Review before executing'}
                </p>
                <p className="text-xs text-amber-700 dark:text-amber-300 mt-1">
                  {isRTL
                    ? `سيتم تنفيذ ${pendingPlan.actions.length} خطوة. اختر الإجراء:`
                    : `${pendingPlan.actions.length} step(s) will be executed. Choose an action:`}
                </p>
                <div className={`flex flex-wrap gap-2 mt-2 ${isRTL ? 'flex-row-reverse' : ''}`}>
                  <button
                    onClick={() => void confirmPlan()}
                    className="flex items-center gap-1 px-3 py-1.5 bg-green-600 text-white rounded-lg text-xs font-medium hover:bg-green-700 transition-colors"
                  >
                    <CheckCircle size={14} />
                    {isRTL ? 'قبول' : 'Accept'}
                  </button>
                  <button
                    onClick={editPlan}
                    className="flex items-center gap-1 px-3 py-1.5 bg-blue-600 text-white rounded-lg text-xs font-medium hover:bg-blue-700 transition-colors"
                  >
                    <Pencil size={14} />
                    {isRTL ? 'تعديل' : 'Edit'}
                  </button>
                  <button
                    onClick={deletePlan}
                    className="flex items-center gap-1 px-3 py-1.5 bg-red-600 text-white rounded-lg text-xs font-medium hover:bg-red-700 transition-colors"
                  >
                    <Trash2 size={14} />
                    {isRTL ? 'حذف' : 'Delete'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Input & Image Preview */}
      <div className="p-3 border-t border-border space-y-2">
        {attachedImage?.previewUrl && (
          <div className="flex items-center justify-between gap-2 p-2 rounded-xl bg-muted/40 border border-border">
            <div className="flex items-center gap-2 min-w-0">
              <img
                src={attachedImage.previewUrl}
                alt="attachment"
                className="w-10 h-10 rounded-lg object-cover border border-border"
              />
              <span className="text-xs text-foreground truncate">
                {attachedImage.name || (isRTL ? 'لقطة شاشة مرفقة' : 'Attached screenshot')}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setAttachedImage(null)}
              className="p-1 rounded-lg hover:bg-accent text-muted-foreground"
              aria-label={isRTL ? 'إزالة الصورة' : 'Remove image'}
            >
              <X size={14} />
            </button>
          </div>
        )}

        <div className={`flex gap-2 ${isRTL ? 'flex-row-reverse' : ''}`}>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={(e) => void handleFileChange(e)}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={loading}
            title={isRTL ? 'رفع صورة أو لقطة شاشة' : 'Upload image or screenshot'}
            className="p-2.5 border border-border bg-muted/40 text-foreground rounded-xl hover:bg-accent disabled:opacity-50 transition-colors flex items-center justify-center"
          >
            <ImagePlus size={18} />
          </button>
          <input
            ref={inputRef}
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onPaste={(e) => void handlePaste(e)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void sendMessage();
            }}
            placeholder={isRTL ? 'اسأل، اطلب إجراءً، أو الصق صورة...' : 'Ask, command, or paste screenshot...'}
            className="flex-1 px-4 py-2.5 bg-muted/50 border border-border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent"
            disabled={loading}
          />
          <button
            onClick={() => void sendMessage()}
            disabled={loading || (!input.trim() && !attachedImage)}
            className="p-2.5 bg-primary text-primary-foreground rounded-xl hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed transition-colors flex items-center justify-center"
          >
            <Send size={18} />
          </button>
        </div>
        <p className="text-[10px] text-muted-foreground text-center">
          {isRTL
            ? 'يمكنك طلب إضافة صنف، فاتورة، تقرير Excel، أو إرفاق لقطة شاشة'
            : 'Request items, invoices, Excel reports, or attach a screenshot'}
        </p>
      </div>
    </div>
  );
}
