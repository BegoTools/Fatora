import { useState, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Bot, Send, Loader2, X, CheckCircle2, Pencil, Trash2, Paperclip, FileText, FileSpreadsheet, File as FileIcon } from 'lucide-react';
import { aiManager } from '@/services/ai';
import { buildAIContext } from '@/services/ai/context';
import { executeActionPlan } from '@/services/ai/actions';
import { exportGeneratedAIReports } from '@/services/ai/reportExport';
import { formatFileSize, MAX_AI_ATTACHMENTS, prepareAIFileAttachment } from '@/services/ai/fileAttachments';
import { useApp } from '@/context/AppContext';
import { useAuth } from '@/context/AuthContext';
import { AI_PERMISSIONS, ACTION_LABELS } from '@/types/ai';
import type { AIActionPlan, AIFileAttachment } from '@/types/ai';
import { Button } from '@/components/ui/button';

interface PageAIInputProps {
  contextType?: string;
}

export function PageAIInput({ contextType }: PageAIInputProps) {
  const { i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const { state, dispatch, readOnly, mandatoryUpdateLock } = useApp();
  const { user, can } = useAuth();

  const [input, setInput] = useState('');
  const [attachments, setAttachments] = useState<AIFileAttachment[]>([]);
  const [preparingFiles, setPreparingFiles] = useState(false);
  const [loading, setLoading] = useState(false);
  const [response, setResponse] = useState<{ text: string } | null>(null);
  const [pendingPlan, setPendingPlan] = useState<AIActionPlan | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const userRole = user?.role || 'employee';
  const allowedActions = AI_PERMISSIONS[userRole] || AI_PERMISSIONS.employee;

  const handleFilesSelected = async (files: File[]) => {
    if (files.length === 0) return;
    const remaining = MAX_AI_ATTACHMENTS - attachments.length;
    if (remaining <= 0) {
      toast.warning(isRTL ? `الحد الأقصى ${MAX_AI_ATTACHMENTS} ملفات.` : `Max ${MAX_AI_ATTACHMENTS} files.`);
      return;
    }
    setPreparingFiles(true);
    try {
      const next: AIFileAttachment[] = [];
      for (const file of files.slice(0, remaining)) {
        try {
          next.push(await prepareAIFileAttachment(file));
        } catch {
          toast.error(isRTL ? `تعذّر قراءة الملف "${file.name}".` : `Could not read "${file.name}".`);
        }
      }
      if (next.length > 0) {
        setAttachments((prev) => [...prev, ...next].slice(0, MAX_AI_ATTACHMENTS));
      }
    } finally {
      setPreparingFiles(false);
    }
  };

  const handleSubmit = async () => {
    const msg = input.trim();
    const filesToSend = attachments;
    if ((!msg && filesToSend.length === 0) || loading || preparingFiles) return;

    const promptText =
      msg ||
      (isRTL
        ? `تحليل الملفات المرفقة (${filesToSend.map((f) => f.name).join('، ')})`
        : `Analyze attached file(s): ${filesToSend.map((f) => f.name).join(', ')}`);

    setInput('');
    setAttachments([]);
    setLoading(true);
    setResponse(null);
    setPendingPlan(null);

    try {
      const context = buildAIContext(state.data, {
        can,
        branchId: state.data.activeBranchId,
        currentModule: state.ui.currentModule,
      });
      const aiResponse = await aiManager.sendMessage(
        promptText,
        context,
        state.data,
        filesToSend.length > 0 ? filesToSend : undefined,
      );

      if (aiResponse.type === 'plan' && aiResponse.plan) {
        const plan = aiResponse.plan;
        const forbidden = plan.actions.filter((a) => !allowedActions.includes(a.type));
        if (forbidden.length > 0) {
          setResponse({
            text: isRTL
              ? '⚠️ ليس لديك صلاحية لتنفيذ هذا الإجراء.'
              : '⚠️ You don\'t have permission for this action.',
          });
          setLoading(false);
          return;
        }
        setPendingPlan(plan);
        setResponse({
          text: isRTL ? plan.summaryAr || plan.summary : plan.summary,
        });
      } else if (aiResponse.type === 'error') {
        setResponse({
          text: isRTL
            ? `⚠️ ${aiResponse.messageAr || aiResponse.message}`
            : `⚠️ ${aiResponse.message}`,
        });
      } else {
        setResponse({
          text: isRTL ? aiResponse.messageAr || aiResponse.message : aiResponse.message,
        });
      }
    } catch (err) {
      const msgText = err instanceof Error ? err.message : isRTL ? 'حدث خطأ. يرجى المحاولة مرة أخرى.' : 'An error occurred.';
      setResponse({
        text: isRTL ? `⚠️ ${msgText}` : `⚠️ ${msgText}`,
      });
    }
    setLoading(false);
  };

  const confirmPlan = async () => {
    if (!pendingPlan) return;
    const mutating = pendingPlan.actions.some(
      (a) => a.type !== 'NAVIGATE' && a.type !== 'GENERATE_REPORT',
    );
    if (mutating && (readOnly || mandatoryUpdateLock)) {
      setResponse({
        text: isRTL
          ? '⚠️ التطبيق في وضع القراءة فقط حاليًا ولا يمكن تنفيذ عمليات تعديل.'
          : '⚠️ Application is in read-only mode.',
      });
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
    setResponse({ text: lines });
    setPendingPlan(null);
  };

  const editPlan = () => {
    if (!pendingPlan) return;
    setInput(isRTL ? pendingPlan.summaryAr || pendingPlan.summary : pendingPlan.summary);
    setResponse({
      text: isRTL
        ? '✏️ عدّل طلبك ثم أرسله من جديد.'
        : '✏️ Edit your request then send it again.',
    });
    setPendingPlan(null);
  };

  const deletePlan = () => {
    setResponse({
      text: isRTL ? '🗑️ تم حذف الأمر.' : '🗑️ Command deleted.',
    });
    setPendingPlan(null);
  };

  const dismiss = () => {
    setResponse(null);
    setPendingPlan(null);
  };

  return (
    <div className="bg-card rounded-xl border border-border p-3 space-y-2">
      <div className="flex items-center gap-2">
        <Bot size={16} className="text-primary" />
        <span className="text-xs font-medium text-muted-foreground">
          {isRTL ? 'اسأل المساعد الذكي' : 'Ask AI Assistant'}
          {contextType ? ` (${contextType})` : ''}
        </span>
      </div>

      {attachments.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {attachments.map((att) => (
            <span
              key={att.id}
              className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-surface-container-low border border-border text-xs"
            >
              {att.kind === 'spreadsheet' ? (
                <FileSpreadsheet size={13} className="text-emerald-600 dark:text-emerald-400" />
              ) : att.kind === 'pdf' || att.kind === 'document' || att.kind === 'text' ? (
                <FileText size={13} className="text-primary" />
              ) : (
                <FileIcon size={13} className="text-amber-600 dark:text-amber-400" />
              )}
              <span className="max-w-[160px] truncate">{att.name}</span>
              <span className="text-[10px] text-muted-foreground">({formatFileSize(att.sizeBytes)})</span>
              <button
                aria-label={isRTL ? 'إزالة المرفق' : 'Remove attachment'}
                type="button"
                onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== att.id))}
                className="text-muted-foreground hover:text-foreground"
              >
                <X size={12} />
              </button>
            </span>
          ))}
        </div>
      )}

      <div className="flex gap-2">
        <input
          ref={fileInputRef}
          type="file"
          multiple
          onChange={(e) => {
            const list = e.target.files ? Array.from(e.target.files) : [];
            e.target.value = '';
            void handleFilesSelected(list);
          }}
          className="hidden"
        />
        <Button
          type="button"
          variant="outline"
          size="icon"
          onClick={() => fileInputRef.current?.click()}
          disabled={loading || preparingFiles}
          title={isRTL ? 'إرفاق أي ملف (PDF, Excel, Word, صورة...)' : 'Attach any file'}
          aria-label={isRTL ? 'إرفاق ملف' : 'Attach file'}
        >
          {preparingFiles ? <Loader2 size={16} className="animate-spin" /> : <Paperclip size={16} />}
        </Button>
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void handleSubmit();
          }}
          placeholder={isRTL ? 'اسأل، اطلب أمراً، أو أرفق ملفًا...' : 'Ask, command, or attach a file...'}
          className="flex-1 px-3 py-2 bg-surface-container-low border border-border rounded-lg text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
          disabled={loading}
        />
        <Button
          type="button"
          size="icon"
          onClick={() => void handleSubmit()}
          disabled={loading || preparingFiles || (!input.trim() && attachments.length === 0)}
          aria-label={isRTL ? 'إرسال' : 'Send'}
        >
          {loading ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
        </Button>
      </div>

      {/* Response */}
      {response && (
        <div className="mt-2 p-3 bg-surface-container-low border border-border/70 rounded-xl relative">
          <button
            type="button"
            aria-label={isRTL ? 'إغلاق' : 'Close'}
            onClick={dismiss}
            className="absolute top-2 end-2 p-0.5 rounded hover:bg-surface-container text-muted-foreground"
          >
            <X size={14} />
          </button>
          <p className="text-sm text-foreground pe-6 whitespace-pre-wrap">{response.text}</p>

          {pendingPlan && (
            <>
              <ol className="mt-2 space-y-1.5 text-start">
                {pendingPlan.actions.map((a, i) => (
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
            </>
          )}
        </div>
      )}
    </div>
  );
}
