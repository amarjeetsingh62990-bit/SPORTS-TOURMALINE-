import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'motion/react';
import { Mail, Phone, Chrome, AlertCircle, CheckCircle2, ShieldCheck, Eye, EyeOff, ArrowLeft, KeyRound, Lock, UserCog } from 'lucide-react';
import SafeImage from '../components/SafeImage';
import { auth, db } from '../lib/firebase';
import { AdminRole, useAdminAuth } from '../context/AdminAuthContext';
import { validateHumanEmail, validateHumanPhone } from '../utils/contactValidation';
import { 
  signInWithPopup, 
  GoogleAuthProvider, 
  createUserWithEmailAndPassword, 
  signInWithEmailAndPassword,
  sendPasswordResetEmail
} from 'firebase/auth';
import { doc, setDoc, serverTimestamp } from 'firebase/firestore';

interface AuthProps {
  onLogin: () => void;
}

const DEFAULT_USER_DATA = {
  wallet: {
    deposit: 0,
    winnings: 0,
    bonus: 0,
  },
  isKycVerified: false,
  isAdmin: false,
  stats: {
    matchesPlayed: 0,
    totalWins: 0,
    totalKills: 0,
    totalWinnings: 0,
  }
};

export default function Auth({ onLogin }: AuthProps) {
  const navigate = useNavigate();
  const { mode: adminMode, loginAdmin, setupAdmin } = useAdminAuth();
  const [authTab, setAuthTab] = useState<'login' | 'signup' | 'admin'>('login');
  const [adminLoginRole, setAdminLoginRole] = useState<AdminRole>('master_admin');
  const isLogin = authTab === 'login';
  const isAdminTab = authTab === 'admin';
  const [loading, setLoading] = useState(false);
  const [successMsg, setSuccessMsg] = useState('');

  // Form State
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [confirmAdminSecret, setConfirmAdminSecret] = useState('');
  const [showAdminSecret, setShowAdminSecret] = useState(false);
  const [username, setUsername] = useState('');
  const [phone, setPhone] = useState('');

  // Forgot Password OTP Flow State
  const [isForgotMode, setIsForgotMode] = useState(false);
  const [resetChannel, setResetChannel] = useState<'email' | 'phone'>('email');
  const [resetStep, setResetStep] = useState<'request' | 'verify'>('request');
  const [resetIdentifier, setResetIdentifier] = useState('');
  const [resetOtp, setResetOtp] = useState('');
  const [resetNewPassword, setResetNewPassword] = useState('');
  const [resetConfirmPassword, setResetConfirmPassword] = useState('');
  const [showResetPassword, setShowResetPassword] = useState(false);
  const [resetLoading, setResetLoading] = useState(false);
  const [resetResendCooldown, setResetResendCooldown] = useState(0);
  const [resetMaskedTarget, setResetMaskedTarget] = useState('');
  const [showEmailLinkFallback, setShowEmailLinkFallback] = useState(false);

  // Error State
  const [errors, setErrors] = useState<{ [key: string]: string }>({});

  useEffect(() => {
    if (resetResendCooldown <= 0) return;
    const timer = setInterval(() => {
      setResetResendCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [resetResendCooldown]);

  const withTimeout = async <T,>(promise: Promise<T>, ms: number, errorMessage: string): Promise<T> => {
    const timeout = new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error(errorMessage)), ms);
    });
    return Promise.race([promise, timeout]);
  };

  const getReferrerFromUrl = () => {
    const params = new URLSearchParams(window.location.search);
    return params.get('ref');
  };

  const mapAuthError = (code: string) => {
    switch (code) {
      case 'auth/email-already-in-use': return 'Email already registered';
      case 'auth/weak-password': return 'Password must be at least 6 characters';
      case 'auth/network-request-failed': return 'Check your internet connection';
      case 'auth/invalid-email': return 'Enter valid email';
      case 'auth/user-not-found':
      case 'auth/wrong-password':
      case 'auth/invalid-credential': return 'Invalid email or password';
      default: return 'An unexpected error occurred. Try again.';
    }
  };

  const openForgotPasswordFlow = () => {
    setErrors({});
    setSuccessMsg('');
    setIsForgotMode(true);
    setResetStep('request');
    setResetChannel('email');
    setResetIdentifier(email.trim());
    setResetOtp('');
    setResetNewPassword('');
    setResetConfirmPassword('');
    setShowEmailLinkFallback(false);
  };

  const handleSendResetOtp = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setErrors({});
    setSuccessMsg('');
    setShowEmailLinkFallback(false);

    let normalizedIdentifier = '';
    if (resetChannel === 'email') {
      const check = validateHumanEmail(resetIdentifier);
      if (!check.valid) {
        setErrors({ resetIdentifier: check.error || 'Enter a valid active email address.' });
        return;
      }
      normalizedIdentifier = check.normalized;
    } else {
      const check = validateHumanPhone(resetIdentifier);
      if (!check.valid) {
        setErrors({ resetIdentifier: check.error || 'Enter a valid active 10-digit mobile number.' });
        return;
      }
      normalizedIdentifier = check.normalized;
    }

    setResetLoading(true);
    try {
      const res = await fetch('/api/auth/forgot-password/send-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel: resetChannel,
          identifier: normalizedIdentifier,
        }),
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        if (
          resetChannel === 'email' &&
          (data?.code === 'EMAIL_PROVIDER_UNCONFIGURED' || data?.code === 'AUTH_ADMIN_UNAVAILABLE')
        ) {
          setShowEmailLinkFallback(true);
        }
        setErrors({ general: data?.error || 'Could not send OTP. Please check your details.' });
        return;
      }

      setResetIdentifier(normalizedIdentifier);
      setResetMaskedTarget(data.maskedTarget || normalizedIdentifier);
      setResetStep('verify');
      setResetResendCooldown(45);
      setSuccessMsg(`6-digit OTP sent to ${data.maskedTarget || normalizedIdentifier}. Valid for 10 minutes.`);
    } catch {
      if (resetChannel === 'email') setShowEmailLinkFallback(true);
      setErrors({ general: 'Network error while sending OTP. Try again.' });
    } finally {
      setResetLoading(false);
    }
  };

  const handleFallbackFirebaseEmailReset = async () => {
    setErrors({});
    setSuccessMsg('');
    const check = validateHumanEmail(resetIdentifier);
    if (!check.valid) {
      setErrors({ resetIdentifier: check.error || 'Enter a valid email address.' });
      return;
    }
    setResetLoading(true);
    try {
      await withTimeout(sendPasswordResetEmail(auth, check.normalized), 6000, 'Request timed out. Please try again.');
      setSuccessMsg(`Password reset link sent to ${check.normalized}. Check your inbox or spam folder.`);
    } catch (err: any) {
      setErrors({ general: mapAuthError(err?.code || '') });
    } finally {
      setResetLoading(false);
    }
  };

  const handleVerifyOtpAndResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrors({});
    setSuccessMsg('');

    const newErrors: { [key: string]: string } = {};
    if (!/^\d{6}$/.test(resetOtp.trim())) {
      newErrors.resetOtp = 'Enter the 6-digit OTP code';
    }
    if (resetNewPassword.length < 6 || resetNewPassword.length > 128) {
      newErrors.resetNewPassword = 'Password must be 6 to 128 characters';
    }
    if (resetNewPassword !== resetConfirmPassword) {
      newErrors.resetConfirmPassword = 'Passwords do not match';
    }
    if (Object.keys(newErrors).length > 0) {
      setErrors(newErrors);
      return;
    }

    setResetLoading(true);
    try {
      const res = await fetch('/api/auth/forgot-password/verify-and-reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel: resetChannel,
          identifier: resetIdentifier,
          otp: resetOtp.trim(),
          newPassword: resetNewPassword,
        }),
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        if (resetChannel === 'email' && data?.code === 'AUTH_ADMIN_UNAVAILABLE') {
          setShowEmailLinkFallback(true);
        }
        setErrors({ general: data?.error || 'OTP verification failed.' });
        return;
      }

      if (resetChannel === 'email') {
        setEmail(resetIdentifier);
      }
      setIsForgotMode(false);
      setAuthTab('login');
      setPassword('');
      setResetOtp('');
      setResetNewPassword('');
      setResetConfirmPassword('');
      setSuccessMsg(data?.message || 'Password reset successful! You can now log in with your new password.');
    } catch {
      setErrors({ general: 'Network error while verifying OTP. Try again.' });
    } finally {
      setResetLoading(false);
    }
  };

  const handleAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;

    setErrors({});
    setSuccessMsg('');

    const newErrors: { [key: string]: string } = {};
    let normalizedEmail = email.trim().toLowerCase();
    let normalizedPhone = phone.trim();

    const isAdminSetup = adminLoginRole === 'master_admin' && adminMode === 'unclaimed';

    if (isAdminTab) {
      if (!normalizedEmail) newErrors.email = 'Admin email required';
      if (!password.trim()) newErrors.password = 'Admin password / PIN required';
      if (password.trim().length < 4) {
        newErrors.password = 'Admin password / PIN must be at least 4 characters';
      }
      if (isAdminSetup && password.trim() !== confirmAdminSecret.trim()) {
        newErrors.confirmAdminSecret = 'Admin password / PIN confirmation does not match';
      }
    } else if (isLogin) {
      const emailCheck = validateHumanEmail(email);
      if (!emailCheck.valid) {
        newErrors.email = emailCheck.error || 'Enter a valid email address';
      } else {
        normalizedEmail = emailCheck.normalized;
      }
      if (!password) {
        newErrors.password = 'Password required';
      } else if (password.length < 6) {
        newErrors.password = 'Password must be at least 6 characters';
      }
    } else {
      // Strict Registration Validation
      const cleanUsername = username.trim();
      if (cleanUsername.length < 3) {
        newErrors.username = 'Enter a real player name (at least 3 characters)';
      } else if (/^(test|fake|dummy|bot|asdf|qwerty|1234)$/i.test(cleanUsername)) {
        newErrors.username = 'Dummy or test usernames are not allowed';
      }

      const emailCheck = validateHumanEmail(email);
      if (!emailCheck.valid) {
        newErrors.email = emailCheck.error || 'Enter a valid active email address';
      } else {
        normalizedEmail = emailCheck.normalized;
      }

      const phoneCheck = validateHumanPhone(phone);
      if (!phoneCheck.valid) {
        newErrors.phone = phoneCheck.error || 'Enter a valid active 10-digit mobile number';
      } else {
        normalizedPhone = phoneCheck.normalized;
      }

      if (!password || password.length < 6) {
        newErrors.password = 'Password must be at least 6 characters';
      }
    }

    if (Object.keys(newErrors).length > 0) {
      setErrors(newErrors);
      return;
    }

    setLoading(true);
    try {
      if (isAdminTab) {
        const result =
          adminLoginRole === 'master_admin' && adminMode === 'unclaimed'
            ? await setupAdmin(normalizedEmail, password.trim())
            : await loginAdmin(normalizedEmail, password.trim(), adminLoginRole);

        if (!result.ok) {
          setErrors({ general: result.error || 'Access denied. Invalid admin credentials.' });
          return;
        }

        if (auth.currentUser?.email?.toLowerCase() !== normalizedEmail) {
          signInWithEmailAndPassword(auth, normalizedEmail, password.trim()).catch(() => {});
        }

        setSuccessMsg(
          result.role === 'admin_manager'
            ? 'Admin Manager access verified! Opening Manager Panel...'
            : 'Master Admin access verified! Opening Admin Panel...'
        );
        navigate('/admin');
        return;
      }

      if (isLogin) {
        try {
          await withTimeout(
            signInWithEmailAndPassword(auth, normalizedEmail, password),
            6000,
            'Login taking too long. Check connection.'
          );
          onLogin();
        } catch (error: any) {
          setErrors({ general: mapAuthError(error.code || error.message) });
        }
      } else {
        // Server-side MX & real active contact validation before creating Firebase user
        try {
          const valRes = await fetch('/api/auth/validate-contact', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: normalizedEmail, phone: normalizedPhone }),
          });
          if (valRes.status >= 400 && valRes.status < 500) {
            const valData = await valRes.json().catch(() => ({}));
            const field = valData?.field || 'general';
            setErrors({ [field]: valData?.error || 'Please use a valid active email and phone number.' });
            return;
          }
        } catch {
          // Strict client validation already succeeded above
        }

        try {
          const userCredential = await withTimeout(
            createUserWithEmailAndPassword(auth, normalizedEmail, password),
            6000,
            'Signup taking too long. Check connection.'
          );
          const firebaseUser = userCredential.user;

          let deviceId = localStorage.getItem('sports_tournament_device_id');
          if (!deviceId) {
            deviceId = Math.random().toString(36).substring(2) + Date.now().toString(36);
            localStorage.setItem('sports_tournament_device_id', deviceId);
          }

          const referredBy = getReferrerFromUrl();

          try {
            await withTimeout(
              setDoc(doc(db, 'users', firebaseUser.uid), {
                username: username.trim(),
                email: normalizedEmail,
                phone: normalizedPhone,
                ...DEFAULT_USER_DATA,
                referredBy: referredBy || null,
                deviceId,
                referralClaimed: false,
                createdAt: serverTimestamp(),
              }),
              4000,
              'Profile creation delayed.'
            );
          } catch (fsError) {
            console.warn('Firestore profile creation failed or timed out:', fsError);
          }

          setSuccessMsg('Registration successful! Redirecting...');
          onLogin();
        } catch (error: any) {
          setErrors({ general: mapAuthError(error.code || error.message) });
        }
      }
    } catch (err: any) {
      setErrors({ general: err.message || 'Something went wrong' });
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleLogin = async () => {
    setLoading(true);
    setErrors({});
    try {
      const provider = new GoogleAuthProvider();
      await signInWithPopup(auth, provider);
      onLogin();
    } catch (error) {
      console.error('Login failed:', error);
      setErrors({ general: 'Google login failed.' });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-background flex flex-col px-4 pt-12 pb-8 max-w-lg mx-auto">
      <div className="flex-1 flex flex-col pt-8">
        <div className="mb-10 flex flex-col items-center">
          <motion.div
            initial={{ scale: 0.8, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            className="mb-4"
          >
            <SafeImage 
              src="/assets/aistudio/1796697632772_091ed60a.png" 
              alt="Logo" 
              className="w-44 h-24 rounded-2xl border border-white/10 shadow-xl"
            />
          </motion.div>
          <p className="text-[10px] text-neutral-500 uppercase tracking-widest mt-1">Start winning real rewards</p>
        </div>

        <div className="bg-neutral-900 rounded-[2.5rem] border-[6px] border-neutral-800 p-7 sm:p-8 shadow-2xl relative overflow-hidden mb-8">
          {!isForgotMode && (
            <div className="grid grid-cols-3 gap-1.5 mb-7 bg-black/40 p-1.5 rounded-2xl border border-white/5">
              <button
                type="button"
                onClick={() => { setAuthTab('login'); setErrors({}); setSuccessMsg(''); }}
                className={`py-2.5 text-[10px] font-black uppercase tracking-wider rounded-xl transition-all ${
                  authTab === 'login' ? 'bg-purple-600 text-white shadow-lg shadow-purple-600/40' : 'text-neutral-500 hover:text-neutral-300'
                }`}
              >
                Login
              </button>
              <button
                type="button"
                onClick={() => { setAuthTab('signup'); setErrors({}); setSuccessMsg(''); }}
                className={`py-2.5 text-[10px] font-black uppercase tracking-wider rounded-xl transition-all ${
                  authTab === 'signup' ? 'bg-purple-600 text-white shadow-lg shadow-purple-600/40' : 'text-neutral-500 hover:text-neutral-300'
                }`}
              >
                Register
              </button>
              <button
                type="button"
                onClick={() => { setAuthTab('admin'); setErrors({}); setSuccessMsg(''); }}
                className={`py-2.5 text-[10px] font-black uppercase tracking-wider rounded-xl transition-all flex items-center justify-center gap-1 ${
                  authTab === 'admin'
                    ? 'bg-amber-500 text-black shadow-lg shadow-amber-500/30'
                    : 'text-amber-400/70 hover:text-amber-300'
                }`}
              >
                <ShieldCheck size={12} />
                Admin Login
              </button>
            </div>
          )}

          {errors.general && (
            <motion.div 
              initial={{ opacity: 0, y: -10 }}
              animate={{ opacity: 1, y: 0 }}
              className="mb-4 p-3 bg-red-500/10 border border-red-500/20 rounded-xl flex items-start gap-2 text-red-400 text-[10px] font-bold tracking-wide"
            >
              <AlertCircle size={14} className="shrink-0 mt-0.5" />
              <span>{errors.general}</span>
            </motion.div>
          )}

          {successMsg && (
            <motion.div 
              initial={{ opacity: 0, y: -10 }}
              animate={{ opacity: 1, y: 0 }}
              className="mb-4 p-3 bg-emerald-500/10 border border-emerald-500/20 rounded-xl flex items-start gap-2 text-emerald-400 text-[10px] font-bold tracking-wide"
            >
              <CheckCircle2 size={14} className="shrink-0 mt-0.5" />
              <span>{successMsg}</span>
            </motion.div>
          )}

          {isForgotMode ? (
            <div className="space-y-5">
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => {
                    setIsForgotMode(false);
                    setErrors({});
                    setSuccessMsg('');
                    setShowEmailLinkFallback(false);
                  }}
                  className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest text-neutral-400 hover:text-white transition-colors"
                >
                  <ArrowLeft size={14} />
                  Back to Login
                </button>
                <span className="text-[9px] font-black uppercase tracking-widest text-purple-400 flex items-center gap-1">
                  <KeyRound size={12} /> OTP Reset
                </span>
              </div>

              <div>
                <h3 className="text-base font-black uppercase italic tracking-tight text-white">
                  Forgot <span className="text-purple-500">Password</span>
                </h3>
                <p className="text-[10px] text-neutral-400 font-medium mt-1">
                  Verify your registered email or mobile number with a 6-digit OTP to set a new password.
                </p>
              </div>

              {/* Channel Selector */}
              <div className="grid grid-cols-2 gap-2 bg-black/40 p-1 rounded-xl border border-white/5">
                <button
                  type="button"
                  disabled={resetStep === 'verify'}
                  onClick={() => {
                    setResetChannel('email');
                    setResetIdentifier('');
                    setErrors({});
                    setShowEmailLinkFallback(false);
                  }}
                  className={`py-2 rounded-lg text-[10px] font-black uppercase tracking-wider flex items-center justify-center gap-1.5 transition-all disabled:opacity-60 ${
                    resetChannel === 'email'
                      ? 'bg-purple-600 text-white shadow'
                      : 'text-neutral-400 hover:text-white'
                  }`}
                >
                  <Mail size={12} /> Email OTP
                </button>
                <button
                  type="button"
                  disabled={resetStep === 'verify'}
                  onClick={() => {
                    setResetChannel('phone');
                    setResetIdentifier('');
                    setErrors({});
                    setShowEmailLinkFallback(false);
                  }}
                  className={`py-2 rounded-lg text-[10px] font-black uppercase tracking-wider flex items-center justify-center gap-1.5 transition-all disabled:opacity-60 ${
                    resetChannel === 'phone'
                      ? 'bg-purple-600 text-white shadow'
                      : 'text-neutral-400 hover:text-white'
                  }`}
                >
                  <Phone size={12} /> Phone OTP
                </button>
              </div>

              {resetStep === 'request' ? (
                <form onSubmit={handleSendResetOtp} className="space-y-4">
                  <div className="space-y-1">
                    <label className="text-[9px] font-bold uppercase tracking-widest text-neutral-400 ml-1">
                      {resetChannel === 'email' ? 'Registered Active Email' : 'Registered 10-Digit Mobile Number'}
                    </label>
                    <input
                      type={resetChannel === 'email' ? 'email' : 'tel'}
                      value={resetIdentifier}
                      onChange={(e) =>
                        setResetIdentifier(
                          resetChannel === 'phone'
                            ? e.target.value.replace(/\D/g, '').slice(0, 10)
                            : e.target.value
                        )
                      }
                      placeholder={
                        resetChannel === 'email'
                          ? 'Enter registered gmail / email'
                          : 'Enter 10-digit registered number'
                      }
                      className={`w-full h-11 bg-neutral-800 rounded-lg px-4 text-xs text-white border transition-colors focus:outline-hidden ${
                        errors.resetIdentifier ? 'border-red-500/50' : 'border-neutral-700 focus:border-purple-500/50'
                      }`}
                    />
                    {errors.resetIdentifier && (
                      <span className="text-[8px] text-red-400 font-bold tracking-wide ml-1 block">
                        {errors.resetIdentifier}
                      </span>
                    )}
                  </div>

                  <button
                    type="submit"
                    disabled={resetLoading}
                    className="w-full bg-purple-600 text-white font-black h-12 rounded-xl shadow-lg shadow-purple-600/40 flex items-center justify-center gap-2 active:scale-95 transition-all text-xs uppercase tracking-[0.15em] disabled:opacity-50"
                  >
                    {resetLoading ? (
                      <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                    ) : (
                      'Send 6-Digit OTP'
                    )}
                  </button>

                  {showEmailLinkFallback && resetChannel === 'email' && (
                    <button
                      type="button"
                      onClick={handleFallbackFirebaseEmailReset}
                      disabled={resetLoading}
                      className="w-full py-3 rounded-xl bg-neutral-800 hover:bg-neutral-700 border border-neutral-700 text-purple-300 text-[10px] font-black uppercase tracking-wider transition-all"
                    >
                      Send Reset Link via Email Instead
                    </button>
                  )}
                </form>
              ) : (
                <form onSubmit={handleVerifyOtpAndResetPassword} className="space-y-4">
                  <div className="p-3 rounded-xl bg-purple-500/10 border border-purple-500/20 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-[9px] font-black uppercase tracking-widest text-purple-300">
                        OTP Sent To
                      </p>
                      <p className="text-xs font-bold text-white truncate">{resetMaskedTarget}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setResetStep('request');
                        setResetOtp('');
                        setErrors({});
                      }}
                      className="text-[9px] font-black uppercase tracking-wider text-neutral-400 hover:text-white shrink-0"
                    >
                      Change
                    </button>
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between ml-1">
                      <label className="text-[9px] font-bold uppercase tracking-widest text-neutral-400">
                        6-Digit OTP Code
                      </label>
                      <button
                        type="button"
                        disabled={resetResendCooldown > 0 || resetLoading}
                        onClick={() => handleSendResetOtp()}
                        className="text-[9px] font-black uppercase tracking-wider text-purple-400 disabled:text-neutral-600"
                      >
                        {resetResendCooldown > 0 ? `Resend in ${resetResendCooldown}s` : 'Resend OTP'}
                      </button>
                    </div>
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      value={resetOtp}
                      onChange={(e) => setResetOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="••••••"
                      className={`w-full h-11 bg-neutral-800 rounded-lg px-4 text-center text-sm font-black tracking-[0.45em] text-white border transition-colors focus:outline-hidden ${
                        errors.resetOtp ? 'border-red-500/50' : 'border-neutral-700 focus:border-purple-500/50'
                      }`}
                    />
                    {errors.resetOtp && (
                      <span className="text-[8px] text-red-400 font-bold tracking-wide ml-1 block">
                        {errors.resetOtp}
                      </span>
                    )}
                  </div>

                  <div className="space-y-1">
                    <label className="text-[9px] font-bold uppercase tracking-widest text-neutral-400 ml-1">
                      New Password
                    </label>
                    <div className="relative">
                      <input
                        type={showResetPassword ? 'text' : 'password'}
                        value={resetNewPassword}
                        onChange={(e) => setResetNewPassword(e.target.value)}
                        placeholder="At least 6 characters"
                        className={`w-full h-11 bg-neutral-800 rounded-lg pl-4 pr-10 text-xs text-white border transition-colors focus:outline-hidden ${
                          errors.resetNewPassword ? 'border-red-500/50' : 'border-neutral-700 focus:border-purple-500/50'
                        }`}
                      />
                      <button
                        type="button"
                        onClick={() => setShowResetPassword((p) => !p)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-white"
                      >
                        {showResetPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                      </button>
                    </div>
                    {errors.resetNewPassword && (
                      <span className="text-[8px] text-red-400 font-bold tracking-wide ml-1 block">
                        {errors.resetNewPassword}
                      </span>
                    )}
                  </div>

                  <div className="space-y-1">
                    <label className="text-[9px] font-bold uppercase tracking-widest text-neutral-400 ml-1">
                      Confirm New Password
                    </label>
                    <input
                      type={showResetPassword ? 'text' : 'password'}
                      value={resetConfirmPassword}
                      onChange={(e) => setResetConfirmPassword(e.target.value)}
                      placeholder="Re-enter new password"
                      className={`w-full h-11 bg-neutral-800 rounded-lg px-4 text-xs text-white border transition-colors focus:outline-hidden ${
                        errors.resetConfirmPassword ? 'border-red-500/50' : 'border-neutral-700 focus:border-purple-500/50'
                      }`}
                    />
                    {errors.resetConfirmPassword && (
                      <span className="text-[8px] text-red-400 font-bold tracking-wide ml-1 block">
                        {errors.resetConfirmPassword}
                      </span>
                    )}
                  </div>

                  <button
                    type="submit"
                    disabled={resetLoading}
                    className="w-full bg-emerald-600 hover:bg-emerald-500 text-white font-black h-12 rounded-xl shadow-lg shadow-emerald-600/30 flex items-center justify-center gap-2 active:scale-95 transition-all text-xs uppercase tracking-[0.15em] disabled:opacity-50"
                  >
                    {resetLoading ? (
                      <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                    ) : (
                      <>
                        <Lock size={15} />
                        Verify OTP & Update Password
                      </>
                    )}
                  </button>
                </form>
              )}
            </div>
          ) : (
            <form onSubmit={handleAuth} className="space-y-4">
              <AnimatePresence mode="wait">
                {isAdminTab ? (
                  <motion.div
                    key="admin"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    className="space-y-4"
                  >
                    {/* Access Level Selector */}
                    <div className="grid grid-cols-2 gap-1.5 bg-black/50 p-1 rounded-xl border border-white/10">
                      <button
                        type="button"
                        onClick={() => {
                          setAdminLoginRole('master_admin');
                          setErrors({});
                        }}
                        className={`py-2 rounded-lg text-[10px] font-black uppercase tracking-wider flex items-center justify-center gap-1.5 transition-all ${
                          adminLoginRole === 'master_admin'
                            ? 'bg-amber-500 text-black shadow'
                            : 'text-neutral-400 hover:text-white'
                        }`}
                      >
                        <ShieldCheck size={12} />
                        Master Admin
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setAdminLoginRole('admin_manager');
                          setErrors({});
                        }}
                        className={`py-2 rounded-lg text-[10px] font-black uppercase tracking-wider flex items-center justify-center gap-1.5 transition-all ${
                          adminLoginRole === 'admin_manager'
                            ? 'bg-purple-600 text-white shadow'
                            : 'text-neutral-400 hover:text-white'
                        }`}
                      >
                        <UserCog size={12} />
                        Admin Manager
                      </button>
                    </div>

                    <div
                      className={`p-3 rounded-xl border flex items-center gap-2.5 ${
                        adminLoginRole === 'admin_manager'
                          ? 'bg-purple-500/10 border-purple-500/25'
                          : 'bg-amber-500/10 border-amber-500/25'
                      }`}
                    >
                      {adminLoginRole === 'admin_manager' ? (
                        <UserCog size={18} className="text-purple-400 shrink-0" />
                      ) : (
                        <ShieldCheck size={18} className="text-amber-400 shrink-0" />
                      )}
                      <p
                        className={`text-[10px] font-bold leading-snug ${
                          adminLoginRole === 'admin_manager' ? 'text-purple-200' : 'text-amber-200'
                        }`}
                      >
                        {adminLoginRole === 'admin_manager'
                          ? 'Manager Access: create & schedule matches, view transactions (read-only), and send notifications.'
                          : adminMode === 'unclaimed'
                          ? 'First-time setup: enter your designated Master Admin Email and Password / PIN to lock this Admin Panel.'
                          : 'Master Admin Portal: full system control including payment gateways and user management.'}
                      </p>
                    </div>

                    <div className="space-y-1">
                      <label className="text-[9px] font-bold uppercase tracking-widest text-neutral-400 ml-1">
                        {adminLoginRole === 'admin_manager' ? 'Manager Email' : 'Master Admin Email'}
                      </label>
                      <input
                        type="email"
                        autoComplete="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder={
                          adminLoginRole === 'admin_manager' ? 'Enter manager email' : 'Enter master admin email'
                        }
                        className={`w-full h-11 bg-neutral-800 rounded-lg px-4 text-xs text-white border transition-colors focus:outline-hidden ${
                          errors.email ? 'border-red-500/50' : 'border-neutral-700 focus:border-amber-500/60'
                        }`}
                      />
                      {errors.email && <span className="text-[8px] text-red-500 font-bold uppercase tracking-widest ml-1">{errors.email}</span>}
                    </div>

                    <div className="space-y-1">
                      <label className="text-[9px] font-bold uppercase tracking-widest text-neutral-400 ml-1">
                        Admin Password / PIN
                      </label>
                      <div className="relative">
                        <input
                          type={showAdminSecret ? 'text' : 'password'}
                          autoComplete="current-password"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="Enter password or PIN"
                          className={`w-full h-11 bg-neutral-800 rounded-lg pl-4 pr-10 text-xs text-white border transition-colors focus:outline-hidden ${
                            errors.password ? 'border-red-500/50' : 'border-neutral-700 focus:border-amber-500/60'
                          }`}
                        />
                        <button
                          type="button"
                          onClick={() => setShowAdminSecret((prev) => !prev)}
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-white"
                          aria-label={showAdminSecret ? 'Hide password' : 'Show password'}
                        >
                          {showAdminSecret ? <EyeOff size={15} /> : <Eye size={15} />}
                        </button>
                      </div>
                      {errors.password && <span className="text-[8px] text-red-500 font-bold uppercase tracking-widest ml-1">{errors.password}</span>}
                    </div>

                    {adminLoginRole === 'master_admin' && adminMode === 'unclaimed' && (
                      <div className="space-y-1">
                        <label className="text-[9px] font-bold uppercase tracking-widest text-neutral-400 ml-1">
                          Confirm Master Password / PIN
                        </label>
                        <input
                          type={showAdminSecret ? 'text' : 'password'}
                          value={confirmAdminSecret}
                          onChange={(e) => setConfirmAdminSecret(e.target.value)}
                          placeholder="Confirm password or PIN"
                          className={`w-full h-11 bg-neutral-800 rounded-lg px-4 text-xs text-white border transition-colors focus:outline-hidden ${
                            errors.confirmAdminSecret ? 'border-red-500/50' : 'border-neutral-700 focus:border-amber-500/60'
                          }`}
                        />
                        {errors.confirmAdminSecret && <span className="text-[8px] text-red-500 font-bold uppercase tracking-widest ml-1">{errors.confirmAdminSecret}</span>}
                      </div>
                    )}
                  </motion.div>
                ) : isLogin ? (
                  <motion.div
                    key="login"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    className="space-y-4"
                  >
                    <div className="space-y-1">
                      <label className="text-[9px] font-bold uppercase tracking-widest text-neutral-500 ml-1">Email</label>
                      <input
                        type="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="Enter your email"
                        className={`w-full h-11 bg-neutral-800 rounded-lg px-4 text-xs text-white border transition-colors focus:outline-hidden ${
                          errors.email ? 'border-red-500/50' : 'border-neutral-700 focus:border-purple-500/50'
                        }`}
                      />
                      {errors.email && <span className="text-[8px] text-red-400 font-bold tracking-wide ml-1 block">{errors.email}</span>}
                    </div>
                    <div className="space-y-1">
                      <label className="text-[9px] font-bold uppercase tracking-widest text-neutral-500 ml-1">Password</label>
                      <div className="relative">
                        <input
                          type={showPassword ? 'text' : 'password'}
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="••••••••"
                          className={`w-full h-11 bg-neutral-800 rounded-lg pl-4 pr-10 text-xs text-white border transition-colors focus:outline-hidden ${
                            errors.password ? 'border-red-500/50' : 'border-neutral-700 focus:border-purple-500/50'
                          }`}
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword((prev) => !prev)}
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-white"
                          aria-label={showPassword ? 'Hide password' : 'Show password'}
                        >
                          {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                        </button>
                      </div>
                      {errors.password && <span className="text-[8px] text-red-400 font-bold tracking-wide ml-1 block">{errors.password}</span>}
                    </div>
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={openForgotPasswordFlow}
                        disabled={loading}
                        className="text-[9px] font-bold uppercase tracking-widest text-purple-400 hover:text-purple-300 transition-colors disabled:opacity-50"
                      >
                        Forgot Password? (Reset via OTP)
                      </button>
                    </div>
                  </motion.div>
                ) : (
                  <motion.div
                    key="signup"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    className="space-y-4"
                  >
                    <div className="space-y-1">
                      <label className="text-[9px] font-bold uppercase tracking-widest text-neutral-500 ml-1">Player Name</label>
                      <input
                        type="text"
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        placeholder="Enter your real player name"
                        className={`w-full h-11 bg-neutral-800 rounded-lg px-4 text-xs text-white border transition-colors focus:outline-hidden ${
                          errors.username ? 'border-red-500/50' : 'border-neutral-700 focus:border-purple-500/50'
                        }`}
                      />
                      {errors.username && <span className="text-[8px] text-red-400 font-bold tracking-wide ml-1 block">{errors.username}</span>}
                    </div>
                    <div className="space-y-1">
                      <label className="text-[9px] font-bold uppercase tracking-widest text-neutral-500 ml-1">Active Personal Email *</label>
                      <input
                        type="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="yourname@gmail.com"
                        className={`w-full h-11 bg-neutral-800 rounded-lg px-4 text-xs text-white border transition-colors focus:outline-hidden ${
                          errors.email ? 'border-red-500/50' : 'border-neutral-700 focus:border-purple-500/50'
                        }`}
                      />
                      {errors.email && <span className="text-[8px] text-red-400 font-bold tracking-wide ml-1 block">{errors.email}</span>}
                    </div>
                    <div className="space-y-1">
                      <label className="text-[9px] font-bold uppercase tracking-widest text-neutral-500 ml-1">Active Mobile Number (10 Digits) *</label>
                      <input
                        type="tel"
                        value={phone}
                        onChange={(e) => setPhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
                        placeholder="Starts with 6, 7, 8, or 9"
                        className={`w-full h-11 bg-neutral-800 rounded-lg px-4 text-xs text-white border transition-colors focus:outline-hidden ${
                          errors.phone ? 'border-red-500/50' : 'border-neutral-700 focus:border-purple-500/50'
                        }`}
                      />
                      {errors.phone && <span className="text-[8px] text-red-400 font-bold tracking-wide ml-1 block">{errors.phone}</span>}
                    </div>
                    <div className="space-y-1">
                      <label className="text-[9px] font-bold uppercase tracking-widest text-neutral-500 ml-1">Password</label>
                      <div className="relative">
                        <input
                          type={showPassword ? 'text' : 'password'}
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="At least 6 characters"
                          className={`w-full h-11 bg-neutral-800 rounded-lg pl-4 pr-10 text-xs text-white border transition-colors focus:outline-hidden ${
                            errors.password ? 'border-red-500/50' : 'border-neutral-700 focus:border-purple-500/50'
                          }`}
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword((prev) => !prev)}
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-white"
                          aria-label={showPassword ? 'Hide password' : 'Show password'}
                        >
                          {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                        </button>
                      </div>
                      {errors.password && <span className="text-[8px] text-red-400 font-bold tracking-wide ml-1 block">{errors.password}</span>}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>

              <button
                type="submit"
                disabled={loading}
                className={`w-full font-black h-12 rounded-xl mt-4 shadow-lg flex items-center justify-center gap-2 active:scale-95 transition-all text-xs uppercase tracking-[0.2em] disabled:opacity-50 ${
                  isAdminTab
                    ? adminLoginRole === 'admin_manager'
                      ? 'bg-gradient-to-r from-purple-600 to-indigo-600 text-white shadow-purple-600/30'
                      : 'bg-gradient-to-r from-amber-500 to-orange-500 text-black shadow-amber-500/30'
                    : 'bg-purple-600 text-white shadow-purple-600/40'
                }`}
              >
                {loading ? (
                  <div className={`w-5 h-5 border-2 rounded-full animate-spin ${isAdminTab && adminLoginRole !== 'admin_manager' ? 'border-black/30 border-t-black' : 'border-white/30 border-t-white'}`} />
                ) : isAdminTab ? (
                  adminLoginRole === 'master_admin' && adminMode === 'unclaimed'
                    ? 'Claim Master Admin'
                    : adminLoginRole === 'admin_manager'
                    ? 'Manager Login'
                    : 'Master Admin Login'
                ) : isLogin ? (
                  'Login'
                ) : (
                  'Register'
                )}
              </button>
            </form>
          )}

          {!isAdminTab && !isForgotMode && (
            <>
              <div className="flex items-center gap-4 my-6">
                <div className="h-px flex-1 bg-neutral-800" />
                <span className="text-[10px] uppercase font-black tracking-widest text-neutral-600">OR</span>
                <div className="h-px flex-1 bg-neutral-800" />
              </div>

              <button
                type="button"
                onClick={handleGoogleLogin}
                disabled={loading}
                className="w-full bg-white text-black font-black h-12 rounded-xl shadow-lg shadow-white/5 flex items-center justify-center gap-3 active:scale-95 transition-all text-xs uppercase tracking-[0.2em] disabled:opacity-50"
              >
                <Chrome size={18} />
                {loading ? 'Processing...' : 'Continue with Google'}
              </button>
              
              <div className="text-[10px] text-center mt-6 text-neutral-500">
                {isLogin ? 'New player?' : 'Existing player?'}{' '}
                <button 
                  type="button"
                  disabled={loading}
                  onClick={() => { setAuthTab(isLogin ? 'signup' : 'login'); setErrors({}); setSuccessMsg(''); }} 
                  className="text-purple-500 font-bold hover:underline disabled:no-underline"
                >
                  {isLogin ? 'Register here' : 'Login here'}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
      
      <p className="text-center text-zinc-600 text-[10px] uppercase font-bold tracking-widest px-8">
        By continuing, you agree to our <span className="text-zinc-400">Terms of Service</span> and <span className="text-zinc-400">Privacy Policy</span>
      </p>
    </div>
  );
}
