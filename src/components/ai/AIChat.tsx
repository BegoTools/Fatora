import { useState, useRef, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import {
  Bot,
  X,
  Send,
  Loader2,
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  Pencil,
  Trash2,
  Paperclip,
  FileText,
  FileSpreadsheet,
  File as FileIcon,
} from 'lucide-react';
import { getOpenModalCount } from '@/components/ui/modalStack';
import { Button } from '@/components/ui/button';
import { aiManager } from '@/services/ai';
import { buildAIContext } from '@/services/ai/context';
import { executeActionPlan } from '@/services/ai/actions';
import { refreshAIAssistantStatus } from '@/services/ai/providers';
import { exportGeneratedAIReports } from '@/services/ai/reportExport';
import {
  formatFileSize,
  MAX_AI_ATTACHMENTS,
  prepareAIFileAttachment,
} from '@/services/ai/fileAttachments';
import { useApp } from '@/context/AppContext';
import { useAuth } from '@/context/AuthContext';
import { AI_PERMISSIONS, ACTION_LABELS } from '@/types/ai';
import type { AIResponse, AIActionPlan, AIFileAttachment } from '@/types/ai';

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  attachments?: Array<{
    name: string;
    kind: AIFileAttachment['kind'];
    previewUrl?: string;
    metaLabel?: string;
  }>;
  plan?: AIActionPlan;
}

function renderFileBadgeIcon(kind: AIFileAttachment['kind']) {
  if (kind === 'spreadsheet') return <FileSpreadsheet size={15} className="shrink-0 text-emerald-500" />;
  if (kind === 'pdf' || kind === 'document' || kind === 'text') return <FileText size={15} className="shrink-0 text-sky-500" />;
  return <FileIcon size={15} className="shrink-0 text-amber-500" />;
}

export function AIChat() {
  const { i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const { state, dispatch, readOnly, mandatoryUpdateLock } = useApp();
  const { user, can } = useAuth();

  const [isOpen, setIsOpen] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [attachments, setAttachments] = useState<AIFileAttachment[]>([]);
  const [preparingFiles, setPreparingFiles] = useState(false);
  const [draggingOver, setDraggingOver] = useState(false);
  const [loading, setLoading] = useState(false);
  const [pendingPlan, setPendingPlan] = useState<AIActionPlan | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const fabRef = useRef<HTMLButtonElement>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    aiManager.clearHistory();
    setMessages([]);
    setPendingPlan(null);
    setAttachments([]);
    if (user?.id) {
      void refreshAIAssistantStatus(true);
    }
  }, [user?.id, user?.teamId]);

  const userRole = user?.role || 'employee';
  const allowedActions = AI_PERMISSIONS[userRole] || AI_PERMISSIONS.employee;

  useEffect(() => {
    if (isOpen) {
      wasOpenRef.current = true;
      inputRef.current?.focus();
    } else if (wasOpenRef.current) {
      wasOpenRef.current = false;
      requestAnimationFrame(() => fabRef.current?.focus());
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (getOpenModalCount() > 0) return;
      e.preventDefault();
      setIsOpen(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const attachFiles = async (incoming: FileList | File[]) => {
    const list = Array.from(incoming || []);
    if (list.length === 0) return;

    const remainingSlots = MAX_AI_ATTACHMENTS - attachments.length;
    if (remainingSlots <= 0) {
      toast.warning(
        isRTL
          ? `الحد الأقصى ${MAX_AI_ATTACHMENTS} ملفات في الرسالة الواحدة.`
          : `Maximum ${MAX_AI_ATTACHMENTS} files per message.`,
      );
      return;
    }

    setPreparingFiles(true);
    try {
      const next: AIFileAttachment[] = [];
      for (const file of list.slice(0, remainingSlots)) {
        try {
          const prepared = await prepareAIFileAttachment(file);
          next.push(prepared);
        } catch (err) {
          const code = err instanceof Error ? err.message : '';
          if (code === 'FILE_TOO_LARGE' || code === 'IMAGE_TOO_LARGE') {
            toast.error(
              isRTL
                ? `حجم الملف "${file.name}" كبير جدًا (الحد الأقصى 15 ميجابايت).`
                : `File "${file.name}" is too large (max 15MB).`,
            );
          } else if (code === 'EMPTY_FILE') {
            toast.error(isRTL ? `الملف "${file.name}" فارغ.` : `File "${file.name}" is empty.`);
          } else {
            toast.error(
              isRTL
                ? `تعذّر قراءة الملف "${file.name}".`
                : `Could not read file "${file.name}".`,
            );
          }
        }
      }
      if (next.length > 0) {
        setAttachments((prev) => [...prev, ...next].slice(0, MAX_AI_ATTACHMENTS));
      }
    } finally {
      setPreparingFiles(false);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (files.length > 0) await attachFiles(files);
  };

  const handlePaste = async (e: React.ClipboardEvent) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      await attachFiles(files);
    }
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDraggingOver(false);
    const files = e.dataTransfer?.files ? Array.from(e.dataTransfer.files) : [];
    if (files.length > 0) {
      await attachFiles(files);
    }
  };

  const removeAttachment = (id: string) => {
    setAttachments((prev) => prev.filter((a) => a.id !== id));
  };

  const sendMessage = async (text?: string) => {
    const msg = (text || input).trim();
    const filesToSend = attachments;
    if ((!msg && filesToSend.length === 0) || loading || preparingFiles) return;

    const displayPrompt =
      msg ||
      (isRTL
        ? `تحليل الملفات المرفقة (${filesToSend.map((f) => f.name).join('، ')})`
        : `Analyze attached file(s): ${filesToSend.map((f) => f.name).join(', ')}`);

    setInput('');
    setAttachments([]);
    setMessages((prev) => [
      ...prev,
      {
        role: 'user',
        content: displayPrompt,
        attachments: filesToSend.map((f) => ({
          name: f.name,
          kind: f.kind,
          previewUrl: f.image?.previewUrl,
          metaLabel: f.metaLabel || formatFileSize(f.sizeBytes),
        })),
      },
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
        filesToSend.length > 0 ? filesToSend : undefined,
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
    setAttachments([]);
  };

  if (!isOpen) {
    return (
      <button
        ref={fabRef}
        type="button"
        data-testid="ai-chat-fab"
        onClick={() => setIsOpen(true)}
        className="fixed bottom-3 end-3 z-40 w-11 h-11 rounded-full bg-primary text-primary-foreground shadow-lg hover:shadow-xl hover:scale-105 transition-all duration-200 flex items-center justify-center group"
        title={isRTL ? 'المساعد الذكي' : 'AI Assistant'}
        aria-label={isRTL ? 'المساعد الذكي' : 'AI Assistant'}
      >
        <Bot size={21} className="group-hover:animate-pulse" />
      </button>
    );
  }

  return (
    <div
      role="region"
      aria-label={isRTL ? 'المساعد الذكي' : 'AI Assistant'}
      onDragOver={(e) => {
        e.preventDefault();
        setDraggingOver(true);
      }}
      onDragLeave={() => setDraggingOver(false)}
      onDrop={(e) => void handleDrop(e)}
      className={`fixed bottom-4 end-4 z-50 w-[405px] max-w-[calc(100vw-2rem)] bg-card rounded-2xl shadow-2xl border ${
        draggingOver ? 'border-primary ring-2 ring-primary/40' : 'border-border'
      } flex flex-col overflow-hidden transition-all duration-200 animate-in slide-in-from-bottom-4`}
    >
      {/* Header */}
      <div className="bg-primary text-primary-foreground px-4 py-3 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Bot size={20} />
          <h3 className="text-sm font-semibold">
            {isRTL ? 'المساعد الذكي' : 'AI Assistant'}
          </h3>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={clearChat}
            className="p-1.5 rounded-lg hover:bg-white/15 transition-colors"
            aria-label={isRTL ? 'مسح المحادثة' : 'Clear chat'}
          >
            <ChevronDown size={16} />
          </button>
          <button
            type="button"
            aria-label={isRTL ? 'إغلاق' : 'Close'}
            onClick={() => setIsOpen(false)}
            className="p-1.5 rounded-lg hover:bg-white/15 transition-colors"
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
                ? 'ارفع أي ملف (PDF، Excel، Word، صور، أو ملفات نصية) لتحليله أو تنفيذ أوامر منه'
                : 'Attach any file (PDF, Excel, Word, images, or text) to analyze or import'}
            </p>
          </div>
        )}

        {messages.map((msg, idx) => (
          <div
            key={idx}
            className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
          >
            <div
              className={`max-w-[85%] rounded-2xl px-4 py-2.5 text-sm ${
                msg.role === 'user'
                  ? 'bg-primary text-primary-foreground rounded-ee-md'
                  : 'bg-surface-container-low border border-border/60 text-foreground rounded-es-md'
              }`}
            >
              {msg.attachments && msg.attachments.length > 0 && (
                <div className="mb-2 space-y-1.5">
                  {msg.attachments.map((att, aIdx) =>
                    att.previewUrl ? (
                      <img
                        key={aIdx}
                        src={att.previewUrl}
                        alt={att.name}
                        className="max-h-40 rounded-lg border border-border/40 object-contain"
                      />
                    ) : (
                      <div
                        key={aIdx}
                        className="flex items-center gap-2 rounded-lg bg-black/10 dark:bg-white/10 px-2.5 py-1.5 text-xs"
                      >
                        {renderFileBadgeIcon(att.kind)}
                        <span className="truncate font-medium">{att.name}</span>
                        {att.metaLabel && <span className="opacity-75 text-[10px] shrink-0">({att.metaLabel})</span>}
                      </div>
                    ),
                  )}
                </div>
              )}
              <p className="whitespace-pre-wrap">{msg.content}</p>

              {msg.plan && (
                <ol className="mt-3 pt-2 border-t border-border/50 space-y-1.5 text-start">
                  {msg.plan.actions.map((a, i) => (
                    <li key={i} className="flex items-start gap-2 text-xs">
                      <span className="shrink-0 w-5 h-5 rounded-full bg-primary/15 text-primary flex items-center justify-center font-semibold">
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
            <div className="bg-surface-container-low border border-border/60 rounded-2xl rounded-es-md px-4 py-3">
              <Loader2 size={18} className="animate-spin text-primary" />
            </div>
          </div>
        )}

        {/* Plan Confirmation */}
        {pendingPlan && (
          <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-3">
            <div className="flex items-start gap-2">
              <AlertCircle size={18} className="text-amber-600 dark:text-amber-400 mt-0.5 shrink-0" />
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-amber-800 dark:text-amber-200">
                  {isRTL ? 'مراجعة قبل التنفيذ' : 'Review before executing'}
                </p>
                <p className="text-xs text-amber-700 dark:text-amber-300 mt-1">
                  {isRTL
                    ? `سيتم تنفيذ ${pendingPlan.actions.length} خطوة. اختر الإجراء:`
                    : `${pendingPlan.actions.length} step(s) will be executed. Choose an action:`}
                </p>
                <div className="flex flex-wrap gap-2 mt-2">
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => void confirmPlan()}
                    className="h-7 px-2.5 text-xs bg-emerald-600 hover:bg-emerald-700 text-white gap-1"
                  >
                    <CheckCircle2 size={13} />
                    <span>{isRTL ? 'قبول' : 'Accept'}</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    onClick={editPlan}
                    className="h-7 px-2.5 text-xs gap-1"
                  >
                    <Pencil size={13} />
                    <span>{isRTL ? 'تعديل' : 'Edit'}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    onClick={deletePlan}
                    className="h-7 px-2.5 text-xs gap-1"
                  >
                    <Trash2 size={13} />
                    <span>{isRTL ? 'حذف' : 'Delete'}</span>
                  </Button>
                </div>
              </div>
            </div>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Input & File Attachments Preview */}
      <div className="p-3 border-t border-border space-y-2">
        {attachments.length > 0 && (
          <div className="space-y-1.5 max-h-28 overflow-y-auto">
            {attachments.map((att) => (
              <div
                key={att.id}
                className="flex items-center justify-between gap-2 p-2 rounded-xl bg-surface-container-low border border-border"
              >
                <div className="flex items-center gap-2 min-w-0">
                  {att.image?.previewUrl ? (
                    <img
                      src={att.image.previewUrl}
                      alt={att.name}
                      className="w-9 h-9 rounded-lg object-cover border border-border shrink-0"
                    />
                  ) : (
                    <div className="w-9 h-9 rounded-lg bg-card border border-border flex items-center justify-center shrink-0">
                      {renderFileBadgeIcon(att.kind)}
                    </div>
                  )}
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-foreground truncate">{att.name}</p>
                    <p className="text-[10px] text-muted-foreground truncate">
                      {att.metaLabel || formatFileSize(att.sizeBytes)}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => removeAttachment(att.id)}
                  className="p-1 rounded-lg hover:bg-surface-container text-muted-foreground shrink-0"
                  aria-label={isRTL ? 'إزالة الملف' : 'Remove file'}
                >
                  <X size={14} />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="flex gap-2">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            onChange={(e) => void handleFileChange(e)}
            className="hidden"
          />
          <Button
            type="button"
            variant="outline"
            size="icon"
            onClick={() => fileInputRef.current?.click()}
            disabled={loading || preparingFiles}
            title={isRTL ? 'إرفاق أي ملف (PDF, Excel, Word, صورة...)' : 'Attach any file (PDF, Excel, Word, image...)'}
            aria-label={isRTL ? 'إرفاق ملف' : 'Attach file'}
          >
            {preparingFiles ? <Loader2 size={18} className="animate-spin" /> : <Paperclip size={18} />}
          </Button>
          <input
            ref={inputRef}
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onPaste={(e) => void handlePaste(e)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void sendMessage();
            }}
            placeholder={isRTL ? 'اسأل، اطلب إجراءً، أو اسحب أي ملف...' : 'Ask, command, or drop any file...'}
            className="flex-1 px-3.5 py-2 bg-surface-container-low border border-border rounded-xl text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
            disabled={loading}
          />
          <Button
            type="button"
            size="icon"
            aria-label={isRTL ? 'إرسال الرسالة' : 'Send message'}
            onClick={() => void sendMessage()}
            disabled={loading || preparingFiles || (!input.trim() && attachments.length === 0)}
          >
            <Send size={18} />
          </Button>
        </div>
        <p className="text-[10px] text-muted-foreground text-center">
          {isRTL
            ? 'يدعم إرفاق PDF وExcel وCSV وWord والصور والملفات النصية أو أي ملف'
            : 'Supports PDF, Excel, CSV, Word, images, text files, or any file'}
        </p>
      </div>
    </div>
  );
}
