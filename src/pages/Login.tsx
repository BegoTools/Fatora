import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Mail, Lock, User as UserIcon, Loader2, Eye, EyeOff, Globe, KeyRound, CheckCircle2, ArrowLeft, ArrowRight } from 'lucide-react';
import { toast } from 'sonner';
import logoUrl from '@/assets/logo.png';
import { useAuth } from '@/context/AuthContext';
import * as authService from '@/services/auth';
import type { AuthResult, RecoveryMethod } from '@/services/auth';

type LoginMode = 'login' | 'register' | 'forgot' | 'reset';

export function Login() {
  const { t, i18n } = useTranslation();
  const isRTL = i18n.language === 'ar';
  const { login, loginWithGoogle, register, isPasswordRecovery, beginPasswordRecovery, completePasswordReset, cancelPasswordRecovery } = useAuth();

  const [mode, setMode] = useState<LoginMode>(() => (isPasswordRecovery ? 'reset' : 'login'));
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
    i18n.changeLanguage(newLang);
    localStorage.setItem('i18nextLng', newLang);
    document.documentElement.dir = newLang === 'ar' ? 'rtl' : 'ltr';
    document.documentElement.lang = newLang;
  };

  const subtitleText = mode === 'login'
    ? (isRTL ? 'سجّل الدخول للمتابعة' : 'Sign in to continue')
    : mode === 'register'
      ? (isRTL ? 'أنشئ حسابك للبدء' : 'Create your account to get started')
      : mode === 'forgot'
        ? (isRTL ? 'استعادة كلمة المرور عبر البريد الإلكتروني' : 'Recover password via email verification')
        : (isRTL ? 'أدخل كلمة المرور الجديدة لحسابك' : 'Choose a new password for your account');

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-primary/10 via-background to-background p-4" dir={isRTL ? 'rtl' : 'ltr'}>
      <button
        onClick={toggleLanguage}
        className={`absolute top-4 ${isRTL ? 'left-4' : 'right-4'} flex items-center gap-2 px-3 py-2 rounded-lg text-sm text-muted-foreground hover:bg-accent transition-colors`}
      >
        <Globe size={16} />
        {isRTL ? 'English' : 'العربية'}
      </button>

      <div className="w-full max-w-md">
        <div className="text-center mb-8">
          <div className="h-16 mx-auto rounded-2xl bg-gradient-to-br from-primary to-[#00355f] flex items-center justify-center mb-4 shadow-lg px-5">
            <img src={logoUrl} alt="Fatora ERP" className="h-11 w-auto object-contain" />
          </div>
          <h1 className="text-2xl font-bold text-foreground">{t('app.name')}</h1>
          <p className="text-sm text-muted-foreground mt-1">{subtitleText}</p>
        </div>

        <div className="bg-card rounded-2xl border border-border shadow-xl p-6">
          {mode === 'register' && (
            <div className="mb-4 p-3 rounded-lg bg-primary/10 text-primary text-xs text-center">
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
                    <label className="block text-xs font-medium text-muted-foreground mb-1.5">
                      {isRTL ? 'الاسم' : 'Name'}
                    </label>
                    <div className="relative">
                      <UserIcon size={16} className={`absolute top-1/2 -translate-y-1/2 ${isRTL ? 'right-3' : 'left-3'} text-muted-foreground`} />
                      <input
                        type="text"
                        value={name}
                        onChange={e => setName(e.target.value)}
                        required
                        className={`w-full py-2.5 ${isRTL ? 'pr-9 pl-3' : 'pl-9 pr-3'} bg-muted/50 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent`}
                        placeholder={isRTL ? 'اسمك الكامل' : 'Your full name'}
                      />
                    </div>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1.5">
                    {isRTL ? 'البريد الإلكتروني' : 'Email'}
                  </label>
                  <div className="relative">
                    <Mail size={16} className={`absolute top-1/2 -translate-y-1/2 ${isRTL ? 'right-3' : 'left-3'} text-muted-foreground`} />
                    <input
                      type="email"
                      value={email}
                      onChange={e => setEmail(e.target.value)}
                      required
                      className={`w-full py-2.5 ${isRTL ? 'pr-9 pl-3' : 'pl-9 pr-3'} bg-muted/50 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent`}
                      placeholder="name@example.com"
                      dir="ltr"
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="block text-xs font-medium text-muted-foreground">
                      {isRTL ? 'كلمة السر' : 'Password'}
                    </label>
                    {mode === 'login' && (
                      <button
                        type="button"
                        onClick={() => switchMode('forgot')}
                        className="text-xs text-primary font-medium hover:underline"
                      >
                        {isRTL ? 'نسيت كلمة المرور؟' : 'Forgot password?'}
                      </button>
                    )}
                  </div>
                  <div className="relative">
                    <Lock size={16} className={`absolute top-1/2 -translate-y-1/2 ${isRTL ? 'right-3' : 'left-3'} text-muted-foreground`} />
                    <input
                      type={showPassword ? 'text' : 'password'}
                      value={password}
                      onChange={e => setPassword(e.target.value)}
                      required
                      className={`w-full py-2.5 ${isRTL ? 'pr-9 pl-9' : 'pl-9 pr-9'} bg-muted/50 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent`}
                      placeholder="••••••••"
                      dir="ltr"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className={`absolute top-1/2 -translate-y-1/2 ${isRTL ? 'left-3' : 'right-3'} text-muted-foreground hover:text-foreground`}
                    >
                      {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </div>

                {error && (
                  <p className="text-xs text-destructive text-center">{error}</p>
                )}

                <button
                  type="submit"
                  disabled={loading || googleLoading}
                  className="w-full flex items-center justify-center gap-2 py-2.5 bg-primary text-primary-foreground rounded-lg text-sm font-semibold hover:bg-primary/90 disabled:opacity-60 transition-colors"
                >
                  {loading && <Loader2 size={16} className="animate-spin" />}
                  {mode === 'login'
                    ? (isRTL ? 'تسجيل الدخول' : 'Sign In')
                    : (isRTL ? 'إنشاء حساب' : 'Create Account')}
                </button>
              </form>

              <div className="relative my-4 flex items-center">
                <div className="flex-grow border-t border-border" />
                <span className="mx-3 flex-shrink text-xs text-muted-foreground">
                  {isRTL ? 'أو' : 'OR'}
                </span>
                <div className="flex-grow border-t border-border" />
              </div>

              <button
                type="button"
                onClick={handleGoogleAuth}
                disabled={loading || googleLoading}
                className="w-full flex items-center justify-center gap-2.5 py-2.5 px-4 bg-background border border-border rounded-lg text-sm font-medium text-foreground hover:bg-accent disabled:opacity-60 transition-colors"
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
                      onClick={() => switchMode('register')}
                      className="text-primary font-medium hover:underline"
                    >
                      {isRTL ? 'أنشئ حساباً' : 'Sign up'}
                    </button>
                  </>
                ) : (
                  <>
                    {isRTL ? 'لديك حساب بالفعل؟' : 'Already have an account?'}{' '}
                    <button
                      onClick={() => switchMode('login')}
                      className="text-primary font-medium hover:underline"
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
                <p className="text-xs font-medium text-muted-foreground mb-2">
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
                      className={`flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-lg border text-xs font-medium transition-colors ${
                        recoveryMethod === option.id
                          ? 'border-primary bg-primary/10 text-primary'
                          : 'border-border bg-muted/30 text-muted-foreground hover:bg-accent'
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
                  <label className="block text-xs font-medium text-muted-foreground mb-1.5">
                    {isRTL ? 'البريد الإلكتروني' : 'Email'}
                  </label>
                  <div className="relative">
                    <Mail size={16} className={`absolute top-1/2 -translate-y-1/2 ${isRTL ? 'right-3' : 'left-3'} text-muted-foreground`} />
                    <input
                      type="email"
                      value={email}
                      onChange={e => setEmail(e.target.value)}
                      required
                      className={`w-full py-2.5 ${isRTL ? 'pr-9 pl-3' : 'pl-9 pr-3'} bg-muted/50 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent`}
                      placeholder="name@example.com"
                      dir="ltr"
                    />
                  </div>
                </div>

                {!codeSent && (
                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full flex items-center justify-center gap-2 py-2.5 bg-primary text-primary-foreground rounded-lg text-sm font-semibold hover:bg-primary/90 disabled:opacity-60 transition-colors"
                  >
                    {loading && <Loader2 size={16} className="animate-spin" />}
                    {recoveryMethod === 'email_link'
                      ? (isRTL ? 'إرسال رابط الاستعادة' : 'Send Reset Link')
                      : (isRTL ? 'إرسال رمز التحقق' : 'Send Verification Code')}
                  </button>
                )}
              </form>

              {infoMessage && (
                <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-xs flex items-start gap-2">
                  <CheckCircle2 size={16} className="flex-shrink-0 mt-0.5" />
                  <span>{infoMessage}</span>
                </div>
              )}

              {codeSent && (
                <form onSubmit={handleVerifyOtp} className="space-y-3 pt-2 border-t border-border">
                  <div>
                    <label className="block text-xs font-medium text-muted-foreground mb-1.5">
                      {recoveryMethod === 'email_link'
                        ? (isRTL ? 'أدخل الرمز (إن وُجد في البريد) أو افتح الرابط المرسل' : 'Enter code (if shown in email) or click the sent link')
                        : (isRTL ? 'رمز التحقق (6 أرقام)' : 'Verification Code (6 digits)')}
                    </label>
                    <div className="relative">
                      <KeyRound size={16} className={`absolute top-1/2 -translate-y-1/2 ${isRTL ? 'right-3' : 'left-3'} text-muted-foreground`} />
                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength={8}
                        value={otpCode}
                        onChange={e => setOtpCode(e.target.value)}
                        required
                        className={`w-full py-2.5 ${isRTL ? 'pr-9 pl-3' : 'pl-9 pr-3'} bg-muted/50 border border-border rounded-lg text-sm font-mono tracking-widest text-center focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent`}
                        placeholder="000000"
                        dir="ltr"
                      />
                    </div>
                  </div>

                  <div className="flex gap-2">
                    <button
                      type="submit"
                      disabled={loading || otpCode.trim().length < 6}
                      className="flex-1 flex items-center justify-center gap-2 py-2.5 bg-primary text-primary-foreground rounded-lg text-sm font-semibold hover:bg-primary/90 disabled:opacity-60 transition-colors"
                    >
                      {loading && <Loader2 size={16} className="animate-spin" />}
                      {isRTL ? 'تحقق ومتابعة' : 'Verify & Continue'}
                    </button>
                    <button
                      type="button"
                      disabled={loading || resendCooldown > 0}
                      onClick={() => handleSendRecovery()}
                      className="px-3 py-2.5 border border-border rounded-lg text-xs font-medium text-muted-foreground hover:bg-accent disabled:opacity-50"
                    >
                      {resendCooldown > 0
                        ? `${resendCooldown}s`
                        : (isRTL ? 'إعادة الإرسال' : 'Resend')}
                    </button>
                  </div>
                </form>
              )}

              {error && (
                <p className="text-xs text-destructive text-center">{error}</p>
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
                  className="inline-flex items-center gap-1.5 text-sm text-primary font-medium hover:underline"
                >
                  {isRTL ? <ArrowRight size={14} /> : <ArrowLeft size={14} />}
                  {isRTL ? 'العودة لتسجيل الدخول' : 'Back to Sign In'}
                </button>
              </div>
            </div>
          )}

          {mode === 'reset' && (
            <form onSubmit={handleResetPassword} className="space-y-4">
              <div className="p-3 rounded-lg bg-primary/10 text-primary text-xs text-center">
                {isRTL
                  ? 'تم التحقق من هويتك بنجاح. أدخل كلمة المرور الجديدة لحسابك.'
                  : 'Identity verified. Set a strong new password for your account.'}
              </div>

              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1.5">
                  {isRTL ? 'كلمة السر الجديدة' : 'New Password'}
                </label>
                <div className="relative">
                  <Lock size={16} className={`absolute top-1/2 -translate-y-1/2 ${isRTL ? 'right-3' : 'left-3'} text-muted-foreground`} />
                  <input
                    type={showNewPassword ? 'text' : 'password'}
                    value={newPassword}
                    onChange={e => setNewPassword(e.target.value)}
                    minLength={8}
                    required
                    className={`w-full py-2.5 ${isRTL ? 'pr-9 pl-9' : 'pl-9 pr-9'} bg-muted/50 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent`}
                    placeholder="••••••••"
                    dir="ltr"
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPassword(!showNewPassword)}
                    className={`absolute top-1/2 -translate-y-1/2 ${isRTL ? 'left-3' : 'right-3'} text-muted-foreground hover:text-foreground`}
                  >
                    {showNewPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1.5">
                  {isRTL ? 'تأكيد كلمة السر الجديدة' : 'Confirm New Password'}
                </label>
                <div className="relative">
                  <Lock size={16} className={`absolute top-1/2 -translate-y-1/2 ${isRTL ? 'right-3' : 'left-3'} text-muted-foreground`} />
                  <input
                    type={showNewPassword ? 'text' : 'password'}
                    value={confirmPassword}
                    onChange={e => setConfirmPassword(e.target.value)}
                    minLength={8}
                    required
                    className={`w-full py-2.5 ${isRTL ? 'pr-9 pl-3' : 'pl-9 pr-3'} bg-muted/50 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent`}
                    placeholder="••••••••"
                    dir="ltr"
                  />
                </div>
              </div>

              {error && (
                <p className="text-xs text-destructive text-center">{error}</p>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full flex items-center justify-center gap-2 py-2.5 bg-primary text-primary-foreground rounded-lg text-sm font-semibold hover:bg-primary/90 disabled:opacity-60 transition-colors"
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
      </div>
    </div>
  );
}
