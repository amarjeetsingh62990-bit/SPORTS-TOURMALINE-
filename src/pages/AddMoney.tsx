import { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  ChevronLeft,
  Zap,
  Loader2,
  ShieldCheck,
  AlertCircle,
  CheckCircle2,
  XCircle,
  QrCode,
  Copy,
  Check,
  Receipt
} from 'lucide-react';
import { Page, PaymentGateway } from '../types';
import { db, auth, handleFirestoreError, OperationType } from '../lib/firebase';
import { addDoc, collection, serverTimestamp } from 'firebase/firestore';
import { paymentService } from '../services/paymentService';

interface AddMoneyProps {
  onPageChange: (page: Page) => void;
}

const MANUAL_UPI_QR_IMAGE = '/assets/aistudio/IMG_20261208_121526_b905aa56.png';

export default function AddMoney({ onPageChange }: AddMoneyProps) {
  const [amount, setAmount] = useState('100');
  const [utr, setUtr] = useState('');
  const [loading, setLoading] = useState(false);
  const [activeGateway, setActiveGateway] = useState<PaymentGateway | null>(null);
  const [gatewayChecked, setGatewayChecked] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<'manual' | 'gateway'>('manual');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedUpi, setCopiedUpi] = useState(false);
  const [submittedRequest, setSubmittedRequest] = useState<{ amount: number; utr: string } | null>(null);
  const [paymentUrl, setPaymentUrl] = useState<string | null>(null);
  const [pollingOrderId, setPollingOrderId] = useState<string | null>(null);
  const [pollingActive, setPollingActive] = useState(false);
  const [pollingTimedOut, setPollingTimedOut] = useState(false);

  const presetAmounts = ['50', '100', '200', '500', '1000'];

  const numericAmount = parseInt(amount, 10);
  const isAmountValid = !isNaN(numericAmount) && numericAmount >= 10 && numericAmount <= 10000;
  const isBelowMin = !isNaN(numericAmount) && numericAmount > 0 && numericAmount < 10;
  const isAboveMax = !isNaN(numericAmount) && numericAmount > 10000;

  const isAutomatedGateway =
    activeGateway?.id === 'zapupi' ||
    activeGateway?.id === 'cashfree' ||
    activeGateway?.id === 'razorpay';

  const effectiveMode = isAutomatedGateway ? paymentMethod : 'manual';
  const qrImageSrc = activeGateway?.qrCodeUrl || MANUAL_UPI_QR_IMAGE;
  const trimmedUtr = utr.trim();
  const isUtrValid = trimmedUtr.length >= 6 && /^[a-zA-Z0-9_-]+$/.test(trimmedUtr);

  useEffect(() => {
    let interval: any;
    let timeout: any;

    if (pollingActive && pollingOrderId) {
      setPollingTimedOut(false);

      timeout = setTimeout(() => {
        setPollingActive(false);
        setPollingTimedOut(true);
        console.warn(`[AddMoney] Polling timed out for Order: ${pollingOrderId}`);
      }, 5 * 60 * 1000);

      const checkStatus = async () => {
        try {
          const res = await fetch('/api/zapupi/check-status', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ order_id: pollingOrderId })
          });

          if (res.ok) {
            const data = await res.json();
            const detailSt = String(data.detail?.status || data.detail?.order_status || '').toLowerCase();
            const isFinished =
              data.status === 'success' ||
              detailSt === 'success' ||
              detailSt === 'paid' ||
              detailSt === 'completed';

            if (isFinished) {
              clearInterval(interval);
              clearTimeout(timeout);
              setPollingActive(false);
              setPollingOrderId(null);
              setTimeout(() => {
                window.location.href = '/wallet?payment=success';
              }, 500);
            } else if (data.status === 'failed' || detailSt === 'failed' || detailSt === 'failure') {
              clearInterval(interval);
              clearTimeout(timeout);
              setPollingActive(false);
              setPollingOrderId(null);
              window.location.href = '/wallet?payment=failed';
            }
          }
        } catch (err) {
          console.warn('[AddMoney] Polling error:', err);
        }
      };

      checkStatus();
      interval = setInterval(checkStatus, 2000);
    }

    return () => {
      if (interval) clearInterval(interval);
      if (timeout) clearTimeout(timeout);
    };
  }, [pollingActive, pollingOrderId]);

  useEffect(() => {
    let mounted = true;
    const fetchGateway = async () => {
      try {
        const g = await paymentService.getActiveGatewayAsync();
        if (mounted) {
          setActiveGateway(g);
          if (g && (g.id === 'zapupi' || g.id === 'cashfree' || g.id === 'razorpay')) {
            setPaymentMethod('gateway');
          } else {
            setPaymentMethod('manual');
          }
        }
      } finally {
        if (mounted) {
          setGatewayChecked(true);
        }
      }
    };
    fetchGateway();
    return () => {
      mounted = false;
    };
  }, []);

  const handleCopyUpi = (upiId: string) => {
    navigator.clipboard.writeText(upiId);
    setCopiedUpi(true);
    setTimeout(() => setCopiedUpi(false), 2000);
  };

  const handleManualSubmit = async () => {
    if (!auth.currentUser || !isAmountValid) return;
    if (!isUtrValid) {
      setErrorMsg('Please enter a valid UTR / Transaction ID (minimum 6 alphanumeric characters).');
      return;
    }

    setErrorMsg(null);
    setLoading(true);
    try {
      await addDoc(collection(db, 'transactions'), {
        userId: auth.currentUser.uid,
        type: 'deposit',
        amount: numericAmount,
        status: 'pending',
        utr: trimmedUtr,
        gateway: 'manual_upi',
        title: `Manual UPI Deposit (UTR: ${trimmedUtr})`,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });

      setSubmittedRequest({ amount: numericAmount, utr: trimmedUtr });
      setUtr('');
    } catch (error: any) {
      const errorMessage = error instanceof Error ? error.message : 'Failed to submit deposit request';
      console.warn('[AddMoney] Manual deposit submit notice:', errorMessage);
      setErrorMsg(errorMessage);
      if (error?.code?.startsWith('permission-denied') || error?.code?.startsWith('unavailable')) {
        handleFirestoreError(error, OperationType.CREATE, 'transactions');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleAutomatedDeposit = async () => {
    if (!auth.currentUser || !isAmountValid) return;

    setErrorMsg(null);
    setLoading(true);
    try {
      const gateway = activeGateway || (await paymentService.getActiveGatewayAsync());
      if (!gateway) {
        setErrorMsg('No active automated gateway found. Use Manual UPI QR below.');
        setPaymentMethod('manual');
        return;
      }
      setActiveGateway(gateway);

      const result: any = await paymentService.initiateDeposit(numericAmount, auth.currentUser.uid);

      if (gateway.id === 'zapupi' || result?.order_id) {
        setPollingOrderId(result.order_id);
        setPollingActive(true);
        if (result.payment_url) {
          setPaymentUrl(result.payment_url);
          window.open(result.payment_url, '_blank', 'noopener,noreferrer');
        }
      }
    } catch (error: any) {
      const errorMessage = error instanceof Error ? error.message : 'Payment initiation failed';
      console.warn('[AddMoney] Deposit notice:', errorMessage);
      setErrorMsg(errorMessage);
      if (error?.code?.startsWith('permission-denied') || error?.code?.startsWith('unavailable')) {
        handleFirestoreError(error, OperationType.UPDATE, `users/${auth.currentUser?.uid}`);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleDeposit = () => {
    if (effectiveMode === 'manual') {
      handleManualSubmit();
    } else {
      handleAutomatedDeposit();
    }
  };

  const handleQuickAmountClick = (val: string) => {
    setAmount(val);
  };

  const handleClear = () => {
    setAmount('');
  };

  return (
    <div className="min-h-screen bg-[#f5f7fb] text-neutral-900 pb-20 max-w-lg mx-auto select-none relative">
      {/* 1. HEADER */}
      <header className="sticky top-0 z-30 bg-[#0a1835] text-white shadow-lg border-b border-[#182a52] px-4 py-3.5 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <button
            onClick={() => onPageChange(Page.WALLET)}
            className="p-1 -ml-1 text-white hover:bg-white/10 rounded-full transition-colors active:scale-95 flex items-center justify-center"
            aria-label="Back to Wallet"
          >
            <ChevronLeft size={24} className="stroke-[2.5]" />
          </button>
          <h1 className="text-base sm:text-lg font-black tracking-wide">
            Add Coins
          </h1>
        </div>

        <div className="flex items-center gap-1 bg-white/10 px-2.5 py-1 rounded-full text-[10px] font-bold tracking-wider uppercase text-emerald-300 border border-emerald-400/20">
          <ShieldCheck size={12} className="text-emerald-400" />
          <span>Secure</span>
        </div>
      </header>

      {/* Main Content Area */}
      <div className="p-4 sm:p-5 space-y-4">
        {/* Optional Toggle when an automated gateway is also active */}
        {gatewayChecked && isAutomatedGateway && (
          <div className="grid grid-cols-2 gap-2 bg-white border border-neutral-200 rounded-2xl p-1.5 shadow-2xs">
            <button
              type="button"
              onClick={() => {
                setPaymentMethod('manual');
                setErrorMsg(null);
              }}
              className={`py-2.5 rounded-xl text-xs font-black uppercase tracking-wider flex items-center justify-center gap-1.5 transition-all ${
                paymentMethod === 'manual'
                  ? 'bg-[#0a1835] text-white shadow-sm'
                  : 'text-neutral-500 hover:text-neutral-800'
              }`}
            >
              <QrCode size={14} />
              <span>Manual UPI QR</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setPaymentMethod('gateway');
                setErrorMsg(null);
              }}
              className={`py-2.5 rounded-xl text-xs font-black uppercase tracking-wider flex items-center justify-center gap-1.5 transition-all ${
                paymentMethod === 'gateway'
                  ? 'bg-purple-600 text-white shadow-sm'
                  : 'text-neutral-500 hover:text-neutral-800'
              }`}
            >
              <Zap size={14} />
              <span>{activeGateway?.name || 'Instant Pay'}</span>
            </button>
          </div>
        )}

        {/* 2. PAYMENT PROVIDER / MANUAL UPI QR CARD */}
        {effectiveMode === 'manual' ? (
          <div className="bg-white border border-purple-200/90 rounded-3xl p-5 shadow-xs space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-purple-100/80 border border-purple-200 flex items-center justify-center text-purple-600 shrink-0">
                <QrCode size={20} />
              </div>
              <div className="flex-1 min-w-0">
                <h2 className="text-xs sm:text-sm font-black text-[#0f172a] leading-tight">
                  Pay via Manual UPI QR Code
                </h2>
                <p className="text-[11px] font-semibold text-neutral-500 mt-0.5 tracking-tight">
                  Scan QR with PhonePe, GPay, Paytm & enter UTR below
                </p>
              </div>
            </div>

            {/* QR Code Display */}
            <div className="flex flex-col items-center justify-center bg-[#0a0f1a] rounded-2xl p-4 border border-neutral-800 shadow-inner">
              <div className="w-52 h-52 sm:w-56 sm:h-56 rounded-xl overflow-hidden bg-black p-1.5 border border-white/10 shadow-lg">
                <img
                  src={qrImageSrc}
                  alt="UPI Payment QR Code"
                  className="w-full h-full object-contain rounded-lg"
                />
              </div>
              <p className="mt-3 text-[11px] font-bold text-slate-300 text-center">
                Scan &amp; Pay ₹{isAmountValid ? numericAmount : '100'} using any UPI app
              </p>

              {activeGateway?.upiId && (
                <button
                  type="button"
                  onClick={() => handleCopyUpi(activeGateway.upiId!)}
                  className="mt-2.5 flex items-center gap-2 px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-white text-xs font-mono transition-colors"
                >
                  <span>{activeGateway.upiId}</span>
                  {copiedUpi ? (
                    <Check size={14} className="text-emerald-400" />
                  ) : (
                    <Copy size={14} className="text-slate-300" />
                  )}
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="bg-[#fcf9ff] border border-purple-200/90 rounded-2xl p-4 shadow-xs flex items-center gap-3.5">
            <div className="w-10 h-10 rounded-xl bg-purple-100/80 border border-purple-200 flex items-center justify-center text-purple-600 shrink-0">
              <Zap size={20} className="fill-purple-500 text-purple-600" />
            </div>
            <div className="flex-1 min-w-0">
              <h2 className="text-xs sm:text-sm font-black text-purple-900 leading-tight">
                Instant Payment via {activeGateway?.name || 'Gateway'}
              </h2>
              <p className="text-[11px] font-semibold text-purple-600/80 mt-0.5 tracking-tight">
                Secure &amp; Fast • UPI, Cards, NetBanking
              </p>
            </div>
          </div>
        )}

        {/* 3. AMOUNT SECTION */}
        <div className="pt-1">
          <div className="flex items-center gap-2 pb-2 border-b-2 border-slate-200">
            <span className="text-lg leading-none select-none">💵</span>
            <h3 className="text-xs sm:text-sm font-bold text-slate-500 tracking-tight">
              Amount (Min: ₹10 | Max: ₹10000)
            </h3>
          </div>

          <div className="mt-3 bg-white border border-neutral-200/90 rounded-2xl p-3 sm:p-4 shadow-xs flex items-center justify-between focus-within:border-orange-500 focus-within:ring-2 focus-within:ring-orange-500/20 transition-all">
            <div className="flex items-center gap-2 flex-1">
              <span className="text-xl sm:text-2xl font-black text-neutral-800">₹</span>
              <input
                type="number"
                placeholder="Enter amount"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="w-full bg-transparent text-xl sm:text-2xl font-black text-neutral-900 placeholder:text-neutral-300 outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
              />
            </div>
            {amount && (
              <button
                type="button"
                onClick={handleClear}
                className="text-xs font-bold text-neutral-400 hover:text-neutral-600 px-2 py-1 bg-neutral-100 rounded-lg"
              >
                Clear
              </button>
            )}
          </div>

          {isBelowMin && (
            <p className="text-[11px] font-bold text-red-500 mt-1.5 flex items-center gap-1 pl-1">
              <AlertCircle size={13} />
              <span>Minimum deposit amount is ₹10</span>
            </p>
          )}
          {isAboveMax && (
            <p className="text-[11px] font-bold text-red-500 mt-1.5 flex items-center gap-1 pl-1">
              <AlertCircle size={13} />
              <span>Maximum deposit amount is ₹10,000</span>
            </p>
          )}
        </div>

        {/* 4. QUICK AMOUNT BUTTONS */}
        <div className="grid grid-cols-3 gap-2.5 sm:gap-3">
          {presetAmounts.map((preset) => {
            const isSelected = amount === preset;
            return (
              <button
                type="button"
                key={preset}
                onClick={() => handleQuickAmountClick(preset)}
                className={`py-3 sm:py-3.5 px-2 rounded-xl text-xs sm:text-sm font-black transition-all active:scale-95 shadow-xs border ${
                  isSelected
                    ? 'bg-orange-50/60 border-orange-500 text-orange-600 ring-2 ring-orange-500/20'
                    : 'bg-white border-neutral-200/90 text-neutral-900 hover:border-neutral-300'
                }`}
              >
                ₹{preset}
              </button>
            );
          })}

          <button
            type="button"
            onClick={handleClear}
            className="py-3 sm:py-3.5 px-2 rounded-xl text-xs sm:text-sm font-black bg-white border border-neutral-200/90 text-neutral-900 hover:border-neutral-300 active:scale-95 shadow-xs transition-all"
          >
            Clear
          </button>
        </div>

        {/* 4B. UTR / TRANSACTION ID INPUT FOR MANUAL UPI */}
        {effectiveMode === 'manual' && (
          <div className="pt-1">
            <div className="flex items-center gap-2 pb-2 border-b-2 border-slate-200">
              <Receipt size={16} className="text-purple-600" />
              <h3 className="text-xs sm:text-sm font-bold text-slate-600 tracking-tight">
                UTR / Transaction ID (After Payment)
              </h3>
            </div>

            <div className="mt-3 bg-white border border-neutral-200/90 rounded-2xl p-3 sm:p-4 shadow-xs focus-within:border-purple-500 focus-within:ring-2 focus-within:ring-purple-500/20 transition-all">
              <input
                type="text"
                placeholder="Enter 12-digit UTR / Ref ID (e.g. 412345678901)"
                value={utr}
                onChange={(e) => {
                  setUtr(e.target.value);
                  if (errorMsg) setErrorMsg(null);
                }}
                maxLength={40}
                className="w-full bg-transparent text-sm sm:text-base font-bold text-neutral-900 placeholder:text-neutral-400 outline-none font-mono tracking-wide"
              />
            </div>
            <p className="text-[11px] font-medium text-neutral-500 mt-1.5 pl-1">
              Find the UTR / UPI Ref No. in your PhonePe, GPay, or Paytm payment receipt.
            </p>
          </div>
        )}

        {/* 5. INLINE ERROR & MAIN PAYMENT BUTTON */}
        <div className="pt-2 space-y-3">
          {errorMsg && (
            <div className="bg-red-50 border border-red-200 rounded-xl p-3 flex items-start gap-2.5 text-red-700">
              <XCircle size={16} className="text-red-500 shrink-0 mt-0.5" />
              <p className="text-xs font-semibold leading-snug flex-1">{errorMsg}</p>
            </div>
          )}

          <button
            type="button"
            onClick={handleDeposit}
            disabled={loading || !isAmountValid || (effectiveMode === 'manual' && !isUtrValid)}
            className="w-full py-4 sm:py-4.5 bg-[#f97316] hover:bg-[#ea580c] active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed disabled:active:scale-100 text-white rounded-xl sm:rounded-2xl font-black text-sm sm:text-base uppercase tracking-wider shadow-lg shadow-orange-500/25 transition-all flex items-center justify-center gap-2"
          >
            {loading ? (
              <>
                <Loader2 className="animate-spin" size={18} />
                <span>SUBMITTING...</span>
              </>
            ) : effectiveMode === 'manual' ? (
              <span>SUBMIT PAYMENT FOR APPROVAL</span>
            ) : (
              <span>PAY WITH {(activeGateway?.name || 'GATEWAY').toUpperCase()}</span>
            )}
          </button>
        </div>

        {/* 6. PAYMENT INFORMATION / SAFETY CARD */}
        <div className="bg-white border border-neutral-200/90 rounded-2xl sm:rounded-3xl p-5 sm:p-6 shadow-xs space-y-3.5">
          {[
            'Scan the QR code and pay the exact deposit amount.',
            'Enter the correct 12-digit UTR / Transaction ID from your UPI app.',
            'Manual UPI deposits are verified and approved by Admin shortly.',
            'Do not submit duplicate or fake UTR numbers.',
            'No hidden charges.',
            'Contact Customer Support on Telegram if approval takes longer than 15 minutes.'
          ].map((text, idx) => (
            <div key={idx} className="flex items-start gap-3">
              <span className="w-1.5 h-1.5 rounded-full bg-[#f97316] mt-2 shrink-0" />
              <p className="text-xs sm:text-[13px] font-medium text-neutral-700 leading-snug">
                {text}
              </p>
            </div>
          ))}
        </div>
      </div>

      {/* 7. MANUAL DEPOSIT SUBMISSION CONFIRMATION MODAL */}
      <AnimatePresence>
        {submittedRequest && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-xs"
          >
            <motion.div
              initial={{ scale: 0.92, opacity: 0, y: 15 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.92, opacity: 0, y: 15 }}
              className="w-full max-w-sm bg-white rounded-3xl p-6 sm:p-8 text-neutral-900 shadow-2xl text-center border border-neutral-200"
            >
              <div className="w-16 h-16 rounded-2xl bg-emerald-50 border border-emerald-200 flex items-center justify-center mx-auto mb-4 text-emerald-600">
                <CheckCircle2 size={32} />
              </div>

              <h3 className="text-lg font-black uppercase text-neutral-900 mb-1">
                Payment <span className="text-emerald-600">Submitted</span>
              </h3>

              <p className="text-xs text-neutral-600 leading-relaxed mb-5 font-medium">
                Your manual UPI deposit of <span className="font-bold text-neutral-900">₹{submittedRequest.amount}</span> has been sent to the Admin panel for verification. Coins will be added to your wallet once approved.
              </p>

              <div className="bg-neutral-50 border border-neutral-200 rounded-xl p-3 mb-5 text-left space-y-1.5 text-xs">
                <div className="flex justify-between">
                  <span className="text-neutral-500 font-semibold">Amount:</span>
                  <span className="font-black text-neutral-900">₹{submittedRequest.amount}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-neutral-500 font-semibold">UTR / Ref ID:</span>
                  <span className="font-mono font-bold text-neutral-900">{submittedRequest.utr}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-neutral-500 font-semibold">Status:</span>
                  <span className="font-black text-amber-600 uppercase text-[11px]">Pending Approval</span>
                </div>
              </div>

              <div className="space-y-2">
                <button
                  type="button"
                  onClick={() => {
                    setSubmittedRequest(null);
                    onPageChange(Page.WALLET);
                  }}
                  className="w-full py-3.5 bg-[#0a1835] hover:bg-[#10244d] text-white rounded-xl font-black text-xs uppercase tracking-wider transition-colors"
                >
                  Go to Wallet
                </button>
                <button
                  type="button"
                  onClick={() => setSubmittedRequest(null)}
                  className="w-full py-3 bg-neutral-100 hover:bg-neutral-200 text-neutral-700 rounded-xl font-bold text-xs uppercase tracking-wider transition-colors"
                >
                  Add Another Deposit
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* 8. AUTOMATED GATEWAY POLLING MODAL OVERLAY */}
      <AnimatePresence>
        {pollingActive && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-xs"
          >
            <motion.div
              initial={{ scale: 0.92, opacity: 0, y: 15 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.92, opacity: 0, y: 15 }}
              className="w-full max-w-sm bg-white rounded-3xl p-6 sm:p-8 text-neutral-900 shadow-2xl text-center border border-neutral-200 relative overflow-hidden"
            >
              <div className="w-16 h-16 rounded-2xl bg-purple-50 border border-purple-200 flex items-center justify-center mx-auto mb-5 text-purple-600">
                <Loader2 className="animate-spin text-purple-600" size={28} />
              </div>

              <h3 className="text-base sm:text-lg font-black uppercase text-neutral-900 mb-1">
                {pollingTimedOut ? (
                  <span className="text-red-600">Verification Timed Out</span>
                ) : (
                  <>Verifying <span className="text-purple-600">Payment</span></>
                )}
              </h3>

              <p className="text-xs text-neutral-600 leading-relaxed mb-6 font-medium">
                {pollingTimedOut
                  ? 'Payment verification timed out. If your funds were deducted, please reach out to support with your Order ID.'
                  : "We're confirming your transaction. Please do not close or refresh this page."}
              </p>

              {pollingOrderId && (
                <div className="bg-neutral-50 border border-neutral-200 rounded-xl p-2.5 mb-4 text-[11px] font-mono text-neutral-500">
                  Order ID: <span className="font-bold text-neutral-800 select-all">{pollingOrderId}</span>
                </div>
              )}

              {paymentUrl && !pollingTimedOut && (
                <a
                  href={paymentUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="block w-full py-3 mb-2.5 bg-purple-600 hover:bg-purple-700 text-white rounded-xl font-bold text-xs uppercase tracking-wider transition-colors"
                >
                  Open Payment Page
                </a>
              )}

              <button
                type="button"
                onClick={() => {
                  setPollingActive(false);
                  setPollingOrderId(null);
                  setPaymentUrl(null);
                  setPollingTimedOut(false);
                }}
                className="w-full py-3 bg-neutral-100 hover:bg-neutral-200 text-neutral-700 rounded-xl font-bold text-xs uppercase tracking-wider transition-colors"
              >
                {pollingTimedOut ? 'Close & Return' : 'Cancel & Return to Wallet'}
              </button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
