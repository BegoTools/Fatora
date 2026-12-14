import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Mail, Lock, User as UserIcon, Loader2, Eye, EyeOff, Globe,
  KeyRound, CheckCircle2, ArrowLeft, ArrowRight, Moon, Sun, AlertCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '@/context/AuthContext';
import * as authService from '@/services/auth';
import type { AuthResult, RecoveryMethod } from '@/services/auth';
import { BrandMark } from '@/components/ui/BrandMark';
import { applyDocumentDirection, applyTheme, getSavedTheme, type ThemeMode } from '@/lib/bootstrapTheme';

type LoginMode = 'login' | 'register' | 'forgot' | 'reset';

export function Login() {
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const {
    login, loginWithGoogle, register, isPasswordRecovery,
    beginPasswordRecovery, completePasswordReset, cancelPasswordRecovery,
  } = useAuth();

  const [mode, setMode] = useState<LoginMode>(() => (isPasswordRecovery ? 'reset' : 'login'));
  const [theme, setTheme] = useState<ThemeMode>(() => getSavedTheme());
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Forgot-password & reset state
  const [recoveryMethod, setRecoveryMethod] = useState<RecoveryMethod>('email_link');
  const [otpCode, setOtpCode] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [infoMessage, setInfoMessage] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);

  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    applyDocumentDirection(i18n.language);
  }, [i18n.language]);

  useEffect(() => {
    if (isPasswordRecovery) {
      setMode('reset');
      setError('');
    }
  }, [isPasswordRecovery]);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const id = window.setInterval(() => {
      setResendCooldown(prev => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(id);
  }, [resendCooldown]);

  const errorMessage = (code: AuthResult['error']): string => {
    const map: Record<string, { en: string; ar: string }> = {
      email_exists: { en: 'This email is already registered.', ar: 'هذا البريد مسجّل بالفعل.' },
      invalid_credentials: { en: 'Incorrect email or password.', ar: 'البريد أو كلمة السر غير صحيحة.' },
      not_found: { en: 'Account not found.', ar: 'الحساب غير موجود.' },
      membership_missing: { en: 'Your account exists, but its store membership is missing. Contact the store administrator.', ar: 'الحساب موجود، لكن ربطه بالمتجر غير مكتمل. تواصل مع مسؤول المتجر.' },
      profile_unavailable: { en: 'Your credentials were accepted, but account details could not be loaded. Please retry or contact support.', ar: 'بيانات الدخول صحيحة، لكن تعذّر تحميل بيانات الحساب. حاول مرة أخرى أو تواصل مع الدعم.' },
      email_not_confirmed: { en: 'Please confirm your email using the link in your inbox, then sign in.', ar: 'يرجى تأكيد بريدك الإلكتروني من الرابط المرسل إليك، ثم تسجيل الدخول.' },
      service_unavailable: { en: 'Unable to connect to the sign-in service. Check your connection and retry.', ar: 'تعذّر الاتصال بخدمة تسجيل الدخول. تحقق من اتصال الإنترنت وحاول مرة أخرى.' },
      rate_limited: { en: 'Too many attempts. Please wait a little before trying again.', ar: 'محاولات كثيرة. انتظر قليلًا ثم حاول مرة أخرى.' },
      inactive: { en: 'This account is disabled.', ar: 'هذا الحساب معطّل.' },
      weak_password: { en: 'Password must be at least 8 characters.', ar: 'كلمة السر يجب ألا تقل عن 8 أحرف.' },
      invalid_input: { en: 'Please fill in all fields correctly.', ar: 'يرجى تعبئة جميع الحقول بشكل صحيح.' },
      oauth_provider_disabled: { en: 'Google sign-in is not enabled in Supabase settings yet. Please enable it from the dashboard.', ar: 'تسجيل الدخول عبر Google غير مفعّل بعد في إعدادات Supabase. يرجى تفعيله من لوحة التحكم.' },
      oauth_cancelled: { en: 'Google sign-in was cancelled.', ar: 'تم إلغاء تسجيل الدخول عبر Google.' },
      oauth_timeout: { en: 'Google sign-in timed out. Please try again.', ar: 'انتهت مهلة تسجيل الدخول عبر Google. يرجى المحاولة مرة أخرى.' },
      otp_expired: { en: 'Verification code has expired. Please request a new code.', ar: 'انتهت صلاحية رمز التحقق. يرجى طلب رمز جديد.' },
      otp_disabled: { en: 'One-time code sign-in is disabled or no account matches this address.', ar: 'التحقق بالرمز غير مفعّل أو لا يوجد حساب مسجّل بهذا البريد.' },
      invalid_otp: { en: 'Invalid verification code. Check the 6-digit code and try again.', ar: 'رمز التحقق غير صحيح. تأكد من الرمز المكون من 6 أرقام وحاول مرة أخرى.' },
      same_password: { en: 'New password must be different from your previous password.', ar: 'كلمة السر الجديدة يجب أن تختلف عن كلمة السر السابقة.' },
      session_expired: { en: 'Your recovery session has expired. Please request verification again.', ar: 'انتهت صلاحية جلسة الاسترداد. يرجى إعادة طلب التحقق.' },
      password_mismatch: { en: 'Passwords do not match.', ar: 'كلمتا السر غير متطابقتين.' },
    };
    const entry = code ? map[code] : undefined;
    if (!entry) return code || (isRTL ? 'حدث خطأ، حاول مرة أخرى.' : 'Something went wrong, try again.');
    return isRTL ? entry.ar : entry.en;
  };

  const switchMode = (next: LoginMode) => {
    setMode(next);
    setError('');
    setInfoMessage('');
    if (next !== 'forgot') {
      setCodeSent(false);
      setOtpCode('');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setInfoMessage('');
    setLoading(true);
    try {
      const result = mode === 'login'
        ? await login(email, password)
        : await register(name, email, password);
      if (!result.ok) {
        setError(errorMessage(result.error));
      }
    } catch {
      setError(errorMessage('service_unavailable'));
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleAuth = async () => {
    setError('');
    setInfoMessage('');
    setGoogleLoading(true);
    try {
      const result = await loginWithGoogle();
      if (!result.ok) {
        setError(errorMessage(result.error));
        setGoogleLoading(false);
      } else if (result.user) {
        setGoogleLoading(false);
      }
    } catch {
      setError(errorMessage('service_unavailable'));
      setGoogleLoading(false);
    }
  };

  const handleSendRecovery = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setError('');
    setInfoMessage('');
    setLoading(true);
    try {
      const result = recoveryMethod === 'email_link'
        ? await authService.requestPasswordResetByEmail(email)
        : await authService.requestPasswordResetByEmailOtp(email);

      if (!result.ok) {
        setError(errorMessage(result.error));
        return;
      }

      setCodeSent(true);
      setResendCooldown(60);
      if (recoveryMethod === 'email_link') {
        setInfoMessage(
          isRTL
            ? 'إذا كان هذا البريد مسجلاً لدينا، فقد أُرسل إليه رابط استعادة كلمة المرور ورمز التحقق.'
            : 'If an account exists for this email, a password reset link and recovery code have been sent.',
        );
      } else {
        setInfoMessage(
          isRTL
            ? 'تم إرسال رمز التحقق المكون من 6 أرقام إلى بريدك الإلكتروني.'
            : 'A 6-digit verification code has been sent to your email address.',
        );
      }
    } catch {
      setError(errorMessage('service_unavailable'));
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const result = await authService.verifyPasswordResetOtp({
        method: recoveryMethod,
        target: email,
        token: otpCode,
      });
      if (!result.ok) {
        setError(errorMessage(result.error));
        return;
      }
      beginPasswordRecovery();
      setMode('reset');
      setOtpCode('');
      setCodeSent(false);
      setInfoMessage('');
    } catch {
      setError(errorMessage('service_unavailable'));
    } finally {
      setLoading(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (newPassword.length < 8) {
      setError(errorMessage('weak_password'));
      return;
    }
    if (newPassword !== confirmPassword) {
      setError(errorMessage('password_mismatch'));
      return;
    }
    setLoading(true);
    try {
      const result = await completePasswordReset(newPassword);
      if (!result.ok) {
        setError(errorMessage(result.error));
        return;
      }
      toast.success(
        isRTL
          ? 'تم تغيير كلمة المرور بنجاح وتسجيل الدخول.'
          : 'Password updated successfully.',
      );
      setNewPassword('');
      setConfirmPassword('');
    } catch {
      setError(errorMessage('service_unavailable'));
    } finally {
      setLoading(false);
    }
  };

  const handleCancelReset = async () => {
    setError('');
    setNewPassword('');
    setConfirmPassword('');
    await cancelPasswordRecovery();
    switchMode('login');
  };

  const toggleLanguage = () => {
    const newLang = i18n.language === 'en' ? 'ar' : 'en';
    void i18n.changeLanguage(newLang);
    localStorage.setItem('i18nextLng', newLang);
    applyDocumentDirection(newLang);
  };

  const toggleTheme = () => {
    const next: ThemeMode = theme === 'dark' ? 'light' : 'dark';
    setTheme(applyTheme(next, true));
  };

  const subtitleText = mode === 'login'
    ? (isRTL ? 'سجّل الدخول للمتابعة إلى مساحة العمل' : 'Sign in to continue to your workspace')
    : mode === 'register'
      ? (isRTL ? 'أنشئ حسابك لبدء إدارة متجرك' : 'Create your account to get started')
      : mode === 'forgot'
        ? (isRTL ? 'استعادة كلمة المرور عبر البريد الإلكتروني' : 'Recover password via email verification')
        : (isRTL ? 'أدخل كلمة المرور الجديدة لحسابك' : 'Choose a new password for your account');

  return (
    <div
      className="min-h-screen relative flex flex-col justify-between bg-background text-foreground p-4 sm:p-6 overflow-x-hidden"
      dir={isRTL ? 'rtl' : 'ltr'}
    >
      {/* Subtle tonal top bar */}
      <header className="w-full max-w-5xl mx-auto flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={toggleTheme}
          aria-label={t('app.toggleTheme')}
          className="inline-flex items-center gap-1.5 h-9 px-3 rounded-[10px] border border-border bg-card text-xs font-medium text-on-surface-variant hover:bg-surface-container-low hover:text-foreground transition-colors"
        >
          {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
          <span>{theme === 'dark' ? t('app.lightMode') : t('app.darkMode')}</span>
        </button>
        <button
          type="button"
          onClick={toggleLanguage}
          aria-label={t('common.language')}
          className="inline-flex items-center gap-1.5 h-9 px-3 rounded-[10px] border border-border bg-card text-xs font-medium text-on-surface-variant hover:bg-surface-container-low hover:text-foreground transition-colors"
        >
          <Globe size={15} />
          <span>{isRTL ? 'English' : 'العربية'}</span>
        </button>
      </header>

      <main className="w-full max-w-[440px] mx-auto my-auto py-6">
        <div className="text-center mb-7 flex flex-col items-center">
          <BrandMark variant="app-badge" className="mb-4" />
          <h1 className="font-headline text-2xl sm:text-[28px] leading-tight font-bold text-foreground">
            {t('app.name')}
          </h1>
          <p className="text-sm text-muted-foreground mt-1.5">{subtitleText}</p>
        </div>

        <div className="bg-card rounded-xl border border-border shadow-xs p-6 sm:p-7">
          {mode === 'register' && (
            <div className="mb-4 p-3 rounded-[10px] border border-primary/20 bg-primary/8 text-primary text-xs text-center">
              {isRTL
                ? 'إنشاء حساب جديد سيقوم بإنشاء مساحة عمل (Team) خاصة بك كمالك.'
                : 'Creating a new account will create a new workspace (Team) for you as an owner.'}
            </div>
          )}

          {(mode === 'login' || mode === 'register') && (
            <>
              <form onSubmit={handleSubmit} className="space-y-4">
                {mode === 'register' && (
                  <div>
                    <label htmlFor="auth-name" className="block text-xs font-semibold text-on-surface-variant mb-1.5">
                      {isRTL ? 'الاسم الكامل' : 'Full Name'}
                    </label>
                    <div className="relative">
                      <UserIcon
                        size={16}
                        aria-hidden="true"
                        className="absolute top-1/2 -translate-y-1/2 start-3 text-muted-foreground pointer-events-none"
                      />
                      <input
                        id="auth-name"
                        autoComplete="name"
                        type="text"
                        value={name}
                        onChange={e => setName(e.target.value)}
                        required
                        className="w-full h-10 ps-9 pe-3 bg-surface-container-low border border-input rounded-[10px] text-sm text-foreground placeholder:text-muted-foreground focus:bg-card focus:outline-none focus:ring-2 focus:ring-ring"
                        placeholder={isRTL ? 'اسمك الكامل' : 'Your full name'}
                      />
                    </div>
                  </div>
                )}

                <div>
                  <label htmlFor="auth-email" className="block text-xs font-semibold text-on-surface-variant mb-1.5">
                    {isRTL ? 'البريد الإلكتروني' : 'Email'}
                  </label>
                  <div className="relative">
                    <Mail
                      size={16}
                      aria-hidden="true"
                      className="absolute top-1/2 -translate-y-1/2 start-3 text-muted-foreground pointer-events-none"
                    />
                    <input
                      id="auth-email"
                      autoComplete="username"
                      type="email"
                      value={email}
                      onChange={e => setEmail(e.target.value)}
                      required
                      className="w-full h-10 ps-9 pe-3 bg-surface-container-low border border-input rounded-[10px] text-sm text-foreground placeholder:text-muted-foreground focus:bg-card focus:outline-none focus:ring-2 focus:ring-ring"
                      placeholder="name@example.com"
                      dir="ltr"
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label htmlFor="auth-password" className="block text-xs font-semibold text-on-surface-variant">
                      {isRTL ? 'كلمة السر' : 'Password'}
                    </label>
                    {mode === 'login' && (
                      <button
                        type="button"
                        onClick={() => switchMode('forgot')}
                        className="text-xs text-primary font-semibold hover:underline"
                      >
                        {isRTL ? 'نسيت كلمة المرور؟' : 'Forgot password?'}
                      </button>
                    )}
                  </div>
                  <div className="relative">
                    <Lock
                      size={16}
                      aria-hidden="true"
                      className="absolute top-1/2 -translate-y-1/2 start-3 text-muted-foreground pointer-events-none"
                    />
                    <input
                      id="auth-password"
                      autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                      type={showPassword ? 'text' : 'password'}
                      value={password}
                      onChange={e => setPassword(e.target.value)}
                      required
                      className="w-full h-10 ps-9 pe-9 bg-surface-container-low border border-input rounded-[10px] text-sm text-foreground placeholder:text-muted-foreground focus:bg-card focus:outline-none focus:ring-2 focus:ring-ring"
                      placeholder="••••••••"
                      dir="ltr"
                    />
                    <button
                      type="button"
                      aria-label={isRTL ? 'إظهار كلمة المرور' : 'Show password'}
                      aria-pressed={showPassword}
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute top-1/2 -translate-y-1/2 end-3 text-muted-foreground hover:text-foreground"
                    >
                      {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </div>

                {error && (
                  <div
                    role="alert"
                    className="flex items-start gap-2 rounded-[10px] border border-destructive/40 bg-error-container/30 px-3 py-2.5 text-xs text-destructive"
                  >
                    <AlertCircle size={15} className="shrink-0 mt-0.5" aria-hidden="true" />
                    <span>{error}</span>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={loading || googleLoading}
                  className="w-full h-10 flex items-center justify-center gap-2 bg-primary text-primary-foreground rounded-[10px] text-sm font-semibold hover:bg-primary-hover disabled:opacity-60 transition-colors"
                >
                  {loading && <Loader2 size={16} className="animate-spin" />}
                  {mode === 'login'
                    ? (isRTL ? 'تسجيل الدخول' : 'Sign In')
                    : (isRTL ? 'إنشاء حساب' : 'Create Account')}
                </button>
              </form>

              <div className="relative my-5 flex items-center">
                <div className="flex-grow border-t border-border" />
                <span className="mx-3 flex-shrink text-xs font-medium text-muted-foreground">
                  {isRTL ? 'أو' : 'OR'}
                </span>
                <div className="flex-grow border-t border-border" />
              </div>

              <button
                type="button"
                onClick={handleGoogleAuth}
                disabled={loading || googleLoading}
                className="w-full h-10 flex items-center justify-center gap-2.5 px-4 bg-card border border-border rounded-[10px] text-sm font-medium text-foreground hover:bg-surface-container-low disabled:opacity-60 transition-colors"
              >
                {googleLoading ? (
                  <Loader2 size={16} className="animate-spin" />
                ) : (
                  <svg className="w-4 h-4 flex-shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                    <path fill="#4285F4" d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17z" />
                    <path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24z" />
                    <path fill="#FBBC05" d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14z" />
                    <path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96z" />
                  </svg>
                )}
                <span>
                  {mode === 'login'
                    ? (isRTL ? 'المتابعة باستخدام Google' : 'Continue with Google')
                    : (isRTL ? 'إنشاء حساب باستخدام Google' : 'Sign up with Google')}
                </span>
              </button>

              <div className="mt-5 text-center text-sm text-muted-foreground">
                {mode === 'login' ? (
                  <>
                    {isRTL ? 'ليس لديك حساب؟' : "Don't have an account?"}{' '}
                    <button
                      type="button"
                      onClick={() => switchMode('register')}
                      className="text-primary font-semibold hover:underline"
                    >
                      {isRTL ? 'أنشئ حساباً' : 'Sign up'}
                    </button>
                  </>
                ) : (
                  <>
                    {isRTL ? 'لديك حساب بالفعل؟' : 'Already have an account?'}{' '}
                    <button
                      type="button"
                      onClick={() => switchMode('login')}
                      className="text-primary font-semibold hover:underline"
                    >
                      {isRTL ? 'تسجيل الدخول' : 'Sign in'}
                    </button>
                  </>
                )}
              </div>
            </>
          )}

          {mode === 'forgot' && (
            <div className="space-y-4">
              <div>
                <p className="text-xs font-semibold text-on-surface-variant mb-2">
                  {isRTL ? 'اختر طريقة التحقق عبر البريد:' : 'Choose email verification method:'}
                </p>
                <div className="grid grid-cols-2 gap-2">
                  {[
                    { id: 'email_link' as RecoveryMethod, label: isRTL ? 'رابط البريد الإلكتروني' : 'Reset Link', icon: <Mail size={14} /> },
                    { id: 'email_otp' as RecoveryMethod, label: isRTL ? 'رمز تحقق (6 أرقام)' : 'Email Code (OTP)', icon: <KeyRound size={14} /> },
                  ].map(option => (
                    <button
                      key={option.id}
                      type="button"
                      onClick={() => {
                        setRecoveryMethod(option.id);
                        setCodeSent(false);
                        setOtpCode('');
                        setError('');
                        setInfoMessage('');
                      }}
                      className={`flex items-center justify-center gap-1.5 h-10 px-3 rounded-[10px] border text-xs font-medium transition-colors ${
                        recoveryMethod === option.id
                          ? 'border-primary bg-primary/10 text-primary'
                          : 'border-border bg-surface-container-low text-muted-foreground hover:bg-accent hover:text-foreground'
                      }`}
                    >
                      {option.icon}
                      <span>{option.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <form onSubmit={handleSendRecovery} className="space-y-3">
                <div>
                  <label htmlFor="auth-recovery-email" className="block text-xs font-semibold text-on-surface-variant mb-1.5">
                    {isRTL ? 'البريد الإلكتروني' : 'Email'}
                  </label>
                  <div className="relative">
                    <Mail
                      size={16}
                      aria-hidden="true"
                      className="absolute top-1/2 -translate-y-1/2 start-3 text-muted-foreground pointer-events-none"
                    />
                    <input
                      id="auth-recovery-email"
                      autoComplete="email"
                      type="email"
                      value={email}
                      onChange={e => setEmail(e.target.value)}
                      required
                      className="w-full h-10 ps-9 pe-3 bg-surface-container-low border border-input rounded-[10px] text-sm text-foreground focus:bg-card focus:outline-none focus:ring-2 focus:ring-ring"
                      placeholder="name@example.com"
                      dir="ltr"
                    />
                  </div>
                </div>

                {!codeSent && (
                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full h-10 flex items-center justify-center gap-2 bg-primary text-primary-foreground rounded-[10px] text-sm font-semibold hover:bg-primary-hover disabled:opacity-60 transition-colors"
                  >
                    {loading && <Loader2 size={16} className="animate-spin" />}
                    {recoveryMethod === 'email_link'
                      ? (isRTL ? 'إرسال رابط الاستعادة' : 'Send Reset Link')
                      : (isRTL ? 'إرسال رمز التحقق' : 'Send Verification Code')}
                  </button>
                )}
              </form>

              {infoMessage && (
                <div
                  role="status"
                  className="p-3 rounded-[10px] bg-emerald-500/12 border border-emerald-600/30 text-emerald-800 dark:text-emerald-200 text-xs flex items-start gap-2"
                >
                  <CheckCircle2 size={16} className="flex-shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{infoMessage}</span>
                </div>
              )}

              {codeSent && (
                <form onSubmit={handleVerifyOtp} className="space-y-3 pt-3 border-t border-border">
                  <div>
                    <label htmlFor="auth-code" className="block text-xs font-semibold text-on-surface-variant mb-1.5">
                      {recoveryMethod === 'email_link'
                        ? (isRTL ? 'أدخل الرمز (إن وُجد في البريد) أو افتح الرابط المرسل' : 'Enter code (if shown in email) or click the sent link')
                        : (isRTL ? 'رمز التحقق (6 أرقام)' : 'Verification Code (6 digits)')}
                    </label>
                    <div className="relative">
                      <KeyRound
                        size={16}
                        aria-hidden="true"
                        className="absolute top-1/2 -translate-y-1/2 start-3 text-muted-foreground pointer-events-none"
                      />
                      <input
                        id="auth-code"
                        autoComplete="one-time-code"
                        type="text"
                        inputMode="numeric"
                        maxLength={8}
                        value={otpCode}
                        onChange={e => setOtpCode(e.target.value)}
                        required
                        className="w-full h-10 ps-9 pe-3 bg-surface-container-low border border-input rounded-[10px] text-sm font-mono tracking-widest text-center focus:bg-card focus:outline-none focus:ring-2 focus:ring-ring"
                        placeholder="000000"
                        dir="ltr"
                      />
                    </div>
                  </div>

                  <div className="flex gap-2">
                    <button
                      type="submit"
                      disabled={loading || otpCode.trim().length < 6}
                      className="flex-1 h-10 flex items-center justify-center gap-2 bg-primary text-primary-foreground rounded-[10px] text-sm font-semibold hover:bg-primary-hover disabled:opacity-60 transition-colors"
                    >
                      {loading && <Loader2 size={16} className="animate-spin" />}
                      {isRTL ? 'تحقق ومتابعة' : 'Verify & Continue'}
                    </button>
                    <button
                      type="button"
                      disabled={loading || resendCooldown > 0}
                      onClick={() => handleSendRecovery()}
                      className="h-10 px-3 border border-border rounded-[10px] text-xs font-medium text-muted-foreground hover:bg-surface-container-low disabled:opacity-50"
                    >
                      {resendCooldown > 0
                        ? `${resendCooldown}s`
                        : (isRTL ? 'إعادة الإرسال' : 'Resend')}
                    </button>
                  </div>
                </form>
              )}

              {error && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-[10px] border border-destructive/40 bg-error-container/30 px-3 py-2.5 text-xs text-destructive"
                >
                  <AlertCircle size={15} className="shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{error}</span>
                </div>
              )}

              <p className="text-[11px] text-muted-foreground text-center pt-1">
                {isRTL
                  ? 'إذا لم تتمكن من الوصول لبريدك الإلكتروني، تواصل مع مالك أو مسؤول النظام، أو استخدم تسجيل الدخول عبر Google.'
                  : "If you can't access your email, contact your store administrator or sign in with Google."}
              </p>

              <div className="text-center pt-2 border-t border-border">
                <button
                  type="button"
                  onClick={() => switchMode('login')}
                  className="inline-flex items-center gap-1.5 text-sm text-primary font-semibold hover:underline"
                >
                  {isRTL ? <ArrowRight size={14} /> : <ArrowLeft size={14} />}
                  {isRTL ? 'العودة لتسجيل الدخول' : 'Back to Sign In'}
                </button>
              </div>
            </div>
          )}

          {mode === 'reset' && (
            <form onSubmit={handleResetPassword} className="space-y-4">
              <div className="p-3 rounded-[10px] border border-primary/20 bg-primary/10 text-primary text-xs text-center">
                {isRTL
                  ? 'تم التحقق من هويتك بنجاح. أدخل كلمة المرور الجديدة لحسابك.'
                  : 'Identity verified. Set a strong new password for your account.'}
              </div>

              <div>
                <label htmlFor="auth-new" className="block text-xs font-semibold text-on-surface-variant mb-1.5">
                  {isRTL ? 'كلمة السر الجديدة' : 'New Password'}
                </label>
                <div className="relative">
                  <Lock
                    size={16}
                    aria-hidden="true"
                    className="absolute top-1/2 -translate-y-1/2 start-3 text-muted-foreground pointer-events-none"
                  />
                  <input
                    id="auth-new"
                    autoComplete="new-password"
                    type={showNewPassword ? 'text' : 'password'}
                    value={newPassword}
                    onChange={e => setNewPassword(e.target.value)}
                    minLength={8}
                    required
                    className="w-full h-10 ps-9 pe-9 bg-surface-container-low border border-input rounded-[10px] text-sm text-foreground focus:bg-card focus:outline-none focus:ring-2 focus:ring-ring"
                    placeholder="••••••••"
                    dir="ltr"
                  />
                  <button
                    type="button"
                    aria-label={isRTL ? 'إظهار كلمة المرور' : 'Show password'}
                    aria-pressed={showNewPassword}
                    onClick={() => setShowNewPassword(!showNewPassword)}
                    className="absolute top-1/2 -translate-y-1/2 end-3 text-muted-foreground hover:text-foreground"
                  >
                    {showNewPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </div>

              <div>
                <label htmlFor="auth-confirm" className="block text-xs font-semibold text-on-surface-variant mb-1.5">
                  {isRTL ? 'تأكيد كلمة السر الجديدة' : 'Confirm New Password'}
                </label>
                <div className="relative">
                  <Lock
                    size={16}
                    aria-hidden="true"
                    className="absolute top-1/2 -translate-y-1/2 start-3 text-muted-foreground pointer-events-none"
                  />
                  <input
                    id="auth-confirm"
                    autoComplete="new-password"
                    type={showNewPassword ? 'text' : 'password'}
                    value={confirmPassword}
                    onChange={e => setConfirmPassword(e.target.value)}
                    minLength={8}
                    required
                    className="w-full h-10 ps-9 pe-3 bg-surface-container-low border border-input rounded-[10px] text-sm text-foreground focus:bg-card focus:outline-none focus:ring-2 focus:ring-ring"
                    placeholder="••••••••"
                    dir="ltr"
                  />
                </div>
              </div>

              {error && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-[10px] border border-destructive/40 bg-error-container/30 px-3 py-2.5 text-xs text-destructive"
                >
                  <AlertCircle size={15} className="shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{error}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full h-10 flex items-center justify-center gap-2 bg-primary text-primary-foreground rounded-[10px] text-sm font-semibold hover:bg-primary-hover disabled:opacity-60 transition-colors"
              >
                {loading && <Loader2 size={16} className="animate-spin" />}
                {isRTL ? 'حفظ كلمة المرور الجديدة' : 'Save New Password'}
              </button>

              <div className="text-center pt-1">
                <button
                  type="button"
                  onClick={handleCancelReset}
                  className="text-xs text-muted-foreground hover:text-foreground hover:underline"
                >
                  {isRTL ? 'إلغاء والعودة لتسجيل الدخول' : 'Cancel and return to sign in'}
                </button>
              </div>
            </form>
          )}
        </div>
      </main>

      <footer className="w-full max-w-5xl mx-auto flex items-center justify-center py-2">
        <BrandMark variant="sidebar-footer" />
      </footer>
    </div>
  );
}
