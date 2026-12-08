import React, { useState } from 'react';
import { motion } from 'motion/react';
import { useNavigate } from 'react-router-dom';
import {
  ShieldCheck,
  ShieldAlert,
  Mail,
  Lock,
  Eye,
  EyeOff,
  ArrowLeft,
  AlertCircle,
  Loader2,
  KeyRound,
  UserCog,
} from 'lucide-react';
import { AdminRole, useAdminAuth } from '../context/AdminAuthContext';
import { auth } from '../lib/firebase';
import { signInWithEmailAndPassword } from 'firebase/auth';

interface AdminAuthGateProps {
  children: React.ReactNode;
  requireMaster?: boolean;
}

export default function AdminAuthGate({ children, requireMaster = false }: AdminAuthGateProps) {
  const navigate = useNavigate();
  const {
    isAuthenticated,
    isMasterAdmin,
    loadingStatus,
    mode,
    loginAdmin,
    setupAdmin,
  } = useAdminAuth();

  const [selectedRole, setSelectedRole] = useState<AdminRole>('master_admin');
  const [email, setEmail] = useState('');
  const [secret, setSecret] = useState('');
  const [confirmSecret, setConfirmSecret] = useState('');
  const [showSecret, setShowSecret] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  if (loadingStatus) {
    return (
      <div className="min-h-screen bg-[#070b14] flex flex-col items-center justify-center p-6">
        <Loader2 size={32} className="text-amber-400 animate-spin mb-3" />
        <p className="text-[10px] font-black uppercase tracking-[0.2em] text-slate-400">
          Verifying Admin Access...
        </p>
      </div>
    );
  }

  if (isAuthenticated) {
    if (requireMaster && !isMasterAdmin) {
      return (
        <div className="min-h-screen bg-[#060911] text-white flex flex-col justify-center px-5 py-10 max-w-lg mx-auto">
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            className="bg-[#0e1525] border border-red-500/30 rounded-[2rem] p-7 shadow-2xl text-center space-y-5"
          >
            <div className="w-16 h-16 rounded-2xl bg-red-500/15 border border-red-500/30 flex items-center justify-center mx-auto">
              <ShieldAlert size={28} className="text-red-400" />
            </div>
            <div>
              <h1 className="text-lg font-black uppercase tracking-tight text-white">
                Master Admin Only
              </h1>
              <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">
                Admin Manager accounts cannot access user management, payment gateways, or system settings.
              </p>
            </div>
            <button
              type="button"
              onClick={() => navigate('/admin')}
              className="w-full h-11 rounded-xl bg-purple-600 hover:bg-purple-500 text-white text-xs font-black uppercase tracking-widest transition-all"
            >
              Return to Manager Panel
            </button>
          </motion.div>
        </div>
      );
    }
    return <>{children}</>;
  }

  const effectiveRole: AdminRole = requireMaster ? 'master_admin' : selectedRole;
  const isSetupMode = effectiveRole === 'master_admin' && mode === 'unclaimed';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError('');

    const trimmedEmail = email.trim();
    const trimmedSecret = secret.trim();

    if (!trimmedEmail || !trimmedSecret) {
      setError('Admin email and password / PIN are required.');
      return;
    }

    if (isSetupMode) {
      if (trimmedSecret.length < 4) {
        setError('Master Admin password / PIN must be at least 4 characters.');
        return;
      }
      if (trimmedSecret !== confirmSecret.trim()) {
        setError('Passwords / PINs do not match.');
        return;
      }
    }

    setSubmitting(true);
    try {
      const result = isSetupMode
        ? await setupAdmin(trimmedEmail, trimmedSecret)
        : await loginAdmin(trimmedEmail, trimmedSecret, effectiveRole);

      if (!result.ok) {
        setError(result.error || 'Authentication failed.');
        return;
      }

      if (auth.currentUser?.email?.toLowerCase() !== trimmedEmail.toLowerCase()) {
        signInWithEmailAndPassword(auth, trimmedEmail, trimmedSecret).catch(() => {});
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#060911] text-white flex flex-col justify-center px-5 py-10 max-w-lg mx-auto">
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        className="bg-[#0e1525] border border-amber-500/25 rounded-[2rem] p-7 shadow-2xl relative overflow-hidden"
      >
        <div className="flex items-center justify-between mb-6">
          <button
            type="button"
            onClick={() => navigate(auth.currentUser ? '/profile' : '/login')}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-slate-300 text-[10px] font-black uppercase tracking-wider transition-colors"
          >
            <ArrowLeft size={14} />
            Back
          </button>
          <span className="px-2.5 py-1 rounded-lg bg-amber-500/15 border border-amber-500/30 text-amber-300 text-[9px] font-black uppercase tracking-widest">
            {requireMaster ? 'Master Admin Zone' : 'Restricted Zone'}
          </span>
        </div>

        <div className="flex flex-col items-center text-center mb-6">
          <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-amber-500/20 to-purple-600/20 border border-amber-400/30 flex items-center justify-center mb-4 shadow-lg">
            {isSetupMode ? (
              <KeyRound size={28} className="text-amber-400" />
            ) : effectiveRole === 'admin_manager' ? (
              <UserCog size={28} className="text-purple-400" />
            ) : (
              <ShieldCheck size={28} className="text-amber-400" />
            )}
          </div>
          <h1 className="text-xl font-black uppercase tracking-tight text-white">
            {isSetupMode
              ? 'Claim Master Admin'
              : effectiveRole === 'admin_manager'
              ? 'Admin Manager Login'
              : 'Master Admin Login'}
          </h1>
          <p className="text-[11px] text-slate-400 font-medium mt-1.5 max-w-xs leading-relaxed">
            {isSetupMode
              ? 'First-time setup: enter your designated Master Admin Email and Password / PIN to lock this panel.'
              : effectiveRole === 'admin_manager'
              ? 'Limited Access: create & schedule matches, view transactions (read-only), and send notifications.'
              : 'Full System Control: matches, users, payment gateways, approvals, and manager credentials.'}
          </p>
        </div>

        {!requireMaster && (
          <div className="grid grid-cols-2 gap-1.5 mb-5 bg-black/40 p-1 rounded-xl border border-white/10">
            <button
              type="button"
              onClick={() => {
                setSelectedRole('master_admin');
                setError('');
              }}
              className={`py-2.5 rounded-lg text-[10px] font-black uppercase tracking-wider flex items-center justify-center gap-1.5 transition-all ${
                selectedRole === 'master_admin'
                  ? 'bg-amber-500 text-black shadow'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <ShieldCheck size={13} />
              Master Admin
            </button>
            <button
              type="button"
              onClick={() => {
                setSelectedRole('admin_manager');
                setError('');
              }}
              className={`py-2.5 rounded-lg text-[10px] font-black uppercase tracking-wider flex items-center justify-center gap-1.5 transition-all ${
                selectedRole === 'admin_manager'
                  ? 'bg-purple-600 text-white shadow'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <UserCog size={13} />
              Admin Manager
            </button>
          </div>
        )}

        {error && (
          <div className="mb-5 p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 flex items-center gap-2.5 text-red-400 text-xs font-bold">
            <AlertCircle size={16} className="shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label className="text-[10px] font-black uppercase tracking-widest text-slate-400 ml-1">
              {effectiveRole === 'admin_manager' ? 'Manager Email' : 'Master Admin Email'}
            </label>
            <div className="relative">
              <Mail size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-500" />
              <input
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={
                  effectiveRole === 'admin_manager' ? 'Enter manager email' : 'Enter master admin email'
                }
                className="w-full h-12 bg-[#070b14] border border-slate-700/80 focus:border-amber-400 rounded-xl pl-10 pr-4 text-xs font-bold text-white outline-none transition-colors"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-[10px] font-black uppercase tracking-widest text-slate-400 ml-1">
              Password / PIN
            </label>
            <div className="relative">
              <Lock size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-500" />
              <input
                type={showSecret ? 'text' : 'password'}
                required
                autoComplete="current-password"
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                placeholder="Enter password or PIN"
                className="w-full h-12 bg-[#070b14] border border-slate-700/80 focus:border-amber-400 rounded-xl pl-10 pr-11 text-xs font-bold text-white outline-none transition-colors"
              />
              <button
                type="button"
                onClick={() => setShowSecret((prev) => !prev)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white p-1"
                aria-label={showSecret ? 'Hide password' : 'Show password'}
              >
                {showSecret ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
          </div>

          {isSetupMode && (
            <div className="space-y-1.5">
              <label className="text-[10px] font-black uppercase tracking-widest text-slate-400 ml-1">
                Confirm Master Password / PIN
              </label>
              <div className="relative">
                <Lock size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-500" />
                <input
                  type={showSecret ? 'text' : 'password'}
                  required
                  value={confirmSecret}
                  onChange={(e) => setConfirmSecret(e.target.value)}
                  placeholder="Confirm password or PIN"
                  className="w-full h-12 bg-[#070b14] border border-slate-700/80 focus:border-amber-400 rounded-xl pl-10 pr-4 text-xs font-bold text-white outline-none transition-colors"
                />
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className={`w-full h-12 mt-2 font-black text-xs uppercase tracking-[0.18em] rounded-xl shadow-lg flex items-center justify-center gap-2 active:scale-[0.98] transition-all disabled:opacity-50 ${
              effectiveRole === 'admin_manager'
                ? 'bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white shadow-purple-600/25'
                : 'bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-black shadow-amber-500/20'
            }`}
          >
            {submitting ? (
              <>
                <Loader2 size={16} className="animate-spin" />
                <span>{isSetupMode ? 'Configuring...' : 'Verifying...'}</span>
              </>
            ) : (
              <span>
                {isSetupMode
                  ? 'Claim Master Admin'
                  : effectiveRole === 'admin_manager'
                  ? 'Unlock Manager Panel'
                  : 'Unlock Master Admin'}
              </span>
            )}
          </button>
        </form>
      </motion.div>
    </div>
  );
}
