import { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { useParams, useSearchParams } from 'react-router-dom';
import {
  ChevronLeft,
  User as UserIcon,
  Check,
  Loader2,
  X,
  AlertCircle,
  Sparkles,
  CheckCircle2,
  QrCode,
  Key,
  Copy,
  Receipt,
  Zap,
  Wallet,
  ShieldCheck,
  Clock
} from 'lucide-react';
import { Page, User as UserType, Tournament, PaymentGateway } from '../types';
import { db, auth, handleFirestoreError, OperationType } from '../lib/firebase';
import { 
  collection, 
  doc, 
  getDoc,
  setDoc,
  addDoc,
  serverTimestamp,
  onSnapshot,
  arrayUnion,
  increment,
  updateDoc,
  runTransaction
} from 'firebase/firestore';
import { paymentService } from '../services/paymentService';

interface JoinMatchProps {
  user: UserType;
  onPageChange: (page: Page, id?: string) => void;
  joinedMatchIds: string[];
  onJoinSuccess: (matchId: string) => void;
}

// 3D Wallet Illustration Component
function WalletIllustration() {
  return (
    <div className="relative w-20 h-20 sm:w-24 sm:h-24 shrink-0 drop-shadow-xl">
      <svg viewBox="0 0 100 100" fill="none" xmlns="http://www.w3.org/2000/svg" className="w-full h-full">
        {/* Money Bills poking out */}
        <g transform="translate(18, 8) rotate(-12)">
          <rect x="0" y="0" width="34" height="24" rx="3" fill="#22c55e" stroke="#15803d" strokeWidth="1.5" />
          <circle cx="17" cy="12" r="4" fill="#86efac" />
          <line x1="4" y1="4" x2="30" y2="4" stroke="#86efac" strokeWidth="1.5" strokeLinecap="round" />
        </g>
        <g transform="translate(32, 10) rotate(8)">
          <rect x="0" y="0" width="34" height="24" rx="3" fill="#4ade80" stroke="#16a34a" strokeWidth="1.5" />
          <circle cx="17" cy="12" r="4" fill="#bbf7d0" />
        </g>

        {/* Wallet Back */}
        <rect x="12" y="24" width="76" height="56" rx="14" fill="#c25e00" />
        
        {/* Wallet Body Main */}
        <rect x="10" y="28" width="78" height="54" rx="12" fill="url(#walletGrad)" stroke="#7c2d12" strokeWidth="1.5" />
        
        {/* Flap Stitching */}
        <path d="M16 38 H82" stroke="#7c2d12" strokeWidth="1" strokeDasharray="3 2" opacity="0.6" />
        
        {/* Front Flap Clasp */}
        <path d="M56 46 H88 V66 H56 C50 66 50 46 56 46 Z" fill="#b45309" stroke="#78350f" strokeWidth="1.2" />
        <circle cx="78" cy="56" r="4" fill="#fbbf24" stroke="#78350f" strokeWidth="1" />
        <circle cx="78" cy="56" r="1.5" fill="#d97706" />

        <defs>
          <linearGradient id="walletGrad" x1="10" y1="28" x2="88" y2="82" gradientUnits="userSpaceOnUse">
            <stop stopColor="#f59e0b" />
            <stop offset="1" stopColor="#d97706" />
          </linearGradient>
        </defs>
      </svg>
    </div>
  );
}

export default function JoinMatch({ user, onPageChange, joinedMatchIds, onJoinSuccess }: JoinMatchProps) {
  const { id: matchId } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const isJoined = matchId ? joinedMatchIds.includes(matchId) : false;

  // Flow steps: 'select_position' | 'summary' | 'success'
  const [currentStep, setCurrentStep] = useState<'select_position' | 'summary' | 'success'>('select_position');
  
  // State for positions & IGN
  const [selectedSlots, setSelectedSlots] = useState<number[]>([]);
  const [inGameName, setInGameName] = useState('');
  const [ignModalOpen, setIgnModalOpen] = useState(false);
  const [showSuccessModal, setShowSuccessModal] = useState(false);
  const [tempIgn, setTempIgn] = useState('');
  const [activeEditingSlotIndex, setActiveEditingSlotIndex] = useState<number>(0);
  const [teammateIGNs, setTeammateIGNs] = useState<string[]>(['', '', '']); // For multi-slot/teammates

  const [loading, setLoading] = useState(false);
  const [matchData, setMatchData] = useState<Tournament | null>(null);
  const [takenSlots, setTakenSlots] = useState<number[]>([]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [ignError, setIgnError] = useState<string | null>(null);

  // Payment & Room Credential Unlock State
  const [activeGateway, setActiveGateway] = useState<PaymentGateway | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<'gateway' | 'manual' | 'wallet'>('manual');
  const [utr, setUtr] = useState('');
  const [pendingApprovalReceipt, setPendingApprovalReceipt] = useState<{
    utr: string;
    amount: number;
    slots: number[];
    ign: string;
  } | null>(null);
  const [unlockedCreds, setUnlockedCreds] = useState<{
    roomId: string;
    roomPassword: string;
    roomNotes?: string;
  } | null>(null);
  const [copiedField, setCopiedField] = useState<'id' | 'pass' | null>(null);
  const [verifyingPayment, setVerifyingPayment] = useState(false);

  // Determine game key for IGN retrieval
  const getGameKey = (gameId?: string, section?: string) => {
    const g = (gameId || '').toLowerCase();
    const s = (section || '').toLowerCase();
    if (g.includes('freefire') || s.includes('battle royale') || s.includes('clash squad') || s.includes('lone wolf')) {
      return 'freefire';
    }
    if (g.includes('cod') || g.includes('call of duty')) {
      return 'codm';
    }
    if (g.includes('bgmi') || g.includes('pubg')) {
      return 'bgmi';
    }
    return g || 'freefire';
  };

  // Real-time listener for current match
  useEffect(() => {
    if (!matchId) return;

    const unsubscribe = onSnapshot(doc(db, 'matches', matchId), (doc) => {
      if (doc.exists()) {
        const data = doc.data() as Tournament;
        setMatchData({ id: doc.id, ...data });
        if (data.players) {
          setTakenSlots((data.players as any[]).map((p: any) => p.slot));
        }
      }
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, `matches/${matchId}`);
    });

    return () => unsubscribe();
  }, [matchId]);

  // Load active automated payment gateway (Cashfree / ZapUPI)
  useEffect(() => {
    let mounted = true;
    paymentService.getActiveGatewayAsync().then((gw) => {
      if (!mounted) return;
      setActiveGateway(gw);
      if (gw && ['zapupi', 'cashfree'].includes(gw.id)) {
        setPaymentMethod('gateway');
      } else {
        setPaymentMethod('manual');
      }
    }).catch(() => {});
    return () => {
      mounted = false;
    };
  }, []);

  const loadUnlockedRoomCreds = async (mId: string) => {
    if (!mId) return null;
    try {
      const credSnap = await getDoc(doc(db, 'matchCredentials', mId));
      if (credSnap.exists()) {
        const d = credSnap.data() || {};
        if (d.roomId || d.roomPassword) {
          const creds = {
            roomId: d.roomId || '',
            roomPassword: d.roomPassword || '',
            roomNotes: d.roomNotes || ''
          };
          setUnlockedCreds(creds);
          return creds;
        }
      }
    } catch {
      // Fallback to server API if direct Firestore read isn't available yet
    }

    if (auth.currentUser) {
      try {
        const token = await auth.currentUser.getIdToken();
        const res = await fetch(`/api/matches/${encodeURIComponent(mId)}/room-credentials`, {
          headers: { Authorization: `Bearer ${token}` }
        });
        if (res.ok) {
          const payload = await res.json();
          if (payload?.roomCredentials && (payload.roomCredentials.roomId || payload.roomCredentials.roomPassword)) {
            setUnlockedCreds(payload.roomCredentials);
            return payload.roomCredentials;
          }
        }
      } catch {
        // ignore
      }
    }
    return null;
  };

  // Verify redirect return from Cashfree / ZapUPI (/match/:id?payment=success&order_id=mreg_...)
  useEffect(() => {
    const payStatus = searchParams.get('payment');
    const orderId = searchParams.get('order_id');
    if (!payStatus || !orderId || !matchId) return;

    if (payStatus === 'failed') {
      setErrorMessage('Match entry payment was cancelled or failed. Please try again.');
      setSearchParams({}, { replace: true });
      return;
    }

    if (payStatus === 'success' && orderId.startsWith('mreg_')) {
      let cancelled = false;
      const verifyOrder = async () => {
        setVerifyingPayment(true);
        setErrorMessage(null);
        try {
          for (let attempt = 0; attempt < 8; attempt++) {
            if (cancelled || !auth.currentUser) break;
            const idToken = await auth.currentUser.getIdToken();
            const res = await fetch('/api/matches/verify-payment', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${idToken}`
              },
              body: JSON.stringify({ order_id: orderId })
            });
            const data = await res.json().catch(() => ({}));
            if (data?.status === 'paid') {
              if (data.roomCredentials) {
                setUnlockedCreds(data.roomCredentials);
              } else {
                await loadUnlockedRoomCreds(matchId);
              }
              onJoinSuccess(matchId);
              setShowSuccessModal(true);
              setSearchParams({}, { replace: true });
              setVerifyingPayment(false);
              return;
            }
            if (data?.status === 'failed') {
              setErrorMessage(data?.error || 'Payment verification failed. Please try again.');
              setSearchParams({}, { replace: true });
              setVerifyingPayment(false);
              return;
            }
            await new Promise((r) => setTimeout(r, 2000));
          }
          setErrorMessage('Payment confirmation is taking longer than expected. Check Match Details shortly.');
        } catch (err: any) {
          setErrorMessage(err?.message || 'Could not verify payment status.');
        } finally {
          if (!cancelled) setVerifyingPayment(false);
        }
      };
      verifyOrder();
      return () => {
        cancelled = true;
      };
    }
  }, [searchParams, matchId]);

  // Autofill Game-Specific IGN from Profile
  useEffect(() => {
    if (matchData && user) {
      const gameKey = getGameKey(matchData.gameId, matchData.section);
      const savedGameIGN = user.gameIGNs?.[gameKey] || user.gameIGNs?.[matchData.gameId] || user.ign || (user as any)[`${gameKey}IGN`];
      
      if (savedGameIGN && !inGameName) {
        setInGameName(savedGameIGN);
      }
    }
  }, [matchData, user]);

  const isUserJoined = (matchData?.players as any[])?.some((p: any) => p.userId === auth.currentUser?.uid) || isJoined;

  const totalSlots = matchData?.totalSlots || matchData?.maxPlayers || 48;
  const maxTeamSlots = matchData?.mode === 'Duo' ? 2 : matchData?.mode === 'Squad' ? 4 : 1;

  // Toggle position selection in Step 1
  const toggleSlot = (slotId: number) => {
    if (takenSlots.includes(slotId) || isUserJoined) return;

    if (maxTeamSlots > 1) {
      if (selectedSlots.includes(slotId)) {
        setSelectedSlots(selectedSlots.filter(id => id !== slotId));
      } else {
        if (selectedSlots.length < maxTeamSlots) {
          setSelectedSlots([...selectedSlots, slotId].sort((a, b) => a - b));
        } else {
          // If already at max, replace the last one or single slot
          setSelectedSlots([slotId]);
        }
      }
    } else {
      if (selectedSlots.includes(slotId)) {
        setSelectedSlots([]);
      } else {
        setSelectedSlots([slotId]);
      }
    }
  };

  // Proceed from Step 1 to Step 2
  const handleProceedToSummary = () => {
    if (selectedSlots.length === 0) return;
    
    // If user doesn't have an IGN yet, we can open the summary with "ADD IGN" button or open the modal directly
    setCurrentStep('summary');
  };

  // Open IGN Modal
  const openIgnModal = (slotIndex: number = 0) => {
    setActiveEditingSlotIndex(slotIndex);
    setIgnError(null);
    if (slotIndex === 0) {
      setTempIgn(inGameName || '');
    } else {
      setTempIgn(teammateIGNs[slotIndex - 1] || '');
    }
    setIgnModalOpen(true);
  };

  // Save IGN from Modal
  const handleSaveIgnModal = async () => {
    const trimmed = tempIgn.trim();
    if (!trimmed) {
      setIgnError('Please enter a valid in-game name');
      return;
    }

    if (activeEditingSlotIndex === 0) {
      setInGameName(trimmed);
      // Persist to user profile in Firestore
      if (auth.currentUser) {
        try {
          const gameKey = getGameKey(matchData?.gameId, matchData?.section);
          await updateDoc(doc(db, 'users', auth.currentUser.uid), {
            [`gameIGNs.${gameKey}`]: trimmed,
            ign: trimmed
          });
        } catch (e) {
          console.warn('Could not auto-save IGN to profile:', e);
        }
      }
    } else {
      const updated = [...teammateIGNs];
      updated[activeEditingSlotIndex - 1] = trimmed;
      setTeammateIGNs(updated);
    }

    setIgnError(null);
    setIgnModalOpen(false);
  };

  const validateRequiredIGNs = (): boolean => {
    if (!inGameName.trim()) {
      openIgnModal(0);
      return false;
    }
    if (selectedSlots.length > 1) {
      for (let i = 0; i < selectedSlots.length - 1; i++) {
        if (!teammateIGNs[i]?.trim()) {
          openIgnModal(i + 1);
          return false;
        }
      }
    }
    return true;
  };

  const handleCopyCred = (val: string, field: 'id' | 'pass') => {
    if (!val) return;
    navigator.clipboard.writeText(val);
    setCopiedField(field);
    setTimeout(() => setCopiedField(null), 1500);
  };

  // Automated Gateway Match Registration Payment (Cashfree / ZapUPI)
  const handleGatewayJoin = async () => {
    if (selectedSlots.length === 0 || !matchId || !auth.currentUser) return;
    if (!validateRequiredIGNs()) return;
    if (isUserJoined) {
      setErrorMessage('You have already joined this match!');
      return;
    }

    setLoading(true);
    setErrorMessage(null);
    try {
      const teamMembers = [inGameName.trim()];
      for (let i = 0; i < selectedSlots.length - 1; i++) {
        teamMembers.push(teammateIGNs[i].trim());
      }

      const idToken = await auth.currentUser.getIdToken();
      const res = await fetch('/api/matches/create-payment-order', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`
        },
        body: JSON.stringify({
          matchId,
          slots: selectedSlots,
          ign: inGameName.trim(),
          teamMembers
        })
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (data?.code === 'NO_AUTOMATED_GATEWAY') {
          setPaymentMethod('manual');
          setErrorMessage('Online gateway is currently unavailable. Please pay using the Manual UPI QR code below and enter your UTR.');
          return;
        }
        throw new Error(data?.error || 'Failed to initiate payment.');
      }

      if (data.gateway === 'zapupi' && data.payment_url) {
        window.location.href = data.payment_url;
        return;
      }

      if (data.gateway === 'cashfree' && data.payment_session_id) {
        const cfCtor = (window as any).Cashfree;
        if (!cfCtor) {
          throw new Error('Cashfree checkout SDK not loaded. Try refreshing or paying via Manual UPI QR.');
        }
        const isSandbox = activeGateway?.apiKey?.includes('TEST') || !activeGateway?.isProduction;
        const cashfree = cfCtor({ mode: isSandbox ? 'sandbox' : 'production' });
        await cashfree.checkout({
          paymentSessionId: data.payment_session_id,
          redirectTarget: '_self'
        });
        return;
      }

      throw new Error('Unsupported payment gateway response.');
    } catch (err: any) {
      setErrorMessage(err?.message || 'Payment initiation failed.');
    } finally {
      setLoading(false);
    }
  };

  // Manual UPI QR + UTR Submission (verified by Master Admin -> auto-unlocks Room ID & Password)
  const handleManualUpiJoin = async () => {
    if (selectedSlots.length === 0 || !matchId || !auth.currentUser || !matchData) return;
    if (!validateRequiredIGNs()) return;
    if (isUserJoined) {
      setErrorMessage('You have already joined this match!');
      return;
    }

    const trimmedUtr = utr.trim();
    if (trimmedUtr.length < 6 || !/^[a-zA-Z0-9_-]+$/.test(trimmedUtr)) {
      setErrorMessage('Enter a valid 6+ character UTR / Transaction Reference ID from your UPI app.');
      return;
    }

    setLoading(true);
    setErrorMessage(null);
    try {
      const uid = auth.currentUser.uid;
      const feePerSlot = Math.max(1, Number(matchData.entryFee || 10));
      const totalFee = feePerSlot * selectedSlots.length;
      const teamMembers = [{ name: inGameName.trim(), isOwner: true }];
      for (let i = 0; i < selectedSlots.length - 1; i++) {
        teamMembers.push({ name: teammateIGNs[i].trim(), isOwner: false });
      }

      await setDoc(doc(db, 'registrations', `${matchId}_${uid}`), {
        tournamentId: matchId,
        userId: uid,
        ign: inGameName.trim(),
        slots: selectedSlots,
        teamMembers,
        totalSlotsBooked: selectedSlots.length,
        gameId: matchData.gameId || 'freefire',
        status: 'pending',
        paymentStatus: 'pending',
        paymentGateway: 'manual_upi',
        amountPaid: totalFee,
        utr: trimmedUtr,
        joinedAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      }, { merge: true });

      await addDoc(collection(db, 'transactions'), {
        userId: uid,
        username: user.username,
        type: 'entry',
        amount: totalFee,
        matchId,
        status: 'pending',
        gateway: 'manual_upi',
        utr: trimmedUtr,
        ign: inGameName.trim(),
        slots: selectedSlots,
        teamMembers: teamMembers.map((m) => m.name),
        totalSlotsBooked: selectedSlots.length,
        title: `JOIN MATCH (UTR): ${matchData.title || matchData.displayId || '#000'} (${selectedSlots.length} Slots)`,
        createdAt: serverTimestamp()
      });

      setPendingApprovalReceipt({
        utr: trimmedUtr,
        amount: totalFee,
        slots: [...selectedSlots],
        ign: inGameName.trim()
      });
    } catch (err: any) {
      console.error('Manual UTR submission failed:', err);
      setErrorMessage(err?.message || 'Failed to submit manual payment UTR.');
    } finally {
      setLoading(false);
    }
  };

  // Wallet Balance Paid Join Action
  const handleFinalJoin = async () => {
    if (selectedSlots.length === 0 || !matchId || !auth.currentUser) return;
    if (!validateRequiredIGNs()) return;

    if (isUserJoined) {
      setErrorMessage('You have already joined this match!');
      return;
    }

    setLoading(true);
    setErrorMessage(null);

    try {
      const userRef = doc(db, 'users', auth.currentUser.uid);
      const matchRef = doc(db, 'matches', matchId);
      const regId = `${matchId}_${auth.currentUser.uid}`;
      const regRef = doc(db, 'registrations', regId);

      const entryFeePerSlot = Math.max(1, Number(matchData?.entryFee || 10));
      const totalFee = entryFeePerSlot * selectedSlots.length;

      await runTransaction(db, async (transaction) => {
        const userDoc = await transaction.get(userRef);
        const matchDoc = await transaction.get(matchRef);

        if (!userDoc.exists()) throw new Error('User profile not found. Please log in again.');
        if (!matchDoc.exists()) throw new Error('Match not found.');

        const userData = userDoc.data() as UserType;
        const tournamentData = matchDoc.data() as Tournament;

        if ((tournamentData.players as any[])?.some((p: any) => p.userId === auth.currentUser?.uid)) {
          throw new Error('You have already joined this match.');
        }

        const deposit = userData.wallet?.deposit || 0;
        const winnings = userData.wallet?.winnings || 0;
        const bonus = userData.wallet?.bonus || 0;
        const totalPayable = deposit + winnings + bonus;

        if (totalPayable < totalFee) {
          throw new Error('NOT_ENOUGH_BALANCE');
        }

        const updatedPlayers = (tournamentData.players as any[]) || [];
        // Check if any of the selected slots are taken
        for (const slotId of selectedSlots) {
          if (updatedPlayers.some((p: any) => p.slot === slotId)) {
            throw new Error(`Position ${slotId} was just taken. Please choose another position.`);
          }
        }

        if (updatedPlayers.length + selectedSlots.length > (tournamentData.totalSlots || tournamentData.maxPlayers || 48)) {
          throw new Error('Match does not have enough slots left.');
        }

        // Deduction Logic: Bonus -> Deposit -> Winnings
        let remaining = totalFee;
        let newBonus = bonus;
        let newDeposit = deposit;
        let newWinnings = winnings;

        // 1. Use Bonus first
        if (newBonus >= remaining) {
          newBonus -= remaining;
          remaining = 0;
        } else {
          remaining -= newBonus;
          newBonus = 0;
        }

        // 2. Use Deposit next
        if (remaining > 0) {
          if (newDeposit >= remaining) {
            newDeposit -= remaining;
            remaining = 0;
          } else {
            remaining -= newDeposit;
            newDeposit = 0;
          }
        }

        // 3. Use Winnings last
        if (remaining > 0) {
          newWinnings = Math.max(0, newWinnings - remaining);
          remaining = 0;
        }

        transaction.update(userRef, {
          "wallet.deposit": newDeposit,
          "wallet.winnings": newWinnings,
          "wallet.bonus": newBonus
        });

        // Prepare team members array
        const teamMembers = [
          { name: inGameName, isOwner: true }
        ];
        for (let i = 0; i < selectedSlots.length - 1; i++) {
          teamMembers.push({ name: teammateIGNs[i], isOwner: false } as any);
        }

        // Prepare match players to add
        const playersToAdd = selectedSlots.map((slot, index) => ({
          userId: auth.currentUser!.uid,
          username: user.username,
          ign: index === 0 ? inGameName : teammateIGNs[index - 1],
          slot: slot
        }));

        // Update Match
        transaction.update(matchRef, {
          players: arrayUnion(...playersToAdd),
          playersCount: increment(selectedSlots.length)
        });

        // Create paid registration
        transaction.set(regRef, {
          tournamentId: matchId,
          userId: auth.currentUser!.uid,
          ign: inGameName,
          slots: selectedSlots,
          teamMembers: teamMembers,
          totalSlotsBooked: selectedSlots.length,
          joinedAt: serverTimestamp(),
          gameId: tournamentData.gameId || 'freefire',
          status: 'active',
          paymentStatus: 'paid',
          paymentGateway: 'wallet',
          amountPaid: totalFee
        });

        // Add transaction log (includes gateway: 'wallet' per firestore.rules)
        const transRef = doc(collection(db, 'transactions'));
        transaction.set(transRef, {
          userId: auth.currentUser!.uid,
          type: 'entry',
          gateway: 'wallet',
          amount: totalFee,
          matchId: matchId,
          status: 'completed',
          title: `JOINED MATCH: ${tournamentData.title || tournamentData.displayId || '#000'} (${selectedSlots.length} Slots)`,
          createdAt: serverTimestamp()
        });
      });

      await loadUnlockedRoomCreds(matchId);
      onJoinSuccess(matchId);
      setShowSuccessModal(true);
      setCurrentStep('summary');
    } catch (error: any) {
      console.error('Registration failed:', error);
      const errorMsg = error.message || '';
      if (errorMsg === 'NOT_ENOUGH_BALANCE' || errorMsg.includes('Insufficient') || errorMsg.includes('balance')) {
        setErrorMessage('Insufficient wallet balance. Pay directly via Gateway / Manual UPI QR or add money to wallet.');
      } else {
        setErrorMessage(error instanceof Error ? error.message : 'Failed to join match');
      }
    } finally {
      setLoading(false);
    }
  };

  if (!matchData) {
    return (
      <div className="min-h-screen bg-[#070e20] flex flex-col items-center justify-center text-white">
        <Loader2 size={32} className="text-cyan-400 animate-spin mb-4" />
        <p className="text-xs font-black uppercase tracking-widest text-neutral-400">Loading Contest Positions...</p>
      </div>
    );
  }

  // Display calculations (Paid entry mandatory >= ₹1)
  const entryFeePerSlot = Math.max(1, Number(matchData.entryFee || 10));
  const totalAmount = entryFeePerSlot * Math.max(1, selectedSlots.length);
  const userBalance = ((user.wallet?.deposit || 0) + (user.wallet?.winnings || 0) + (user.wallet?.bonus || 0));
  const hasAutomatedGateway = Boolean(activeGateway && ['zapupi', 'cashfree'].includes(activeGateway.id));
  const qrImageSrc = activeGateway?.qrCodeUrl || '/assets/aistudio/IMG_20261208_121526_b905aa56.png';
  const teamLabel = matchData.mode ? `${matchData.mode} Match` : 'Solo Match';

  // ==========================================
  // STEP 5: SUCCESS SCREEN
  // ==========================================
  if (currentStep === 'success') {
    return (
      <div className="min-h-screen bg-white text-neutral-900 flex flex-col justify-between p-6 max-w-lg mx-auto select-none">
        <div className="flex-1 flex flex-col items-center justify-center text-center">
          {/* Large Circular Success / Check Icon */}
          <motion.div
            initial={{ scale: 0, rotate: -45 }}
            animate={{ scale: 1, rotate: 0 }}
            transition={{ type: 'spring', damping: 14, stiffness: 180 }}
            className="w-24 h-24 sm:w-28 sm:h-28 rounded-full bg-[#45c4a0] flex items-center justify-center text-white shadow-2xl shadow-emerald-400/40 mb-8"
          >
            <Check size={52} className="stroke-[3.5]" />
          </motion.div>

          {/* Tournament Title */}
          <h2 className="text-base sm:text-lg font-black uppercase tracking-tight text-neutral-900 px-4 max-w-xs leading-tight mb-2">
            {matchData.title || 'BR SOLO BATTLE'}
          </h2>

          {/* Subtitle */}
          <p className="text-sm font-bold text-[#45c4a0] tracking-wide">
            Match Joined Successfully
          </p>
        </div>

        {/* Large Full-Width HOME Button */}
        <div className="w-full pt-6">
          <button
            onClick={() => onPageChange(Page.HOME)}
            className="w-full py-4 bg-[#45c4a0] hover:bg-[#3db392] text-white rounded-xl text-base font-black tracking-wider uppercase shadow-lg shadow-emerald-500/25 active:scale-98 transition-all"
          >
            HOME
          </button>
        </div>
      </div>
    );
  }

  // ==========================================
  // STEP 2 & 4: JOINING MATCH SUMMARY SCREEN
  // ==========================================
  if (currentStep === 'summary') {
    return (
      <div className="min-h-screen bg-[#197843] text-white flex flex-col justify-between max-w-lg mx-auto select-none">
        {/* Header */}
        <header className="sticky top-0 z-40 bg-[#0a1835] border-b border-[#142850] px-4 py-3.5 flex items-center">
          <button
            onClick={() => setCurrentStep('select_position')}
            className="p-1 -ml-1 text-white hover:text-cyan-400 active:scale-95 transition-transform"
            aria-label="Back to positions"
          >
            <ChevronLeft size={26} className="stroke-[2.5]" />
          </button>
          <h1 className="text-base font-black uppercase tracking-tight text-white flex-1 text-center pr-6">
            JOINING MATCH
          </h1>
        </header>

        {/* Content Body */}
        <div className="p-4 sm:p-5 flex-1 flex flex-col justify-between">
          <div>
            {/* Top Wallet Card Summary */}
            <div className="flex items-center gap-3 sm:gap-4 mb-6 pt-2">
              <WalletIllustration />
              <div className="flex-1 space-y-1.5 text-xs sm:text-[13px]">
                <div className="flex items-center justify-between text-white font-bold">
                  <span className="opacity-90">CURRENT BALANCE:</span>
                  <span className="text-sm font-black">₹{userBalance.toFixed(2)}</span>
                </div>
                <div className="flex items-center justify-between text-white font-bold">
                  <span className="opacity-90">PER SLOT ENTRY FEE:</span>
                  <span className="text-sm font-black">₹{entryFeePerSlot}</span>
                </div>
                <div className="flex items-center justify-between text-white font-bold">
                  <span className="opacity-90">SELECTED SLOTS:</span>
                  <span className="text-sm font-black">{selectedSlots.length}</span>
                </div>
                <div className="flex items-center justify-between font-black pt-1 border-t border-white/20">
                  <span className="text-white">TOTAL AMOUNT:</span>
                  <span className="text-base font-black text-amber-300">₹{totalAmount}</span>
                </div>
              </div>
            </div>

            {/* Error Alert if any */}
            {errorMessage && (
              <div className="mb-4 p-3 bg-red-600/90 text-white rounded-xl text-xs font-bold flex items-center gap-2 shadow-lg">
                <AlertCircle size={16} className="shrink-0" />
                <span>{errorMessage}</span>
              </div>
            )}

            {/* Selected Position Table Card */}
            <div className="bg-white text-neutral-900 rounded-2xl overflow-hidden shadow-2xl mb-4">
              {/* Purple Top Banner */}
              <div className="bg-[#6320ee] text-white text-center py-2.5 px-4 font-black text-xs uppercase tracking-wider">
                SELECTED POSITION TABLE
              </div>

              {/* Table Column Headers */}
              <div className="grid grid-cols-3 text-center py-2.5 px-3 border-b border-neutral-100 text-[11px] font-bold text-neutral-500 uppercase tracking-wider">
                <div>TEAM</div>
                <div>POSITION</div>
                <div>IGN</div>
              </div>

              {/* Table Rows */}
              <div className="divide-y divide-neutral-100 max-h-[36vh] overflow-y-auto">
                {selectedSlots.map((slotNum, idx) => {
                  const currentSlotIgn = idx === 0 ? inGameName : teammateIGNs[idx - 1];
                  return (
                    <div key={slotNum} className="grid grid-cols-3 items-center text-center py-3 px-3">
                      {/* Team column */}
                      <span className="text-xs sm:text-[13px] font-bold text-neutral-800">
                        {teamLabel}
                      </span>

                      {/* Position column */}
                      <span className="text-sm font-black text-[#6320ee]">
                        {slotNum}
                      </span>

                      {/* IGN column */}
                      <div className="flex items-center justify-center">
                        {currentSlotIgn ? (
                          <button
                            onClick={() => openIgnModal(idx)}
                            className="text-xs sm:text-[13px] font-extrabold text-neutral-900 hover:text-blue-600 truncate max-w-[110px]"
                            title="Click to edit IGN"
                          >
                            {currentSlotIgn}
                          </button>
                        ) : (
                          <button
                            onClick={() => openIgnModal(idx)}
                            className="bg-[#111827] hover:bg-black text-white text-[10px] font-black uppercase tracking-wider px-3 py-1 rounded-full active:scale-95 transition-transform"
                          >
                            ADD IGN
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

            {/* Payment Method Selector */}
            <div className="bg-[#0a1835] border border-white/10 rounded-2xl p-4 space-y-3 shadow-xl">
              <div className="flex items-center justify-between">
                <p className="text-[11px] font-black uppercase tracking-wider text-emerald-300 flex items-center gap-1.5">
                  <ShieldCheck size={14} /> Paid Entry Checkout
                </p>
                <span className="text-[10px] font-black text-amber-300">₹{totalAmount}</span>
              </div>

              <div className="grid grid-cols-3 gap-2">
                {hasAutomatedGateway && (
                  <button
                    type="button"
                    onClick={() => setPaymentMethod('gateway')}
                    className={`py-2 px-2 rounded-xl text-[10px] font-black uppercase tracking-wider border flex flex-col items-center gap-1 transition-all ${
                      paymentMethod === 'gateway'
                        ? 'bg-[#6320ee] border-purple-400 text-white shadow-md'
                        : 'bg-[#050c1c] border-white/10 text-neutral-300'
                    }`}
                  >
                    <Zap size={14} />
                    <span>{activeGateway?.name || 'Gateway'}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setPaymentMethod('manual')}
                  className={`py-2 px-2 rounded-xl text-[10px] font-black uppercase tracking-wider border flex flex-col items-center gap-1 transition-all ${
                    paymentMethod === 'manual'
                      ? 'bg-[#6320ee] border-purple-400 text-white shadow-md'
                      : 'bg-[#050c1c] border-white/10 text-neutral-300'
                  }`}
                >
                  <QrCode size={14} />
                  <span>UPI QR + UTR</span>
                </button>

                <button
                  type="button"
                  onClick={() => setPaymentMethod('wallet')}
                  className={`py-2 px-2 rounded-xl text-[10px] font-black uppercase tracking-wider border flex flex-col items-center gap-1 transition-all ${
                    paymentMethod === 'wallet'
                      ? 'bg-[#6320ee] border-purple-400 text-white shadow-md'
                      : 'bg-[#050c1c] border-white/10 text-neutral-300'
                  }`}
                >
                  <Wallet size={14} />
                  <span>Wallet (₹{Math.floor(userBalance)})</span>
                </button>
              </div>

              {paymentMethod === 'gateway' && hasAutomatedGateway && (
                <div className="p-3 rounded-xl bg-[#050c1c] border border-purple-500/30 text-[11px] text-neutral-300 leading-relaxed">
                  Pay ₹{totalAmount} securely via <span className="text-white font-black">{activeGateway?.name}</span>. Your custom <span className="text-emerald-400 font-bold">Room ID & Password</span> will unlock automatically right after payment succeeds.
                </div>
              )}

              {paymentMethod === 'manual' && (
                <div className="p-3 rounded-xl bg-[#050c1c] border border-white/10 space-y-3">
                  <div className="flex items-center gap-3">
                    <div className="w-24 h-24 rounded-xl bg-white p-1.5 shrink-0 overflow-hidden">
                      <img
                        src={qrImageSrc}
                        alt="Manual UPI Payment QR"
                        className="w-full h-full object-contain"
                      />
                    </div>
                    <div className="text-[11px] space-y-1 text-neutral-300">
                      <p className="font-black text-white uppercase">Scan & Pay ₹{totalAmount}</p>
                      {activeGateway?.upiId && (
                        <p className="font-mono text-[10px] text-amber-300 break-all">UPI: {activeGateway.upiId}</p>
                      )}
                      <p className="text-[10px] text-neutral-400 leading-snug">
                        Enter your 12-digit UTR / Transaction ID below. Master Admin approval auto-unlocks Room ID & Password.
                      </p>
                    </div>
                  </div>
                  <div className="relative">
                    <Receipt size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400" />
                    <input
                      type="text"
                      value={utr}
                      onChange={(e) => setUtr(e.target.value)}
                      placeholder="Enter UTR / Transaction Reference ID"
                      className="w-full pl-9 pr-3 py-2.5 bg-[#0a1835] border border-white/15 rounded-xl text-xs font-mono font-bold text-white placeholder:text-neutral-500 outline-none focus:border-emerald-400"
                    />
                  </div>
                </div>
              )}

              {paymentMethod === 'wallet' && (
                <div className="p-3 rounded-xl bg-[#050c1c] border border-white/10 text-[11px] flex items-center justify-between">
                  <span className="text-neutral-300">
                    {userBalance >= totalAmount
                      ? `Instant pay from wallet balance (₹${userBalance.toFixed(2)})`
                      : `Insufficient balance (need ₹${(totalAmount - userBalance).toFixed(2)} more)`}
                  </span>
                  {userBalance < totalAmount && (
                    <button
                      type="button"
                      onClick={() => onPageChange(Page.ADD_MONEY)}
                      className="px-2.5 py-1 bg-emerald-500 text-black rounded-lg text-[10px] font-black uppercase shrink-0"
                    >
                      Add Money
                    </button>
                  )}
                </div>
              )}
            </div>

          {/* Bottom Actions & Footer Note */}
          <div className="pt-4">
            {/* CANCEL and PAY & JOIN Buttons */}
            <div className="flex items-center gap-3 mb-3">
              <button
                onClick={() => setCurrentStep('select_position')}
                disabled={loading}
                className="flex-1 py-3.5 bg-[#1f2937] hover:bg-[#111827] text-white rounded-xl font-black text-sm tracking-wider uppercase shadow-md active:scale-95 transition-transform"
              >
                CANCEL
              </button>

              <button
                onClick={() => {
                  if (paymentMethod === 'gateway') handleGatewayJoin();
                  else if (paymentMethod === 'manual') handleManualUpiJoin();
                  else handleFinalJoin();
                }}
                disabled={loading || (paymentMethod === 'wallet' && userBalance < totalAmount)}
                className="flex-1 py-3.5 bg-[#6320ee] hover:bg-[#5318d1] disabled:opacity-50 text-white rounded-xl font-black text-sm tracking-wider uppercase shadow-xl shadow-purple-950/40 active:scale-95 transition-transform flex items-center justify-center gap-2"
              >
                {loading ? (
                  <>
                    <Loader2 size={16} className="animate-spin" />
                    <span>PROCESSING...</span>
                  </>
                ) : paymentMethod === 'manual' ? (
                  <span>SUBMIT UTR (₹{totalAmount})</span>
                ) : (
                  <span>PAY ₹{totalAmount} & JOIN</span>
                )}
              </button>
            </div>

            {/* Helper Note */}
            <p className="text-[10px] text-center text-emerald-100 font-medium leading-relaxed px-2">
              Note - Room ID & Password unlock automatically once your payment is verified.
            </p>
          </div>
        </div>

        {/* STEP 3: IGN Modal Overlay */}
        <AnimatePresence>
          {ignModalOpen && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 z-50 flex items-center justify-center p-5 bg-black/80 backdrop-blur-xs"
              onClick={() => setIgnModalOpen(false)}
            >
              <motion.div
                initial={{ scale: 0.9, y: 20 }}
                animate={{ scale: 1, y: 0 }}
                exit={{ scale: 0.9, y: 20 }}
                className="w-full max-w-xs bg-white rounded-2xl overflow-hidden shadow-2xl"
                onClick={(e) => e.stopPropagation()}
              >
                {/* Modal Dark Navy Header */}
                <div className="bg-[#121c32] text-white text-center py-3.5 px-4 font-black text-sm uppercase tracking-wider">
                  JOIN MATCH
                </div>

                {/* Modal Body */}
                <div className="p-5 text-neutral-900">
                  <label className="block text-[11px] font-black uppercase text-neutral-700 tracking-wider mb-2">
                    ENTER IN GAME NAME {activeEditingSlotIndex > 0 ? `(PLAYER ${activeEditingSlotIndex + 1})` : ''}
                  </label>

                  {/* Input with User Icon */}
                  <div className="relative mb-3">
                    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-neutral-400">
                      <UserIcon size={18} />
                    </div>
                    <input
                      type="text"
                      value={tempIgn}
                      onChange={(e) => setTempIgn(e.target.value)}
                      placeholder="e.g. Mps thakur"
                      autoFocus
                      className="w-full pl-10 pr-3 py-2.5 border-2 border-neutral-300 focus:border-[#45c4a0] rounded-xl text-sm font-bold text-neutral-900 focus:outline-hidden transition-colors"
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') handleSaveIgnModal();
                      }}
                    />
                  </div>

                    {ignError && (
                      <p className="text-[11px] font-bold text-red-600 mb-2">{ignError}</p>
                    )}

                    <p className="text-[10px] text-neutral-500 font-medium leading-normal mb-5">
                      Make sure you have entered the exact case-sensitive in-game tag.
                    </p>

                  {/* Modal Action Buttons: CANCEL & JOIN */}
                  <div className="flex items-center gap-3">
                    <button
                      onClick={() => setIgnModalOpen(false)}
                      className="flex-1 py-2.5 bg-[#ef4444] hover:bg-[#dc2626] text-white rounded-xl text-xs font-black uppercase tracking-wider active:scale-95 transition-transform"
                    >
                      CANCEL
                    </button>
                    <button
                      onClick={handleSaveIgnModal}
                      className="flex-1 py-2.5 bg-[#45c4a0] hover:bg-[#3db392] text-white rounded-xl text-xs font-black uppercase tracking-wider active:scale-95 transition-transform"
                    >
                      JOIN
                    </button>
                  </div>
                </div>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* STEP 5: SUCCESS POP-UP MODAL */}
        <AnimatePresence>
          {showSuccessModal && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-sm"
              onClick={() => onPageChange(Page.HOME)}
            >
              <motion.div
                initial={{ scale: 0.8, opacity: 0, y: 25 }}
                animate={{ scale: 1, opacity: 1, y: 0 }}
                exit={{ scale: 0.8, opacity: 0, y: 20 }}
                transition={{ type: 'spring', damping: 20, stiffness: 300 }}
                className="w-full max-w-sm bg-[#0a1835] border border-emerald-500/40 rounded-3xl p-6 text-white shadow-2xl shadow-emerald-500/20 text-center relative overflow-hidden"
                onClick={(e) => e.stopPropagation()}
              >
                {/* Decorative Top Accent Glow */}
                <div className="absolute -top-16 -left-16 w-32 h-32 bg-emerald-500/20 rounded-full blur-2xl pointer-events-none" />
                <div className="absolute -top-16 -right-16 w-32 h-32 bg-cyan-500/20 rounded-full blur-2xl pointer-events-none" />

                {/* Close Button */}
                <button
                  onClick={() => onPageChange(Page.HOME)}
                  className="absolute top-4 right-4 p-1.5 text-neutral-400 hover:text-white bg-white/5 rounded-full transition-colors"
                >
                  <X size={18} />
                </button>

                {/* Pulsing Animated Check Icon */}
                <div className="relative mb-5 flex items-center justify-center mt-2">
                  <div className="absolute w-20 h-20 rounded-full bg-[#45c4a0]/25 animate-ping opacity-60 pointer-events-none" />
                  <div className="relative w-16 h-16 rounded-full bg-gradient-to-tr from-[#2da380] to-[#45c4a0] flex items-center justify-center text-white shadow-xl shadow-emerald-500/40 border border-emerald-300/40">
                    <Check size={36} className="stroke-[3.5]" />
                  </div>
                </div>

                {/* Success Title & Subtitle */}
                <div className="inline-flex items-center gap-1.5 px-3 py-1 bg-emerald-500/15 border border-emerald-500/30 rounded-full text-[10px] font-black text-emerald-400 uppercase tracking-widest mb-2">
                  <Sparkles size={12} />
                  <span>REGISTRATION CONFIRMED</span>
                </div>

                <h2 className="text-lg sm:text-xl font-black uppercase tracking-tight text-white mb-1">
                  MATCH JOINED SUCCESSFULLY!
                </h2>
                <p className="text-xs text-neutral-300 font-medium mb-5 px-2">
                  You are registered for <span className="text-white font-bold">{matchData.title || 'BR SOLO BATTLE'}</span>. Get ready for battle!
                </p>

                {/* Match Summary Receipt Card */}
                <div className="bg-[#050c1c] border border-white/10 rounded-2xl p-4 text-left space-y-2.5 mb-4 text-xs">
                  <div className="flex items-center justify-between border-b border-white/5 pb-2">
                    <span className="text-neutral-400 font-bold text-[11px] uppercase">Contest</span>
                    <span className="font-extrabold text-white truncate max-w-[170px]">{matchData.title || 'BR BATTLE'}</span>
                  </div>
                  {selectedSlots.length > 0 && (
                    <div className="flex items-center justify-between border-b border-white/5 pb-2">
                      <span className="text-neutral-400 font-bold text-[11px] uppercase">Booked Position</span>
                      <span className="font-black text-emerald-400">Position #{selectedSlots.join(', #')}</span>
                    </div>
                  )}
                  {inGameName && (
                    <div className="flex items-center justify-between border-b border-white/5 pb-2">
                      <span className="text-neutral-400 font-bold text-[11px] uppercase">In-Game Name</span>
                      <span className="font-extrabold text-cyan-300 truncate max-w-[150px]">{inGameName}</span>
                    </div>
                  )}
                  <div className="flex items-center justify-between">
                    <span className="text-neutral-400 font-bold text-[11px] uppercase">Entry Fee Paid</span>
                    <span className="font-black text-amber-300">₹{totalAmount}</span>
                  </div>
                </div>

                {/* Unlocked Custom Room Credentials */}
                <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-2xl p-4 text-left space-y-2 mb-5">
                  <div className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider text-emerald-400">
                    <Key size={13} />
                    <span>Custom Room Credentials</span>
                  </div>
                  {unlockedCreds && (unlockedCreds.roomId || unlockedCreds.roomPassword) ? (
                    <div className="space-y-2 text-xs">
                      <div className="flex items-center justify-between bg-black/40 px-3 py-2 rounded-xl">
                        <span className="text-neutral-400 font-bold">Room ID:</span>
                        <button
                          type="button"
                          onClick={() => handleCopyCred(unlockedCreds.roomId, 'id')}
                          className="font-mono font-black text-amber-300 flex items-center gap-1.5"
                        >
                          <span>{unlockedCreds.roomId}</span>
                          {copiedField === 'id' ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />}
                        </button>
                      </div>
                      <div className="flex items-center justify-between bg-black/40 px-3 py-2 rounded-xl">
                        <span className="text-neutral-400 font-bold">Password:</span>
                        <button
                          type="button"
                          onClick={() => handleCopyCred(unlockedCreds.roomPassword, 'pass')}
                          className="font-mono font-black text-emerald-300 flex items-center gap-1.5"
                        >
                          <span>{unlockedCreds.roomPassword}</span>
                          {copiedField === 'pass' ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />}
                        </button>
                      </div>
                      {unlockedCreds.roomNotes && (
                        <p className="text-[10px] text-neutral-300 leading-snug pt-0.5">{unlockedCreds.roomNotes}</p>
                      )}
                    </div>
                  ) : (
                    <p className="text-[11px] text-neutral-300 leading-snug">
                      Room ID & Password will unlock here and on Match Details automatically once announced by Admin.
                    </p>
                  )}
                </div>

                {/* Action Buttons */}
                <div className="space-y-2.5">
                  <button
                    onClick={() => onPageChange(Page.MATCH_DETAILS, matchId)}
                    className="w-full py-3.5 bg-[#45c4a0] hover:bg-[#3db392] text-white rounded-xl font-black text-xs uppercase tracking-wider shadow-lg shadow-emerald-500/25 active:scale-95 transition-transform"
                  >
                    OPEN MATCH DETAILS
                  </button>

                  <button
                    onClick={() => onPageChange(Page.TOURNAMENTS, matchData.gameId)}
                    className="w-full py-3 bg-[#111f3d] hover:bg-[#182a52] text-neutral-300 hover:text-white rounded-xl font-black text-xs uppercase tracking-wider border border-white/10 active:scale-95 transition-transform"
                  >
                    VIEW CONTESTS
                  </button>
                </div>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* MANUAL UPI UTR PENDING MODAL */}
        <AnimatePresence>
          {pendingApprovalReceipt && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-sm"
              onClick={() => onPageChange(Page.TOURNAMENTS, matchData.gameId)}
            >
              <motion.div
                initial={{ scale: 0.9, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ scale: 0.9, opacity: 0 }}
                className="w-full max-w-sm bg-[#0a1835] border border-amber-500/40 rounded-3xl p-6 text-white shadow-2xl text-center space-y-4"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="w-14 h-14 rounded-full bg-amber-500/20 border border-amber-500/40 text-amber-400 flex items-center justify-center mx-auto">
                  <Clock size={28} />
                </div>
                <h3 className="text-lg font-black uppercase tracking-tight">Payment Pending Verification</h3>
                <p className="text-xs text-neutral-300 leading-relaxed">
                  UTR <span className="font-mono font-black text-amber-300">{pendingApprovalReceipt.utr}</span> for ₹{pendingApprovalReceipt.amount} has been submitted. Once Master Admin approves your payment, your slot & Custom Room ID/Password will unlock automatically.
                </p>
                <button
                  onClick={() => onPageChange(Page.MATCH_DETAILS, matchId)}
                  className="w-full py-3.5 bg-amber-500 hover:bg-amber-600 text-black rounded-xl font-black text-xs uppercase tracking-wider"
                >
                  GO TO MATCH DETAILS
                </button>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    );
  }

  // ==========================================
  // STEP 1: SELECT MATCH POSITION SCREEN
  // ==========================================
  const positions = Array.from({ length: totalSlots }, (_, i) => i + 1);

  return (
    <div className="min-h-screen bg-[#070e20] text-white flex flex-col justify-between max-w-lg mx-auto select-none">
      {/* 1. Header (Dark Navy Header with Match Title) */}
      <header className="sticky top-0 z-40 bg-[#0a1835] border-b border-[#142850] px-4 py-3.5 flex items-center">
        <button
          onClick={() => onPageChange(Page.TOURNAMENTS, matchData.gameId)}
          className="p-1 -ml-1 text-white hover:text-cyan-400 active:scale-95 transition-transform"
          aria-label="Back to tournaments"
        >
          <ChevronLeft size={26} className="stroke-[2.5]" />
        </button>
        <h1 className="text-sm sm:text-base font-black uppercase tracking-tight text-white flex-1 text-center pr-6 truncate">
          {matchData.title || 'BR SOLO BATTLE'}
        </h1>
      </header>

      {/* 2. Positions Area */}
      <div className="p-4 sm:p-5 flex-1 flex flex-col">
        {/* Mint/Teal Header Banner */}
        <div className="bg-[#45c4a0] text-white text-center py-2.5 px-4 font-black text-xs sm:text-sm uppercase tracking-wider rounded-t-2xl shadow-md">
          SELECT MATCH POSITION
        </div>

        {/* 4-Column Positions Card Grid */}
        <div className="bg-white text-neutral-900 rounded-b-2xl p-4 sm:p-5 shadow-2xl flex-1 max-h-[68vh] overflow-y-auto">
          <div className="grid grid-cols-4 gap-2.5 sm:gap-3.5">
            {positions.map((pos) => {
              const isOccupied = takenSlots.includes(pos);
              const isSelected = selectedSlots.includes(pos);

              return (
                <div
                  key={pos}
                  onClick={() => toggleSlot(pos)}
                  className={`flex items-center justify-between px-2.5 py-2.5 rounded-lg border transition-all select-none ${
                    isOccupied
                      ? 'bg-neutral-100 border-neutral-200 cursor-not-allowed opacity-60'
                      : isSelected
                      ? 'bg-emerald-50 border-[#45c4a0] shadow-sm cursor-pointer'
                      : 'bg-white border-neutral-200 hover:border-neutral-400 cursor-pointer active:scale-95'
                  }`}
                >
                  {/* Position Number on Left */}
                  <span className={`text-xs sm:text-sm font-bold ${
                    isOccupied ? 'text-neutral-400' : isSelected ? 'text-[#45c4a0] font-black' : 'text-neutral-700'
                  }`}>
                    {pos}
                  </span>

                  {/* Square Slot Indicator on Right */}
                  <div
                    className={`w-5 h-5 rounded-[4px] flex items-center justify-center shrink-0 transition-all ${
                      isOccupied
                        ? 'bg-neutral-300 border-2 border-neutral-300'
                        : isSelected
                        ? 'bg-[#45c4a0] border-2 border-[#45c4a0] text-white shadow-xs'
                        : 'border-2 border-neutral-300 bg-white'
                    }`}
                  >
                    {isSelected && <Check size={13} className="stroke-[3.5]" />}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* 3. Bottom Large JOIN NOW Button */}
      <div className="p-4 sm:p-5 bg-[#0a1835] border-t border-[#142850]">
        <button
          onClick={handleProceedToSummary}
          disabled={selectedSlots.length === 0}
          className={`w-full py-4 rounded-xl text-base font-black uppercase tracking-wider shadow-lg transition-all ${
            selectedSlots.length > 0
              ? 'bg-[#45c4a0] hover:bg-[#3db392] text-white shadow-emerald-500/25 active:scale-98 cursor-pointer'
              : 'bg-neutral-700 text-neutral-400 cursor-not-allowed opacity-60'
          }`}
        >
          JOIN NOW
        </button>
      </div>

      {/* SUCCESS POP-UP MODAL OVERLAY */}
      <AnimatePresence>
        {showSuccessModal && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-sm"
            onClick={() => onPageChange(Page.HOME)}
          >
            <motion.div
              initial={{ scale: 0.8, opacity: 0, y: 25 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.8, opacity: 0, y: 20 }}
              transition={{ type: 'spring', damping: 20, stiffness: 300 }}
              className="w-full max-w-sm bg-[#0a1835] border border-emerald-500/40 rounded-3xl p-6 text-white shadow-2xl shadow-emerald-500/20 text-center relative overflow-hidden"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Decorative Top Accent Glow */}
              <div className="absolute -top-16 -left-16 w-32 h-32 bg-emerald-500/20 rounded-full blur-2xl pointer-events-none" />
              <div className="absolute -top-16 -right-16 w-32 h-32 bg-cyan-500/20 rounded-full blur-2xl pointer-events-none" />

              {/* Close Button */}
              <button
                onClick={() => onPageChange(Page.HOME)}
                className="absolute top-4 right-4 p-1.5 text-neutral-400 hover:text-white bg-white/5 rounded-full transition-colors"
              >
                <X size={18} />
              </button>

              {/* Pulsing Animated Check Icon */}
              <div className="relative mb-5 flex items-center justify-center mt-2">
                <div className="absolute w-20 h-20 rounded-full bg-[#45c4a0]/25 animate-ping opacity-60 pointer-events-none" />
                <div className="relative w-16 h-16 rounded-full bg-gradient-to-tr from-[#2da380] to-[#45c4a0] flex items-center justify-center text-white shadow-xl shadow-emerald-500/40 border border-emerald-300/40">
                  <Check size={36} className="stroke-[3.5]" />
                </div>
              </div>

              {/* Success Title & Subtitle */}
              <div className="inline-flex items-center gap-1.5 px-3 py-1 bg-emerald-500/15 border border-emerald-500/30 rounded-full text-[10px] font-black text-emerald-400 uppercase tracking-widest mb-2">
                <Sparkles size={12} />
                <span>REGISTRATION CONFIRMED</span>
              </div>

              <h2 className="text-lg sm:text-xl font-black uppercase tracking-tight text-white mb-1">
                MATCH JOINED SUCCESSFULLY!
              </h2>
              <p className="text-xs text-neutral-300 font-medium mb-5 px-2">
                You are registered for <span className="text-white font-bold">{matchData.title || 'BR SOLO BATTLE'}</span>. Get ready for battle!
              </p>

              {/* Match Summary Receipt Card */}
              <div className="bg-[#050c1c] border border-white/10 rounded-2xl p-4 text-left space-y-2.5 mb-4 text-xs">
                <div className="flex items-center justify-between border-b border-white/5 pb-2">
                  <span className="text-neutral-400 font-bold text-[11px] uppercase">Contest</span>
                  <span className="font-extrabold text-white truncate max-w-[170px]">{matchData.title || 'BR BATTLE'}</span>
                </div>
                {selectedSlots.length > 0 && (
                  <div className="flex items-center justify-between border-b border-white/5 pb-2">
                    <span className="text-neutral-400 font-bold text-[11px] uppercase">Booked Position</span>
                    <span className="font-black text-emerald-400">Position #{selectedSlots.join(', #')}</span>
                  </div>
                )}
                {inGameName && (
                  <div className="flex items-center justify-between border-b border-white/5 pb-2">
                    <span className="text-neutral-400 font-bold text-[11px] uppercase">In-Game Name</span>
                    <span className="font-extrabold text-cyan-300 truncate max-w-[150px]">{inGameName}</span>
                  </div>
                )}
                <div className="flex items-center justify-between">
                  <span className="text-neutral-400 font-bold text-[11px] uppercase">Entry Fee Paid</span>
                  <span className="font-black text-amber-300">₹{totalAmount}</span>
                </div>
              </div>

              {/* Unlocked Custom Room Credentials */}
              <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-2xl p-4 text-left space-y-2 mb-5">
                <div className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider text-emerald-400">
                  <Key size={13} />
                  <span>Custom Room Credentials</span>
                </div>
                {unlockedCreds && (unlockedCreds.roomId || unlockedCreds.roomPassword) ? (
                  <div className="space-y-2 text-xs">
                    <div className="flex items-center justify-between bg-black/40 px-3 py-2 rounded-xl">
                      <span className="text-neutral-400 font-bold">Room ID:</span>
                      <button
                        type="button"
                        onClick={() => handleCopyCred(unlockedCreds.roomId, 'id')}
                        className="font-mono font-black text-amber-300 flex items-center gap-1.5"
                      >
                        <span>{unlockedCreds.roomId}</span>
                        {copiedField === 'id' ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />}
                      </button>
                    </div>
                    <div className="flex items-center justify-between bg-black/40 px-3 py-2 rounded-xl">
                      <span className="text-neutral-400 font-bold">Password:</span>
                      <button
                        type="button"
                        onClick={() => handleCopyCred(unlockedCreds.roomPassword, 'pass')}
                        className="font-mono font-black text-emerald-300 flex items-center gap-1.5"
                      >
                        <span>{unlockedCreds.roomPassword}</span>
                        {copiedField === 'pass' ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />}
                      </button>
                    </div>
                    {unlockedCreds.roomNotes && (
                      <p className="text-[10px] text-neutral-300 leading-snug pt-0.5">{unlockedCreds.roomNotes}</p>
                    )}
                  </div>
                ) : (
                  <p className="text-[11px] text-neutral-300 leading-snug">
                    Room ID & Password will unlock here automatically once announced by Admin.
                  </p>
                )}
              </div>

              {/* Action Buttons */}
              <div className="space-y-2.5">
                <button
                  onClick={() => onPageChange(Page.MATCH_DETAILS, matchId)}
                  className="w-full py-3.5 bg-[#45c4a0] hover:bg-[#3db392] text-white rounded-xl font-black text-xs uppercase tracking-wider shadow-lg shadow-emerald-500/25 active:scale-95 transition-transform"
                >
                  OPEN MATCH DETAILS
                </button>

                <button
                  onClick={() => onPageChange(Page.TOURNAMENTS, matchData.gameId)}
                  className="w-full py-3 bg-[#111f3d] hover:bg-[#182a52] text-neutral-300 hover:text-white rounded-xl font-black text-xs uppercase tracking-wider border border-white/10 active:scale-95 transition-transform"
                >
                  VIEW CONTESTS
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* VERIFYING PAYMENT OVERLAY */}
      <AnimatePresence>
        {verifyingPayment && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-sm"
          >
            <div className="bg-[#0a1835] border border-emerald-500/30 rounded-3xl p-6 text-center max-w-xs w-full space-y-3">
              <Loader2 size={32} className="text-emerald-400 animate-spin mx-auto" />
              <p className="text-xs font-black uppercase tracking-wider text-white">Verifying Payment...</p>
              <p className="text-[11px] text-neutral-400">Confirming your slot & unlocking Room ID and Password.</p>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {errorMessage && currentStep === 'select_position' && (
        <div className="fixed top-16 left-1/2 -translate-x-1/2 w-[90%] max-w-sm z-50 p-3 bg-red-600 text-white rounded-xl text-xs font-bold flex items-center justify-between gap-2 shadow-xl">
          <span>{errorMessage}</span>
          <button onClick={() => setErrorMessage(null)}><X size={14} /></button>
        </div>
      )}
    </div>
  );
}
