import { saveFile } from '@/services/saveFile';
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RefreshCcw, Download } from 'lucide-react';
import logoUrl from '@/assets/logo.png';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
  errorInfo: ErrorInfo | null;
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    error: null,
    errorInfo: null,
  };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error, errorInfo: null };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    this.setState({ error, errorInfo });
    console.error('Uncaught error:', error, errorInfo);
  }

  private handleReload = () => {
    window.location.reload();
  };

  private handleExport = () => {
    const errorData = {
      message: this.state.error?.message,
      stack: this.state.error?.stack,
      componentStack: this.state.errorInfo?.componentStack,
      url: window.location.href,
      userAgent: navigator.userAgent,
      time: new Date().toISOString(),
    };
    const blob = new Blob([JSON.stringify(errorData, null, 2)], { type: 'application/json' });
    void saveFile(blob, `error_report_${Date.now()}.json`);
  };

  public render() {
    if (this.state.hasError) {
      const isRTL = document.documentElement.dir === 'rtl' || localStorage.getItem('i18nextLng') === 'ar';

      return (
        <div className="min-h-screen flex items-center justify-center bg-background text-foreground p-4" dir={isRTL ? 'rtl' : 'ltr'}>
          <div className="bg-card max-w-md w-full rounded-xl border border-border shadow-xs p-8 text-center space-y-6">
            <div className="flex items-center justify-center gap-3">
              <div className="w-12 h-12 rounded-xl bg-white border border-outline-variant/70 p-1.5 flex items-center justify-center">
                <img src={logoUrl} alt="Fatora ERP" className="w-full h-full object-contain" />
              </div>
              <div className="w-12 h-12 bg-error-container/40 text-destructive border border-destructive/30 rounded-xl flex items-center justify-center">
                <AlertTriangle size={24} />
              </div>
            </div>

            <div className="space-y-2">
              <h1 className="font-headline text-xl font-bold text-foreground">
                {isRTL ? 'عذراً، حدث خطأ غير متوقع' : 'Oops, an unexpected error occurred'}
              </h1>
              <p className="text-sm text-muted-foreground leading-relaxed">
                {isRTL
                  ? 'لقد واجه التطبيق مشكلة. يمكنك إعادة تحميل الصفحة أو تصدير تفاصيل الخطأ لدعم العملاء.'
                  : 'The application encountered a problem. You can reload the page or export the error details for support.'}
              </p>
            </div>

            <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
              <button
                type="button"
                onClick={this.handleReload}
                className="w-full sm:w-auto h-10 flex items-center justify-center gap-2 px-5 bg-primary text-primary-foreground rounded-[10px] text-sm font-semibold hover:bg-primary-hover transition-colors"
              >
                <RefreshCcw size={16} />
                {isRTL ? 'إعادة تحميل' : 'Reload Page'}
              </button>
              <button
                type="button"
                onClick={this.handleExport}
                className="w-full sm:w-auto h-10 flex items-center justify-center gap-2 px-5 bg-card text-foreground border border-border rounded-[10px] text-sm font-medium hover:bg-surface-container-low transition-colors"
              >
                <Download size={16} />
                {isRTL ? 'تصدير الخطأ' : 'Export Error'}
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
