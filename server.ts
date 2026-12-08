import express from "express";
import { createServer as createViteServer } from "vite";
import path from "path";
import { fileURLToPath } from "url";
import { Cashfree } from "cashfree-pg";
import { initializeApp, getApps, getApp, cert } from "firebase-admin/app";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { getAuth } from "firebase-admin/auth";
import cors from "cors";
import crypto from "crypto";
import dotenv from "dotenv";
import fs from "fs";
import dns from "dns/promises";
import axios from "axios";
import nodemailer from "nodemailer";
import { validateHumanEmail, validateHumanPhone } from "./src/utils/contactValidation";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load Firebase Config
const firebaseConfig = JSON.parse(fs.readFileSync(path.join(__dirname, "firebase-applet-config.json"), "utf8"));

// Set project ID in environment if not present
const preferredProjectId = firebaseConfig.projectId;
if (!process.env.GOOGLE_CLOUD_PROJECT && preferredProjectId) {
  process.env.GOOGLE_CLOUD_PROJECT = preferredProjectId;
}

// Initialize Firebase Admin (supports FIREBASE_SERVICE_ACCOUNT_KEY JSON or ADC)
let app: any;
let hasExplicitServiceAccount = false;
try {
  if (getApps().length === 0) {
    const rawSa = process.env.FIREBASE_SERVICE_ACCOUNT_KEY?.trim();
    if (rawSa && rawSa.startsWith("{")) {
      const sa = JSON.parse(rawSa);
      app = initializeApp({
        credential: cert(sa),
        projectId: sa.project_id || preferredProjectId
      });
      hasExplicitServiceAccount = true;
      console.log(`[Firebase Admin] Initialized with Service Account for Project ID: ${sa.project_id || preferredProjectId}`);
    } else {
      app = initializeApp({
        projectId: preferredProjectId
      });
      console.log(`[Firebase Admin] Initialized with Project ID: ${preferredProjectId}`);
    }
  } else {
    app = getApp();
  }
} catch (e: any) {
  console.warn("[Firebase Admin] Initialization failed, falling back to default:", e.message);
  try {
    app = initializeApp();
  } catch (e2: any) {
    console.error("[Firebase Admin] Critical: All initialization attempts failed:", e2.message);
  }
}

// Get reference to the specific Firestore database
let firestore: any;
const databaseId = firebaseConfig.firestoreDatabaseId || "(default)";
try {
  // Use the app and databaseId explicitly
  firestore = getFirestore(app, databaseId);
  console.log(`[Firebase Admin] Firestore instance created for database: ${databaseId}`);
} catch (e: any) {
  console.error("[Firebase Admin] Critical Firestore Init Error:", e.message);
  // Last ditch attempt
  try {
    firestore = getFirestore();
  } catch (e2) {
    console.error("[Firebase Admin] Firestore fallback failed");
  }
}

// Self-seeding Admins and Initial Config
async function seedInitialData() {
  if (!firestore) {
    console.warn("[Firebase Admin] Skipping seeding: Firestore not initialized");
    return;
  }

  try {
    // Basic connectivity test
    console.log(`[Firebase Admin] Testing connectivity to database: ${databaseId}...`);
    // Attempt a lightweight read
    await firestore.collection('paymentSettings').limit(1).get();
    console.log("[Firebase Admin] Connectivity successful.");
  } catch (err: any) {
    // Fail gracefully if permissions are missing
    if (err.message.includes('PERMISSION_DENIED')) {
      console.info("[Firebase Admin] DB connectivity restricted (Permission Denied). Environment variable fallbacks will be used.");
    } else {
      console.warn(`[Firebase Admin] Connectivity test suppressed:`, err.message);
    }
    return; // Stop seeding if connectivity fails
  }
  
  try {
    const configuredAdminEmail = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
    if (configuredAdminEmail) {
      console.log("[Firebase Admin] Seeding configured admin permissions...");
      await firestore.collection('admins').doc(configuredAdminEmail).set({
        role: 'super_admin',
        updatedAt: FieldValue.serverTimestamp()
      }, { merge: true });
    }

    // Ensure Cashfree structure exists
    const cashfreeDoc = await firestore.collection('paymentSettings').doc('cashfree').get();
    if (!cashfreeDoc.exists) {
      await firestore.collection('paymentSettings').doc('cashfree').set({
        name: 'Cashfree PG',
        id: 'cashfree',
        isActive: false, // Deactivated in favor of ZapUPI
        isProduction: process.env.CASHFREE_ENV === 'PRODUCTION',
        apiKey: process.env.CASHFREE_CLIENT_ID || '',
        secretKey: process.env.CASHFREE_CLIENT_SECRET || '',
        webhookSecret: process.env.CASHFREE_WEBHOOK_SECRET || '',
        updatedAt: FieldValue.serverTimestamp()
      });
      console.log("[Firebase Admin] Seeded default Cashfree setting (Inactive)");
    }

    const zapupiDoc = await firestore.collection('paymentSettings').doc('zapupi').get();
    if (!zapupiDoc.exists) {
      await firestore.collection('paymentSettings').doc('zapupi').set({
        name: 'ZapUPI',
        id: 'zapupi',
        isActive: true, // Activated by default
        isProduction: process.env.ZAPUPI_ENV === 'LIVE',
        apiKey: process.env.ZAPUPI_API_KEY || '',
        updatedAt: FieldValue.serverTimestamp()
      });
      console.log("[Firebase Admin] Seeded default ZapUPI setting (Active)");
    } else {
      // If it exists, ensure it's active as requested
      await firestore.collection('paymentSettings').doc('zapupi').update({
        isActive: true,
        updatedAt: FieldValue.serverTimestamp()
      });
      // Deactivate Cashfree to ensure ZapUPI is the only active one
      await firestore.collection('paymentSettings').doc('cashfree').update({
        isActive: false
      }).catch(() => {});
    }
  } catch (err) {
    console.error("[Firebase Admin] Seeding failed:", err);
  }
}

seedInitialData();

async function startServer() {
  const serverApp = express();
  const PORT = 3000;

  const publicCors = cors();
  serverApp.use((req, res, next) => {
    if (
      req.path.startsWith("/api/admin/") ||
      req.path.startsWith("/api/matches/") ||
      req.path.startsWith("/api/auth/")
    ) {
      return next();
    }
    return publicCors(req, res, next);
  });
  
  // API Request Logger
  serverApp.use("/api/*", (req, res, next) => {
    console.log(`[API Request] ${req.method} ${req.path}`);
    next();
  });
  
  // Ensure uploads directory exists
  const uploadsDir = path.join(process.cwd(), "public", "uploads");
  if (!fs.existsSync(uploadsDir)) {
    try {
      fs.mkdirSync(uploadsDir, { recursive: true });
    } catch (e) {
      console.warn("[Uploads] Could not create public/uploads folder:", e);
    }
  }

  // Serve uploads statically
  serverApp.use("/uploads", express.static(uploadsDir));
  serverApp.use("/public/uploads", express.static(uploadsDir));
  
  // Middleware to capture raw body for webhook verification and support large uncompressed image uploads
  serverApp.use(express.json({
    limit: "50mb",
    verify: (req: any, res, buf) => {
      req.rawBody = buf.toString();
    }
  }));
  serverApp.use(express.urlencoded({ limit: "50mb", extended: true }));

// Helper to get active gateway config with environment variable fallback
  let lastAdminErrorTime = 0;
  async function getActiveGateway() {
    // 1. Prepare fallback config from environment variables
    const fallbackConfig = {
      id: "cashfree",
      name: "Cashfree (Fallback)",
      isActive: true,
      apiKey: process.env.CASHFREE_CLIENT_ID,
      secretKey: process.env.CASHFREE_CLIENT_SECRET,
      webhookSecret: process.env.CASHFREE_WEBHOOK_SECRET || process.env.CASHFREE_CLIENT_SECRET,
      isProduction: process.env.CASHFREE_ENV === "PRODUCTION"
    };

    const zapupiConfig = {
      id: "zapupi",
      name: "ZapUPI",
      isActive: true,
      apiKey: process.env.ZAPUPI_API_KEY,
      isProduction: process.env.ZAPUPI_ENV === "LIVE"
    };

    try {
      // Try Admin SDK first (using the specific databaseId reference)
      // If we are getting PERMISSION_DENIED, the service account lacks rights to this specific DB instance
      const snap = await firestore.collection('paymentSettings').where('isActive', '==', true).limit(1).get();
      if (!snap.empty) {
        return { id: snap.docs[0].id, ...snap.docs[0].data() } as any;
      }
      
      const zapupiDoc = await firestore.collection('paymentSettings').doc('zapupi').get();
      if (zapupiDoc.exists && zapupiDoc.data()?.apiKey && zapupiDoc.data()?.isActive) {
        return { id: 'zapupi', ...zapupiDoc.data() } as any;
      }
    } catch (adminErr: any) {
      if (adminErr.message?.includes('PERMISSION_DENIED')) {
        // Expected if service account is restricted
      } else {
        const now = Date.now();
        if (now - lastAdminErrorTime > 300000) { // Log once per 5 minutes
           console.warn("[Firebase Admin] Payment settings fetch restricted:", adminErr.message);
           lastAdminErrorTime = now;
        }
      }
    }

    // Try Firestore REST API fallback without opening persistent gRPC streams
    try {
      const restUrl = `https://firestore.googleapis.com/v1/projects/${preferredProjectId}/databases/${encodeURIComponent(databaseId)}/documents:runQuery?key=${firebaseConfig.apiKey}`;
      const restRes = await axios.post(
        restUrl,
        {
          structuredQuery: {
            from: [{ collectionId: 'paymentSettings' }],
            where: {
              fieldFilter: {
                field: { fieldPath: 'isActive' },
                op: 'EQUAL',
                value: { booleanValue: true }
              }
            },
            limit: 1
          }
        },
        { timeout: 4000 }
      );
      const docEntry = Array.isArray(restRes.data)
        ? restRes.data.find((item: any) => item?.document?.fields)
        : null;
      if (docEntry?.document) {
        const docNameParts = String(docEntry.document.name || '').split('/');
        const docId = docNameParts[docNameParts.length - 1];
        const fields = docEntry.document.fields || {};
        return {
          id: docId,
          name: fields.name?.stringValue || docId,
          isActive: Boolean(fields.isActive?.booleanValue),
          isProduction: Boolean(fields.isProduction?.booleanValue),
          upiId: fields.upiId?.stringValue || '',
          qrCodeUrl: fields.qrCodeUrl?.stringValue || ''
        };
      }
    } catch {
      // Fall back cleanly to environment variables below
    }

    // Final fallback: Use environment variables if at least client ID exists
    if (zapupiConfig.apiKey && process.env.ZAPUPI_API_KEY) {
      console.log("[ZapUPI] Using environment variable fallback for configuration.");
      return zapupiConfig;
    }

    if (fallbackConfig.apiKey && fallbackConfig.secretKey) {
      console.log("[Cashfree] Using environment variable fallback for configuration.");
      return fallbackConfig;
    }

    return null;
  }

  // Public sanitized active payment gateway metadata endpoint
  serverApp.get("/api/payment-gateway/active", async (_req, res) => {
    try {
      const config: any = await getActiveGateway();
      if (!config) {
        return res.json({ gateway: null });
      }
      return res.json({
        gateway: {
          id: config.id,
          name: config.name || config.id,
          isActive: Boolean(config.isActive),
          isProduction: Boolean(config.isProduction),
          ...(config.upiId ? { upiId: config.upiId } : {}),
          ...(config.qrCodeUrl ? { qrCodeUrl: config.qrCodeUrl } : {}),
        },
      });
    } catch (err: any) {
      console.warn("[Payment Gateway] Failed to resolve active gateway:", err.message);
      return res.json({ gateway: null });
    }
  });

  // Uncompressed Original-Quality Image Upload Endpoint
  serverApp.post("/api/upload-image", async (req, res) => {
    try {
      const { imageBase64, filename } = req.body;
      if (!imageBase64) {
        return res.status(400).json({ error: "Missing image data" });
      }

      // If ImgBB API Key is configured, upload original high-res image to ImgBB
      const imgbbKey = process.env.IMGBB_API_KEY || process.env.IMAGEBB_API_KEY || process.env.VITE_IMGBB_API_KEY;
      if (imgbbKey) {
        try {
          const rawBase64 = imageBase64.includes(",") ? imageBase64.split(",")[1] : imageBase64;
          const formData = new URLSearchParams();
          formData.append("image", rawBase64);
          
          const imgbbRes = await axios.post(`https://api.imgbb.com/1/upload?key=${imgbbKey}`, formData.toString(), {
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            timeout: 30000
          });
          if (imgbbRes.data?.data?.url) {
            console.log(`[Upload] Image uploaded to ImgBB at full original quality: ${imgbbRes.data.data.url}`);
            return res.json({ url: imgbbRes.data.data.url });
          }
        } catch (imgbbErr: any) {
          console.warn("[Upload] ImgBB upload failed, saving to local static storage:", imgbbErr.message);
        }
      }

      // Save raw uncompressed image directly to uploads folder
      let ext = "png";
      let base64Data = imageBase64;
      if (imageBase64.startsWith("data:")) {
        const match = imageBase64.match(/^data:image\/([a-zA-Z0-9+]+);base64,(.+)$/);
        if (match) {
          ext = match[1] === "jpeg" ? "jpg" : match[1];
          base64Data = match[2];
        }
      } else if (filename && filename.includes(".")) {
        ext = filename.split(".").pop().toLowerCase();
      }

      const safeName = `match_${Date.now()}_${Math.random().toString(36).substring(2, 7)}.${ext}`;
      const filePath = path.join(uploadsDir, safeName);
      
      fs.writeFileSync(filePath, Buffer.from(base64Data, "base64"));
      const directUrl = `/uploads/${safeName}`;
      console.log(`[Upload] Image saved locally at 100% original quality: ${directUrl}`);
      
      return res.json({ url: directUrl });
    } catch (error: any) {
      console.error("[Upload] Error saving uncompressed image:", error.message);
      return res.status(500).json({ error: "Failed to upload image" });
    }
  });

  // Cashfree Order Creation
  serverApp.post("/api/cashfree/create-order", async (req, res) => {
    try {
      console.log("Creating Cashfree order - Route hit successfully");
      const { amount, userId, customerName, customerEmail, customerPhone } = req.body;
      
      if (!amount || amount <= 0) {
        return res.status(400).json({ error: "Invalid amount" });
      }

      const config: any = await getActiveGateway();
      
      const isCashfree = config && (config.id === 'cashfree' || config.name?.toLowerCase().includes('cashfree'));
      
      if (!config || !isCashfree) {
        return res.status(400).json({ error: "Cashfree is not configured or active. Go to Admin -> Payment -> Activate Cashfree." });
      }

      const clientId = config.apiKey || process.env.CASHFREE_CLIENT_ID;
      const clientSecret = config.secretKey || process.env.CASHFREE_CLIENT_SECRET;
      
      if (!clientId || !clientSecret) {
        console.error("[Cashfree] Missing credentials in Firestore config!");
        return res.status(500).json({ error: "Cashfree credentials are missing in Admin settings." });
      }

      const isProd = config.isProduction || (clientId && !clientId.includes('TEST'));
      const environment = isProd ? "PRODUCTION" : "SANDBOX";

      (Cashfree as any).XClientId = clientId;
      (Cashfree as any).XClientSecret = clientSecret;
      (Cashfree as any).XEnvironment = isProd ? (Cashfree as any).Environment.PRODUCTION : (Cashfree as any).Environment.SANDBOX;

      // Determine base URL, prioritizing APP_URL then Vercel's x-forwarded-host
      let baseUrlFull = process.env.APP_URL;
      
      if (!baseUrlFull) {
        const publicHost = req.headers['x-forwarded-host'] || req.headers.host;
        const protocol = req.headers['x-forwarded-proto'] || 'https';
        baseUrlFull = `${protocol}://${publicHost}`;
      }
      
      // Ensure no trailing slash
      baseUrlFull = baseUrlFull.replace(/\/$/, "");

      const orderId = `order_${Date.now()}_${userId}`;
      
      const requestData = {
        order_amount: Number(amount),
        order_currency: "INR",
        order_id: orderId,
        customer_details: {
          customer_id: String(userId),
          customer_phone: customerPhone || "9999999999",
          customer_name: customerName || "Sports Tournament User",
          customer_email: customerEmail || "user@sportstournament.com"
        },
        order_meta: {
          return_url: `${baseUrlFull}/wallet?order_id={order_id}`,
          notify_url: `${baseUrlFull}/api/cashfree/webhook`
        }
      };

      console.log(`[Cashfree V5] Creating order: ${orderId} | Env: ${environment}`);
      const response = await (Cashfree as any).PGCreateOrder("2023-08-01", requestData);
      console.log(`[Cashfree V5] Order created successfully.`);
      res.json(response.data);
    } catch (error: any) {
      console.error("[Cashfree] Order Creation Error:", error.response?.data || error.message);
      res.status(500).json({ error: error.response?.data?.message || error.message || "Failed to create order" });
    }
  });

  // ZapUPI Order Creation
  serverApp.post("/api/zapupi/create-order", async (req, res) => {
    console.log("Creating ZapUPI order");
    console.log("Route hit successfully");
    try {
      const { amount, userId } = req.body;
      
      if (!amount || amount <= 0) {
        return res.status(400).json({ success: false, error: "Invalid amount" });
      }

      const config: any = await getActiveGateway();
      
      if (!config || config.id !== 'zapupi') {
        return res.status(400).json({ error: "ZapUPI is not configured or active." });
      }

      const apiKey = config.apiKey || process.env.ZAPUPI_API_KEY;
      if (!apiKey) {
        return res.status(500).json({ error: "ZapUPI API key is missing." });
      }

      // Fetch user profile from Firestore for accurate metadata
      let customerName = "Sports Tournament User";
      let customerEmail = "user@sportstournament.com";
      let customerPhone = "9999999999";

      try {
        const userDoc = await firestore.collection('users').doc(userId).get();
        if (userDoc.exists) {
          const userData = userDoc.data();
          customerName = userData.username || customerName;
          customerEmail = userData.email || customerEmail;
          customerPhone = userData.mobile || userData.phone || customerPhone;
        }
      } catch (err) {
        console.warn(`[ZapUPI] Could not fetch user doc for ${userId}, using defaults.`);
      }

      const orderId = `zap_${Date.now()}_${userId}`;
      const isProd = config.isProduction || process.env.ZAPUPI_ENV === 'LIVE';
      
      // Determine base URL, prioritizing APP_URL then Vercel's x-forwarded-host
      let baseUrlFull = process.env.APP_URL;
      
      if (!baseUrlFull) {
        const publicHost = req.headers['x-forwarded-host'] || req.headers.host;
        const protocol = req.headers['x-forwarded-proto'] || 'https';
        baseUrlFull = `${protocol}://${publicHost}`;
      }
      
      // Ensure no trailing slash
      baseUrlFull = baseUrlFull.replace(/\/$/, "");

      const payload = {
        zap_key: apiKey,
        api_key: apiKey, // Backwards compatibility
        order_id: orderId,
        client_order_id: orderId, // Some versions use this
        amount: String(amount),
        customer_name: customerName,
        customer_email: customerEmail,
        customer_mobile: (customerPhone).slice(-10),
        webhook_url: `${baseUrlFull}/api/zapupi/webhook`,
        callback_url: `${baseUrlFull}/wallet?payment=success&order_id=${orderId}`,
        success_url: `${baseUrlFull}/wallet?payment=success&order_id=${orderId}`,
        failed_url: `${baseUrlFull}/wallet?payment=failed&order_id=${orderId}`,
        timeout_url: `${baseUrlFull}/wallet?payment=timeout&order_id=${orderId}`,
        redirect_url: `${baseUrlFull}/wallet?payment=success&order_id=${orderId}`,
        return_url: `${baseUrlFull}/wallet?payment=success&order_id=${orderId}`,
        description: `Wallet Deposit - ${userId}`
      };

      console.log(`[ZapUPI] [Redirect] Creating order: ${orderId} | Redirect Path: /wallet?order_id=${orderId}`);
      console.log(`[ZapUPI] Using Production URL for Webhook: ${baseUrlFull}/api/zapupi/webhook`);
      console.log(`[ZapUPI] Callback/Redirect URL set to: ${baseUrlFull}/wallet?order_id=${orderId}`);
      
      // Use verified base URL as priority, then environment, then fallback
      let baseUrl = (process.env.ZAPUPI_BASE_URL || "https://pay.zapupi.com").replace(/\/$/, "");
      if (baseUrl.includes("api.zapupi.com")) {
        baseUrl = baseUrl.replace("api.zapupi.com", "pay.zapupi.com");
      }
      
      const zapUrl = `${baseUrl}/api/create-order`;

      let result: any = null;
      try {
        console.log(`[ZapUPI] Requesting verified endpoint: ${zapUrl}`);
        const response = await axios.post(zapUrl, payload, {
          headers: { 
            'Content-Type': 'application/json',
            'User-Agent': 'SportsTournament-Server/1.6',
            'Accept': 'application/json'
          },
          timeout: 15000,
          transformResponse: [(data) => data] // Keep raw to check type
        });

        const responseData = response.data;
        const contentTypeHeader = response.headers['content-type'];
        const contentType = Array.isArray(contentTypeHeader) ? contentTypeHeader[0] : (contentTypeHeader ? String(contentTypeHeader) : "");

        if (contentType && contentType.includes("application/json")) {
          try {
            const json = JSON.parse(responseData);
            if (json.status === 'success' || json.status === 'SUCCESS' || json.redirect_url || json.payment_url) {
              result = json;
              console.log(`[ZapUPI] Order created successfully. Redirect URL: ${json.redirect_url || json.payment_url}`);
            } else {
              console.error(`[ZapUPI] API returned business error:`, JSON.stringify(json));
              return res.status(400).json({ error: json.msg || json.message || "Payment initiation failed" });
            }
          } catch (pErr) {
            console.error(`[ZapUPI] JSON parse failed at ${zapUrl}. Body snippet:`, responseData.substring(0, 200));
            return res.status(502).json({ error: "Invalid JSON response from gateway" });
          }
        } else {
          console.error(`[ZapUPI] Non-JSON response (HTML?) from ${zapUrl}. Content-Type: ${contentType}. Body snippet:`, responseData.substring(0, 500));
          return res.status(502).json({ error: "Gateway returned unexpected text/HTML response (maybe maintenance?)" });
        }
      } catch (err: any) {
        const status = err.response?.status;
        const errMsg = err.response?.data || err.message;
        console.error(`[ZapUPI] Request to ${zapUrl} failed (${status || 'No Status'}):`, typeof errMsg === 'string' ? errMsg.substring(0, 200) : err.message);
        return res.status(502).json({ error: `ZapUPI gateway unreachable: ${err.message}` });
      }
      
      res.json({ 
        order_id: orderId,
        payment_url: result.redirect_url || result.payment_url || result.paymentUrl,
        ...result 
      });
    } catch (error: any) {
      console.error("[ZapUPI] Order Creation Exception:", error.message);
      res.status(400).json({ error: `Internal server error: ${error.message}` });
    }
  });

// In-memory store for pending paid match orders (mirrors Firestore when available)
const pendingMatchOrders = new Map<string, {
  orderId: string;
  matchId: string;
  userId: string;
  username: string;
  ign: string;
  slots: number[];
  teamMembers: string[];
  amount: number;
  gateway: string;
  status: 'pending' | 'completed' | 'failed';
  createdAt: number;
}>();

async function finalizePaidMatchRegistration(
  orderId: string,
  verifiedAmount: any,
  gateway: string,
  transactionId: string,
  utr: string
) {
  let orderData: any = pendingMatchOrders.get(orderId) || null;

  if (!orderData && firestore) {
    try {
      const orderSnap = await firestore.collection('matchPaymentOrders').doc(orderId).get();
      if (orderSnap.exists) {
        orderData = orderSnap.data();
      }
    } catch {
      // ignore if restricted
    }
  }

  if (!orderData) {
    console.warn(`[Match Payment] Order metadata not found for ${orderId}`);
    return { success: false, error: "Order metadata not found" };
  }

  const paidAmount = Number(verifiedAmount || orderData.amount || 0);
  if (isNaN(paidAmount) || paidAmount < Number(orderData.amount || 0)) {
    throw new Error("Paid amount does not match required entry fee");
  }

  if (!firestore) {
    orderData.status = 'completed';
    return { success: true };
  }

  const matchRef = firestore.collection('matches').doc(orderData.matchId);
  const regId = `${orderData.matchId}_${orderData.userId}`;
  const regRef = firestore.collection('registrations').doc(regId);
  const transRef = firestore.collection('transactions').doc(orderId);
  const orderRef = firestore.collection('matchPaymentOrders').doc(orderId);

  const txResult = await firestore.runTransaction(async (t: any) => {
    const transDoc = await t.get(transRef);
    if (transDoc.exists && transDoc.data()?.status === 'completed') {
      return { alreadyProcessed: true, matchId: orderData.matchId, userId: orderData.userId };
    }

    const matchSnap = await t.get(matchRef);
    if (!matchSnap.exists) {
      throw new Error("Tournament match not found");
    }

    const matchData = matchSnap.data() || {};
    const existingPlayers = Array.isArray(matchData.players) ? [...matchData.players] : [];
    const slots: number[] = Array.isArray(orderData.slots) ? orderData.slots.map(Number) : [1];
    const teamMembers: string[] = Array.isArray(orderData.teamMembers)
      ? orderData.teamMembers.map(String)
      : [String(orderData.ign || 'Player')];

    for (const slot of slots) {
      const conflict = existingPlayers.find((p: any) => p.slot === slot && p.userId !== orderData.userId);
      if (conflict) {
        throw new Error(`Slot #${slot} was already booked by another player`);
      }
    }

    const newEntries = slots
      .filter((slot) => !existingPlayers.some((p: any) => p.slot === slot && p.userId === orderData.userId))
      .map((slot, idx) => ({
        userId: orderData.userId,
        username: orderData.username || 'Player',
        ign: teamMembers[idx] || orderData.ign || 'Player',
        slot
      }));

    if (newEntries.length > 0) {
      t.update(matchRef, {
        players: [...existingPlayers, ...newEntries],
        playersCount: FieldValue.increment(newEntries.length)
      });
    }

    t.set(
      regRef,
      {
        tournamentId: orderData.matchId,
        userId: orderData.userId,
        ign: orderData.ign || 'Player',
        slots,
        teamMembers,
        totalSlotsBooked: slots.length,
        paymentStatus: 'paid',
        paymentGateway: gateway,
        paymentOrderId: orderId,
        amountPaid: paidAmount,
        utr: utr || transactionId || '',
        status: 'active',
        gameId: matchData.gameId || 'freefire',
        joinedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
      },
      { merge: true }
    );

    t.set(
      transRef,
      {
        userId: orderData.userId,
        type: 'entry',
        amount: paidAmount,
        matchId: orderData.matchId,
        status: 'completed',
        gateway,
        paymentId: transactionId || orderId,
        utr: utr || '',
        ign: orderData.ign || 'Player',
        slots,
        teamMembers,
        totalSlotsBooked: slots.length,
        title: `PAID ENTRY: ${matchData.title || matchData.displayId || '#000'}`,
        updatedAt: FieldValue.serverTimestamp(),
        createdAt: transDoc.exists ? transDoc.data()?.createdAt : FieldValue.serverTimestamp()
      },
      { merge: true }
    );

    t.set(
      orderRef,
      {
        ...orderData,
        status: 'completed',
        updatedAt: FieldValue.serverTimestamp()
      },
      { merge: true }
    );

    return {
      success: true,
      matchId: orderData.matchId,
      matchTitle: matchData.title || 'Tournament Match',
      userId: orderData.userId
    };
  });

  if (orderData) {
    orderData.status = 'completed';
    pendingMatchOrders.set(orderId, orderData);
  }

  // Send room unlocked notification if room credentials exist
  if (!txResult.alreadyProcessed && firestore) {
    try {
      const credSnap = await firestore.collection('matchCredentials').doc(orderData.matchId).get();
      const credData = credSnap.exists ? credSnap.data() : null;
      if (credData?.roomId && credData?.roomPassword) {
        await firestore.collection('notifications').add({
          title: `🔑 Room Unlocked: ${txResult.matchTitle}`,
          message: `Your payment of ₹${paidAmount} succeeded! Open ${txResult.matchTitle} to view Custom Room ID & Password.`,
          type: 'room_creds',
          audience: 'user',
          targetUserId: orderData.userId,
          targetMatchId: orderData.matchId,
          targetMatchTitle: txResult.matchTitle,
          actionPage: 'tournaments',
          actionText: 'View Room ID & Pass',
          createdAt: FieldValue.serverTimestamp(),
          readBy: []
        });
      }
    } catch {
      // Non-fatal
    }
  }

  return txResult;
}

// Helper to handle ZapUPI Wallet Credit or Match Registration
async function processZapUPIPayment(orderId: string, verifiedAmount: any, transactionId: string, utr: string, environment?: string) {
  if (orderId.startsWith('mreg_')) {
    return await finalizePaidMatchRegistration(orderId, verifiedAmount, 'zapupi', transactionId, utr);
  }

  const parts = orderId.split('_');
  const userId = parts[parts.length - 1];

  if (!userId) {
    console.error(`[ZapUPI] Could not identify User for Order: ${orderId}`);
    return { success: false, error: "User identification failed" };
  }

  const transRef = firestore.collection('transactions').doc(orderId);
  const userRef = firestore.collection('users').doc(userId);

  return await firestore.runTransaction(async (t: any) => {
    const transDoc = await t.get(transRef);
    
    if (transDoc.exists && transDoc.data()?.status === 'completed') {
      return { alreadyProcessed: true };
    }

    const depositAmount = Number(verifiedAmount);
    if (isNaN(depositAmount) || depositAmount <= 0) {
      throw new Error("Invalid deposit amount");
    }

    t.set(transRef, {
      userId: userId,
      type: 'deposit',
      amount: depositAmount,
      status: 'completed',
      title: 'Deposit via ZapUPI',
      paymentId: transactionId || orderId,
      utr: utr || '',
      gateway: 'zapupi',
      environment: environment || 'production',
      updatedAt: FieldValue.serverTimestamp(),
      createdAt: transDoc.exists ? transDoc.data()?.createdAt : FieldValue.serverTimestamp()
    }, { merge: true });

    t.update(userRef, {
      'wallet.deposit': FieldValue.increment(depositAmount),
      'stats.totalDeposited': FieldValue.increment(depositAmount)
    });

    return { success: true };
  });
}

  // ZapUPI Status Check Pole API
  serverApp.post("/api/zapupi/check-status", async (req, res) => {
    try {
      const { order_id } = req.body;
      if (!order_id) return res.status(400).json({ error: "Missing order_id" });

      const config: any = await getActiveGateway();
      const apiKey = config?.apiKey || process.env.ZAPUPI_API_KEY;
      
      const customBase = process.env.ZAPUPI_BASE_URL ? process.env.ZAPUPI_BASE_URL.replace(/\/$/, "") : null;
      const hosts = [
        customBase,
        "https://pay.zapupi.com",
        "https://api.zapupi.com",
        "https://p1.zapupi.com"
      ].filter(Boolean);

      const paths = [
        "/api/get_order",
        "/api/get-order",
        "/api/v2/get_order",
        "/api/v1/get_order",
        "/api/v1/check_order"
      ];

      let status = 'pending';
      let verifiedData: any = null;

      console.log(`[ZapUPI Status Check] Polling for Order: ${order_id}`);

      outer: for (const host of hosts) {
        for (const path of paths) {
          const verifyUrl = `${host}${path}`;
          try {
            const verifyRes = await axios.post(verifyUrl, {
              zap_key: apiKey,
              order_id: order_id
            }, { timeout: 6000 });

            const vData = verifyRes.data;
            console.log(`[ZapUPI Status Check] Response from ${verifyUrl}:`, JSON.stringify(vData));

            // Detection for success variants
            const rawStatus = String(vData.status || vData.order_status || vData.orderStatus || '').toLowerCase();
            
            if (rawStatus === 'success' || rawStatus === 'completed' || rawStatus === 'paid') {
              status = 'success';
              verifiedData = vData;
              break outer;
            } else if (rawStatus === 'failed' || rawStatus === 'failure' || rawStatus === 'canceled' || rawStatus === 'cancelled') {
              status = 'failed';
              break outer;
            }
          } catch (err: any) {
            // Silently try next combination unless it's a non-404/non-DNS error
            if (!err.message.includes('404') && !err.message.includes('ENOTFOUND')) {
               console.log(`[ZapUPI Status Check] ${verifyUrl} gave unexpected error: ${err.message}`);
            }
          }
        }
      }

      if (status === 'success' && verifiedData) {
        console.log(`[ZapUPI Status Check] Successful status confirmed for ${order_id}`);
        const amount = verifiedData.amount || verifiedData.order_amount || verifiedData.pay_amount;
        const txId = verifiedData.txn_id || verifiedData.tx_id || order_id;
        const utr = verifiedData.utr || '';
        
        const result = await processZapUPIPayment(order_id, amount, txId, utr);
        return res.json({ status: 'success', alreadyProcessed: result.alreadyProcessed, detail: verifiedData });
      }

      res.json({ status, detail: verifiedData });
    } catch (error: any) {
      console.error("[ZapUPI Status Check] Error:", error.message);
      res.status(500).json({ error: error.message });
    }
  });

  // ZapUPI Webhook
  serverApp.post("/api/zapupi/webhook", async (req, res) => {
    try {
      console.log(`[ZapUPI Webhook] Raw Headers:`, JSON.stringify(req.headers));
      console.log(`[ZapUPI Webhook] Body Received:`, JSON.stringify(req.body));
      
      const { 
        status, 
        order_id, 
        amount, 
        pay_amount, 
        txn_id, 
        utr, 
        environment 
      } = req.body;

      const orderIdFinal = order_id || req.body.orderId;
      const amountFinal = pay_amount || amount || req.body.amount;
      const statusFinal = status || req.body.orderStatus;
      const transactionId = txn_id || req.body.tx_id;
      const utrFinal = utr || '';

      if (!orderIdFinal) {
        return res.status(400).json({ success: false, error: "Missing order_id" });
      }

      const config: any = await getActiveGateway();
      const apiKey = config?.apiKey || process.env.ZAPUPI_API_KEY;

      let isVerified = false;
      let verifiedAmount = amountFinal;
      let zapTransactionData: any = null;

      const customBase = process.env.ZAPUPI_BASE_URL ? process.env.ZAPUPI_BASE_URL.replace(/\/$/, "") : null;
      const hosts = [
        customBase,
        "https://pay.zapupi.com",
        "https://api.zapupi.com"
      ].filter(Boolean);

      const paths = [
        "/api/get_order",
        "/api/get-order",
        "/api/v2/get_order",
        "/api/v1/get_order"
      ];

      outer: for (const host of hosts) {
        for (const path of paths) {
          const verifyUrl = `${host}${path}`;
          try {
            const verifyRes = await axios.post(verifyUrl, {
              zap_key: apiKey,
              order_id: orderIdFinal
            }, { timeout: 8000 });

            const vData = verifyRes.data;
            const s = String(vData.status || vData.order_status || vData.orderStatus || '').toLowerCase();
            if (s === 'success' || s === 'completed' || s === 'paid') {
              isVerified = true;
              verifiedAmount = vData.amount || vData.order_amount || amountFinal;
              zapTransactionData = vData;
              console.log(`[ZapUPI Webhook] Verified via ${verifyUrl}`);
              break outer;
            }
          } catch (err) {}
        }
      }

      const isSuccess = isVerified || 
                        ['success', 'completed', 'paid'].includes(String(statusFinal).toLowerCase());
      
      if (isSuccess) {
        const result = await processZapUPIPayment(
          orderIdFinal, 
          verifiedAmount, 
          transactionId || zapTransactionData?.txn_id || orderIdFinal, 
          utrFinal || zapTransactionData?.utr || '',
          environment
        );
        
        if (result.success) console.log(`[ZapUPI Webhook] Wallet updated for ${orderIdFinal}`);
      }

      res.status(200).send("OK");
    } catch (error: any) {
      console.error("[ZapUPI Webhook] CRITICAL ERROR:", error.message);
      res.status(500).send("Internal Server Error");
    }
  });

  // Cashfree Webhook
  serverApp.post("/api/cashfree/webhook", async (req, res) => {
    try {
      const signature = req.headers["x-webhook-signature"] as string;
      const timestamp = req.headers["x-webhook-timestamp"] as string;
      const rawBody = (req as any).rawBody;

      if (!signature || !timestamp || !rawBody) {
        return res.status(400).json({ success: false, error: "Missing webhook headers" });
      }

      const config: any = await getActiveGateway();
      
      // Use env variables as fallback if Firestore is not yet configured
      const clientId = config?.apiKey || process.env.CASHFREE_CLIENT_ID;
      const clientSecret = config?.secretKey || process.env.CASHFREE_CLIENT_SECRET;
      const webhookSecret = config?.webhookSecret || process.env.CASHFREE_WEBHOOK_SECRET || clientSecret;
      
      if (!clientId || !clientSecret) {
         console.error("[Cashfree Webhook] No credentials found to verify signature!");
         return res.status(400).json({ success: false, error: "Gateway unconfigured" });
      }

      const isProd = (config?.isProduction) || (clientId && !clientId.includes('TEST'));
      const environment = isProd ? "PRODUCTION" : "SANDBOX";
      
      const { data: eventData, type } = req.body;
      const orderId = eventData?.order?.order_id;
      
      (Cashfree as any).XClientId = clientId;
      (Cashfree as any).XClientSecret = clientSecret;
      (Cashfree as any).XEnvironment = isProd ? (Cashfree as any).Environment.PRODUCTION : (Cashfree as any).Environment.SANDBOX;

      try {
        console.log(`[Cashfree Webhook] Verifying signature for Order: ${orderId || 'Unknown'}...`);
        // V5 webhook verification is often static
        (Cashfree as any).PGVerifyWebhookSignature(signature, rawBody, timestamp);
        console.log(`[Cashfree Webhook] Signature verified.`);
      } catch (err) {
        console.warn("[Cashfree Webhook] Signature verification failed");
        return res.status(401).json({ success: false, error: "Invalid signature" });
      }
      
      if (!orderId) {
        return res.status(200).json({ success: true, message: "OK - No Order ID" });
      }

      console.log(`[Cashfree Webhook] Event: ${type} | Order: ${orderId}`);
      
      const userId = eventData.customer_details.customer_id;
      const amount = Number(eventData.payment.payment_amount);
      const paymentId = eventData.payment.cf_payment_id;

      const transRef = firestore.collection('transactions').doc(orderId);
      const userRef = firestore.collection('users').doc(userId);

      if (type === "PAYMENT_SUCCESS_WEBHOOK") {
        if (String(orderId).startsWith("mreg_")) {
          await finalizePaidMatchRegistration(String(orderId), amount, 'cashfree', String(paymentId || ''), '');
          console.log(`[Cashfree Webhook] Paid match registration completed for order ${orderId}`);
        } else {
          await firestore.runTransaction(async (t: any) => {
            const transDoc = await t.get(transRef);
            
            if (transDoc.exists && transDoc.data()?.status === 'completed') {
              console.log(`[Cashfree Webhook] Order ${orderId} already completed. skipping.`);
              return;
            }

            t.set(transRef, {
              userId: userId,
              type: 'deposit',
              amount: amount,
              status: 'completed',
              title: 'Deposit via Cashfree',
              paymentId: paymentId,
              gateway: 'cashfree',
              updatedAt: FieldValue.serverTimestamp(),
              createdAt: transDoc.exists ? transDoc.data()?.createdAt : FieldValue.serverTimestamp()
            }, { merge: true });

            t.update(userRef, {
              'wallet.deposit': FieldValue.increment(amount),
              'stats.totalDeposited': FieldValue.increment(amount)
            });
          });
          console.log(`[Cashfree Webhook] Wallet updated for user ${userId} | Amount: ${amount}`);
        }
      } else {
        // Record non-success events too
        const status = type === "PAYMENT_FAILED_WEBHOOK" ? 'failed' : 
                       (type === "PAYMENT_USER_DROPPED_WEBHOOK" ? 'abandoned' : 'pending');
        
        await transRef.set({
          userId: userId,
          type: String(orderId).startsWith("mreg_") ? 'entry' : 'deposit',
          amount: amount,
          status: status,
          title: `${String(orderId).startsWith("mreg_") ? 'Match entry' : 'Deposit'} ${status} via Cashfree`,
          paymentId: paymentId,
          gateway: 'cashfree',
          updatedAt: FieldValue.serverTimestamp()
        }, { merge: true });
        console.log(`[Cashfree Webhook] Order ${orderId} status set to ${status}`);
      }

      res.status(200).json({ success: true });
    } catch (error: any) {
      console.error("[Cashfree Webhook] Internal Error:", error);
      res.status(500).json({ success: false, error: "Internal Server Error", detail: error.message });
    }
  });

  // ===========================================================================
  // STRICT HUMAN CONTACT VALIDATION & OTP FORGOT PASSWORD FLOW
  // ===========================================================================
  const RESET_OTP_SECRET =
    process.env.ADMIN_SESSION_SECRET || crypto.randomBytes(32).toString("hex");

  async function verifyEmailDomainActive(rawEmail: string): Promise<{ valid: boolean; normalized: string; error?: string }> {
    const basic = validateHumanEmail(rawEmail);
    if (!basic.valid) return basic;

    const domain = basic.normalized.split("@")[1];
    try {
      const mxRecords = await dns.resolveMx(domain);
      if (Array.isArray(mxRecords) && mxRecords.length > 0) {
        return { valid: true, normalized: basic.normalized };
      }
    } catch (mxErr: any) {
      const code = String(mxErr?.code || "");
      if (code === "ENOTFOUND" || code === "NXDOMAIN") {
        return {
          valid: false,
          normalized: basic.normalized,
          error: `Email domain "@${domain}" does not exist. Please enter a real active email address.`,
        };
      }
    }

    // Fallback check for A/AAAA records (RFC 5321 allows fallback if no MX)
    try {
      const aRecords = await dns.resolve4(domain);
      if (Array.isArray(aRecords) && aRecords.length > 0) {
        return { valid: true, normalized: basic.normalized };
      }
    } catch (aErr: any) {
      const code = String(aErr?.code || "");
      if (code === "ENOTFOUND" || code === "NXDOMAIN" || code === "ENODATA") {
        return {
          valid: false,
          normalized: basic.normalized,
          error: `Email domain "@${domain}" cannot receive emails. Use an active personal email.`,
        };
      }
    }

    return { valid: true, normalized: basic.normalized };
  }

  serverApp.post("/api/auth/validate-contact", async (req, res) => {
    try {
      const { email, phone } = req.body || {};
      if (email !== undefined) {
        const emailCheck = await verifyEmailDomainActive(String(email));
        if (!emailCheck.valid) {
          return res.status(400).json({ valid: false, field: "email", error: emailCheck.error });
        }
      }
      if (phone !== undefined) {
        const phoneCheck = validateHumanPhone(String(phone));
        if (!phoneCheck.valid) {
          return res.status(400).json({ valid: false, field: "phone", error: phoneCheck.error });
        }
        // Check duplicate phone if Firestore Admin is available
        if (firestore) {
          try {
            const existing = await firestore.collection("users").where("phone", "==", phoneCheck.normalized).limit(1).get();
            if (!existing.empty) {
              return res.status(400).json({
                valid: false,
                field: "phone",
                error: "This mobile number is already registered to another account.",
              });
            }
          } catch {
            // Skip duplicate check if Admin SDK permissions are unavailable in preview
          }
        }
      }
      return res.json({ valid: true });
    } catch (err: any) {
      return res.status(500).json({ valid: false, error: err?.message || "Contact validation failed" });
    }
  });

  interface ResetOtpRecord {
    uid: string;
    channel: "email" | "phone";
    identifier: string;
    otpHash: string;
    expiresAt: number;
    cooldownUntil: number;
    attempts: number;
  }
  const resetOtpStore = new Map<string, ResetOtpRecord>();
  const otpRequestWindow = new Map<string, { count: number; windowResetAt: number }>();

  function getOtpKey(channel: "email" | "phone", identifier: string): string {
    return `${channel}:${identifier}`;
  }

  function hashResetOtp(channel: "email" | "phone", identifier: string, otp: string): string {
    return crypto
      .createHmac("sha256", RESET_OTP_SECRET)
      .update(`${channel}:${identifier}:${otp}`)
      .digest("hex");
  }

  function maskIdentifier(channel: "email" | "phone", identifier: string): string {
    if (channel === "phone") {
      return `+91 ${identifier.slice(0, 2)}******${identifier.slice(-2)}`;
    }
    const [local, domain] = identifier.split("@");
    const visible = local.slice(0, Math.min(2, local.length));
    return `${visible}***@${domain}`;
  }

  function isEmailOtpConfigured(): boolean {
    return Boolean(
      process.env.RESEND_API_KEY ||
      (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS)
    );
  }

  function isSmsOtpConfigured(): boolean {
    return Boolean(
      process.env.FAST2SMS_API_KEY ||
      (process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM_NUMBER)
    );
  }

  async function sendEmailOtpMessage(toEmail: string, otp: string): Promise<void> {
    const subject = "Sports Tournament - Password Reset OTP";
    const text = `Your 6-digit password reset OTP is ${otp}. This code expires in 10 minutes. Never share it with anyone.`;
    const html = `<div style="font-family:sans-serif;max-width:440px;margin:auto;padding:24px;background:#0f172a;color:#f8fafc;border-radius:16px">
      <h2 style="margin:0 0 8px;color:#a855f7">Sports Tournament</h2>
      <p style="font-size:14px;color:#cbd5e1">Use this 6-digit OTP to reset your account password:</p>
      <div style="font-size:32px;font-weight:900;letter-spacing:8px;text-align:center;padding:16px;background:#1e293b;border-radius:12px;margin:16px 0;color:#ffffff">${otp}</div>
      <p style="font-size:12px;color:#94a3b8">Valid for 10 minutes. If you did not request this, ignore this email.</p>
    </div>`;

    if (process.env.RESEND_API_KEY) {
      await axios.post(
        "https://api.resend.com/emails",
        {
          from: process.env.SMTP_FROM || "Sports Tournament <onboarding@resend.dev>",
          to: [toEmail],
          subject,
          text,
          html,
        },
        {
          headers: {
            Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
            "Content-Type": "application/json",
          },
          timeout: 10000,
        }
      );
      return;
    }

    if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {
      const transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: Number(process.env.SMTP_PORT || 587),
        secure: Number(process.env.SMTP_PORT || 587) === 465,
        auth: {
          user: process.env.SMTP_USER,
          pass: process.env.SMTP_PASS,
        },
      });
      await transporter.sendMail({
        from: process.env.SMTP_FROM || process.env.SMTP_USER,
        to: toEmail,
        subject,
        text,
        html,
      });
      return;
    }

    throw new Error("EMAIL_PROVIDER_UNCONFIGURED");
  }

  async function sendSmsOtpMessage(phone10: string, otp: string): Promise<void> {
    if (process.env.FAST2SMS_API_KEY) {
      await axios.post(
        "https://www.fast2sms.com/dev/bulkV2",
        {
          route: "otp",
          variables_values: otp,
          numbers: phone10,
        },
        {
          headers: {
            authorization: process.env.FAST2SMS_API_KEY,
            "Content-Type": "application/json",
          },
          timeout: 10000,
        }
      );
      return;
    }

    if (process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM_NUMBER) {
      const sid = process.env.TWILIO_ACCOUNT_SID;
      const authHeader = Buffer.from(`${sid}:${process.env.TWILIO_AUTH_TOKEN}`).toString("base64");
      const params = new URLSearchParams({
        To: `+91${phone10}`,
        From: process.env.TWILIO_FROM_NUMBER,
        Body: `Sports Tournament OTP: ${otp}. Valid for 10 minutes. Do not share.`,
      });
      await axios.post(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, params.toString(), {
        headers: {
          Authorization: `Basic ${authHeader}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        timeout: 10000,
      });
      return;
    }

    throw new Error("SMS_PROVIDER_UNCONFIGURED");
  }

  async function lookupUidForReset(channel: "email" | "phone", identifier: string): Promise<{ uid: string } | { code: string; error: string }> {
    let authClient: any;
    try {
      authClient = getAuth(app);
    } catch {
      return { code: "AUTH_ADMIN_UNAVAILABLE", error: "Server password reset service is not configured yet." };
    }

    if (channel === "email") {
      try {
        const userRecord = await authClient.getUserByEmail(identifier);
        return { uid: userRecord.uid };
      } catch (err: any) {
        const code = String(err?.code || err?.message || "");
        if (code.includes("user-not-found")) {
          return { code: "USER_NOT_FOUND", error: "No registered account found with this email address." };
        }
        return {
          code: "AUTH_ADMIN_UNAVAILABLE",
          error: "Direct OTP password reset requires Firebase Admin credentials on the server.",
        };
      }
    }

    // Phone lookup via Firestore users collection (+ verifying Firebase Auth UID)
    if (!firestore) {
      return { code: "AUTH_ADMIN_UNAVAILABLE", error: "Server database unavailable for phone lookup." };
    }

    try {
      let snap = await firestore.collection("users").where("phone", "==", identifier).limit(1).get();
      if (snap.empty) {
        snap = await firestore.collection("users").where("phone", "==", `+91${identifier}`).limit(1).get();
      }
      if (snap.empty) {
        return { code: "USER_NOT_FOUND", error: "No registered account found with this mobile number." };
      }
      const uid = snap.docs[0].id;
      await authClient.getUser(uid);
      return { uid };
    } catch (err: any) {
      const msg = String(err?.message || err?.code || "");
      if (msg.includes("user-not-found")) {
        return { code: "USER_NOT_FOUND", error: "Account record could not be verified." };
      }
      return {
        code: "AUTH_ADMIN_UNAVAILABLE",
        error: "Phone OTP password reset requires Firebase Admin credentials on the server.",
      };
    }
  }

  serverApp.post("/api/auth/forgot-password/send-otp", async (req, res) => {
    try {
      const channel = req.body?.channel === "phone" ? "phone" : "email";
      const rawIdentifier = String(req.body?.identifier || "");

      let normalized = "";
      if (channel === "email") {
        const check = await verifyEmailDomainActive(rawIdentifier);
        if (!check.valid) {
          return res.status(400).json({ success: false, error: check.error });
        }
        normalized = check.normalized;
        if (!isEmailOtpConfigured()) {
          return res.status(503).json({
            success: false,
            code: "EMAIL_PROVIDER_UNCONFIGURED",
            error: "Email OTP delivery is not configured on the server yet. Use the email reset link option below.",
          });
        }
      } else {
        const check = validateHumanPhone(rawIdentifier);
        if (!check.valid) {
          return res.status(400).json({ success: false, error: check.error });
        }
        normalized = check.normalized;
        if (!isSmsOtpConfigured()) {
          return res.status(503).json({
            success: false,
            code: "SMS_PROVIDER_UNCONFIGURED",
            error: "SMS OTP gateway is not configured on the server yet. Please configure Fast2SMS or Twilio, or reset via Email.",
          });
        }
      }

      const clientIp = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "unknown").split(",")[0].trim();
      const rateKey = `${clientIp}:${channel}:${normalized}`;
      const now = Date.now();
      const win = otpRequestWindow.get(rateKey);
      if (win && win.windowResetAt > now && win.count >= 5) {
        return res.status(429).json({
          success: false,
          error: "Too many OTP requests. Please try again in 15 minutes.",
        });
      }

      const otpKey = getOtpKey(channel, normalized);
      const existingOtp = resetOtpStore.get(otpKey);
      if (existingOtp && existingOtp.cooldownUntil > now) {
        const waitSecs = Math.ceil((existingOtp.cooldownUntil - now) / 1000);
        return res.status(429).json({
          success: false,
          error: `Please wait ${waitSecs}s before requesting another OTP.`,
        });
      }

      const lookup = await lookupUidForReset(channel, normalized);
      if ("error" in lookup) {
        const status = lookup.code === "USER_NOT_FOUND" ? 404 : 503;
        return res.status(status).json({ success: false, code: lookup.code, error: lookup.error });
      }

      const otp = String(crypto.randomInt(100000, 1000000));
      const otpHash = hashResetOtp(channel, normalized, otp);

      if (channel === "email") {
        await sendEmailOtpMessage(normalized, otp);
      } else {
        await sendSmsOtpMessage(normalized, otp);
      }

      resetOtpStore.set(otpKey, {
        uid: lookup.uid,
        channel,
        identifier: normalized,
        otpHash,
        expiresAt: now + 10 * 60 * 1000,
        cooldownUntil: now + 45 * 1000,
        attempts: 0,
      });

      otpRequestWindow.set(rateKey, {
        count: win && win.windowResetAt > now ? win.count + 1 : 1,
        windowResetAt: win && win.windowResetAt > now ? win.windowResetAt : now + 15 * 60 * 1000,
      });

      return res.json({
        success: true,
        maskedTarget: maskIdentifier(channel, normalized),
      });
    } catch (err: any) {
      console.error("[Auth OTP Send] Error:", err?.message || err);
      return res.status(500).json({
        success: false,
        error: "Failed to deliver OTP. Please try again.",
      });
    }
  });

  serverApp.post("/api/auth/forgot-password/verify-and-reset", async (req, res) => {
    try {
      const channel = req.body?.channel === "phone" ? "phone" : "email";
      const rawIdentifier = String(req.body?.identifier || "");
      const otp = String(req.body?.otp || "").trim();
      const newPassword = String(req.body?.newPassword || "");

      const contactCheck =
        channel === "email"
          ? validateHumanEmail(rawIdentifier)
          : validateHumanPhone(rawIdentifier);

      if (!contactCheck.valid) {
        return res.status(400).json({ success: false, error: contactCheck.error });
      }
      if (!/^\d{6}$/.test(otp)) {
        return res.status(400).json({ success: false, error: "Enter a valid 6-digit OTP code." });
      }
      if (newPassword.length < 6 || newPassword.length > 128) {
        return res.status(400).json({ success: false, error: "Password must be 6 to 128 characters." });
      }

      const otpKey = getOtpKey(channel, contactCheck.normalized);
      const record = resetOtpStore.get(otpKey);
      if (!record) {
        return res.status(400).json({ success: false, error: "No active OTP found. Please request a new OTP." });
      }
      if (Date.now() > record.expiresAt) {
        resetOtpStore.delete(otpKey);
        return res.status(400).json({ success: false, error: "OTP has expired. Please request a new OTP." });
      }
      if (record.attempts >= 5) {
        resetOtpStore.delete(otpKey);
        return res.status(429).json({ success: false, error: "Too many invalid OTP attempts. Request a new OTP." });
      }

      const submittedHash = hashResetOtp(channel, contactCheck.normalized, otp);
      const aBuf = Buffer.from(submittedHash, "hex");
      const bBuf = Buffer.from(record.otpHash, "hex");
      if (aBuf.length !== bBuf.length || !crypto.timingSafeEqual(aBuf, bBuf)) {
        record.attempts += 1;
        resetOtpStore.set(otpKey, record);
        const left = Math.max(0, 5 - record.attempts);
        return res.status(400).json({
          success: false,
          error: left > 0 ? `Invalid OTP code (${left} attempts left).` : "Invalid OTP code. Request a new OTP.",
        });
      }

      try {
        const authClient = getAuth(app);
        await authClient.updateUser(record.uid, { password: newPassword });
      } catch (authErr: any) {
        console.error("[Auth OTP Reset] Failed to update user password:", authErr?.message || authErr);
        return res.status(503).json({
          success: false,
          code: "AUTH_ADMIN_UNAVAILABLE",
          error: "Could not update password because Firebase Admin permissions are unavailable.",
        });
      }

      resetOtpStore.delete(otpKey);
      return res.json({
        success: true,
        message: "Password updated successfully! You can now log in with your new password.",
      });
    } catch (err: any) {
      console.error("[Auth OTP Verify] Error:", err?.message || err);
      return res.status(500).json({ success: false, error: "Password reset failed. Try again." });
    }
  });

  // ===========================================================================
  // PAID MATCH REGISTRATION & PROTECTED ROOM CREDENTIALS
  // ===========================================================================
  async function requireFirebaseUser(req: express.Request, res: express.Response): Promise<{ uid: string; email?: string } | null> {
    const authHeader = req.headers.authorization;
    const token = typeof authHeader === "string" && authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    if (!token) {
      res.status(401).json({ success: false, error: "Authentication token required." });
      return null;
    }

    try {
      const decoded = await getAuth(app).verifyIdToken(token);
      return { uid: decoded.uid, email: decoded.email };
    } catch {
      // Fallback: verify Firebase ID token via Identity Toolkit REST lookup (works without SA IAM)
      try {
        const lookupRes = await axios.post(
          `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${firebaseConfig.apiKey}`,
          { idToken: token },
          { timeout: 5000 }
        );
        const userRec = Array.isArray(lookupRes.data?.users) ? lookupRes.data.users[0] : null;
        if (userRec?.localId) {
          return { uid: String(userRec.localId), email: userRec.email };
        }
      } catch {
        // invalid token
      }
      res.status(401).json({ success: false, error: "Invalid or expired user session." });
      return null;
    }
  }

  async function readMatchDoc(matchId: string): Promise<any | null> {
    if (firestore) {
      try {
        const snap = await firestore.collection("matches").doc(matchId).get();
        if (snap.exists) return { id: snap.id, ...snap.data() };
      } catch {
        // fallback to REST
      }
    }
    try {
      const restUrl = `https://firestore.googleapis.com/v1/projects/${preferredProjectId}/databases/${encodeURIComponent(databaseId)}/documents/matches/${encodeURIComponent(matchId)}?key=${firebaseConfig.apiKey}`;
      const restRes = await axios.get(restUrl, { timeout: 5000 });
      if (restRes.data?.fields) {
        const out: Record<string, any> = { id: matchId };
        for (const [k, v] of Object.entries(restRes.data.fields)) {
          out[k] = decodeFirestoreValue(v);
        }
        return out;
      }
    } catch {
      return null;
    }
    return null;
  }

  serverApp.post("/api/matches/create-payment-order", async (req, res) => {
    const fbUser = await requireFirebaseUser(req, res);
    if (!fbUser) return;

    try {
      const { matchId, slots, ign, teamMembers } = req.body || {};
      const cleanMatchId = String(matchId || "").trim();
      const cleanIgn = String(ign || "").trim();

      if (!cleanMatchId || !/^[a-zA-Z0-9_-]+$/.test(cleanMatchId)) {
        return res.status(400).json({ success: false, error: "Invalid match ID." });
      }
      if (!cleanIgn || cleanIgn.length > 60) {
        return res.status(400).json({ success: false, error: "Valid in-game name (IGN) is required." });
      }
      if (!Array.isArray(slots) || slots.length === 0 || slots.length > 4) {
        return res.status(400).json({ success: false, error: "Select 1 to 4 valid match slots." });
      }

      const cleanSlots = Array.from(new Set(slots.map((s: any) => Number(s)).filter((n: number) => Number.isInteger(n) && n >= 1)));
      if (cleanSlots.length !== slots.length) {
        return res.status(400).json({ success: false, error: "Duplicate or invalid slot numbers." });
      }

      const matchData = await readMatchDoc(cleanMatchId);
      if (!matchData) {
        return res.status(404).json({ success: false, error: "Tournament match not found." });
      }
      if (matchData.status === "completed") {
        return res.status(400).json({ success: false, error: "This match is already completed." });
      }

      const totalSlots = Number(matchData.totalSlots || matchData.maxPlayers || 48);
      if (cleanSlots.some((s) => s > totalSlots)) {
        return res.status(400).json({ success: false, error: "Selected slot exceeds total match slots." });
      }

      const existingPlayers = Array.isArray(matchData.players) ? matchData.players : [];
      if (existingPlayers.some((p: any) => p.userId === fbUser.uid)) {
        return res.status(400).json({ success: false, error: "You have already joined this match." });
      }
      for (const s of cleanSlots) {
        if (existingPlayers.some((p: any) => Number(p.slot) === s)) {
          return res.status(409).json({ success: false, error: `Slot #${s} was already booked.` });
        }
      }

      const entryFeePerSlot = Math.max(1, Number(matchData.entryFee || 1));
      const totalAmount = entryFeePerSlot * cleanSlots.length;

      const config: any = await getActiveGateway();
      if (!config || !["zapupi", "cashfree"].includes(config.id)) {
        return res.status(400).json({
          success: false,
          code: "NO_AUTOMATED_GATEWAY",
          error: "Online payment gateway is currently unavailable. Please pay via Manual UPI QR below.",
        });
      }

      let customerName = cleanIgn;
      let customerEmail = fbUser.email || "player@sportstournament.com";
      let customerPhone = "9999999999";

      if (firestore) {
        try {
          const userSnap = await firestore.collection("users").doc(fbUser.uid).get();
          if (userSnap.exists) {
            const u = userSnap.data() || {};
            customerName = u.username || customerName;
            customerEmail = u.email || customerEmail;
            customerPhone = String(u.phone || customerPhone).slice(-10);
          }
        } catch {
          // ignore
        }
      }

      const shortUid = fbUser.uid.replace(/[^a-zA-Z0-9]/g, "").slice(0, 10);
      const orderId = `mreg_${Date.now()}_${shortUid}`;
      const cleanTeam = Array.isArray(teamMembers) && teamMembers.length > 0
        ? teamMembers.map((m: any) => String(m || cleanIgn).trim())
        : [cleanIgn];

      const orderRecord = {
        orderId,
        matchId: cleanMatchId,
        userId: fbUser.uid,
        username: customerName,
        ign: cleanIgn,
        slots: cleanSlots,
        teamMembers: cleanTeam,
        amount: totalAmount,
        gateway: config.id,
        status: "pending" as const,
        createdAt: Date.now(),
      };
      pendingMatchOrders.set(orderId, orderRecord);

      if (firestore) {
        try {
          await firestore.collection("matchPaymentOrders").doc(orderId).set({
            ...orderRecord,
            createdAt: FieldValue.serverTimestamp(),
          });
        } catch {
          // in-memory store still tracks it
        }
      }

      let baseUrlFull = process.env.APP_URL;
      if (!baseUrlFull) {
        const publicHost = req.headers["x-forwarded-host"] || req.headers.host;
        const protocol = req.headers["x-forwarded-proto"] || "https";
        baseUrlFull = `${protocol}://${publicHost}`;
      }
      baseUrlFull = baseUrlFull.replace(/\/$/, "");

      if (config.id === "zapupi") {
        const apiKey = config.apiKey || process.env.ZAPUPI_API_KEY;
        if (!apiKey) {
          return res.status(503).json({ success: false, code: "NO_AUTOMATED_GATEWAY", error: "ZapUPI API key missing." });
        }
        let zapBase = (process.env.ZAPUPI_BASE_URL || "https://pay.zapupi.com").replace(/\/$/, "");
        if (zapBase.includes("api.zapupi.com")) zapBase = zapBase.replace("api.zapupi.com", "pay.zapupi.com");

        const payload = {
          zap_key: apiKey,
          api_key: apiKey,
          order_id: orderId,
          client_order_id: orderId,
          amount: String(totalAmount),
          customer_name: customerName,
          customer_email: customerEmail,
          customer_mobile: customerPhone.slice(-10),
          webhook_url: `${baseUrlFull}/api/zapupi/webhook`,
          callback_url: `${baseUrlFull}/match/${cleanMatchId}?payment=success&order_id=${orderId}`,
          success_url: `${baseUrlFull}/match/${cleanMatchId}?payment=success&order_id=${orderId}`,
          failed_url: `${baseUrlFull}/match/${cleanMatchId}?payment=failed&order_id=${orderId}`,
          redirect_url: `${baseUrlFull}/match/${cleanMatchId}?payment=success&order_id=${orderId}`,
          return_url: `${baseUrlFull}/match/${cleanMatchId}?payment=success&order_id=${orderId}`,
          description: `Match Entry - ${matchData.title || cleanMatchId}`,
        };

        const zapRes = await axios.post(`${zapBase}/api/create-order`, payload, {
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          timeout: 15000,
        });
        const j = zapRes.data || {};
        const paymentUrl = j.redirect_url || j.payment_url || j.paymentUrl;
        if (!paymentUrl) {
          return res.status(502).json({ success: false, error: j.msg || j.message || "ZapUPI did not return payment URL." });
        }
        return res.json({
          success: true,
          gateway: "zapupi",
          order_id: orderId,
          payment_url: paymentUrl,
          amount: totalAmount,
        });
      }

      // Cashfree Match Entry Order
      const clientId = config.apiKey || process.env.CASHFREE_CLIENT_ID;
      const clientSecret = config.secretKey || process.env.CASHFREE_CLIENT_SECRET;
      if (!clientId || !clientSecret) {
        return res.status(503).json({ success: false, code: "NO_AUTOMATED_GATEWAY", error: "Cashfree credentials missing." });
      }
      const isProd = config.isProduction || (clientId && !clientId.includes("TEST"));
      (Cashfree as any).XClientId = clientId;
      (Cashfree as any).XClientSecret = clientSecret;
      (Cashfree as any).XEnvironment = isProd ? (Cashfree as any).Environment.PRODUCTION : (Cashfree as any).Environment.SANDBOX;

      const cfRes = await (Cashfree as any).PGCreateOrder("2023-08-01", {
        order_amount: totalAmount,
        order_currency: "INR",
        order_id: orderId,
        customer_details: {
          customer_id: fbUser.uid,
          customer_phone: customerPhone.slice(-10) || "9999999999",
          customer_name: customerName,
          customer_email: customerEmail,
        },
        order_meta: {
          return_url: `${baseUrlFull}/match/${cleanMatchId}?payment=success&order_id={order_id}`,
          notify_url: `${baseUrlFull}/api/cashfree/webhook`,
        },
      });

      return res.json({
        success: true,
        gateway: "cashfree",
        order_id: orderId,
        amount: totalAmount,
        ...cfRes.data,
      });
    } catch (err: any) {
      console.error("[Match Payment Order] Error:", err?.response?.data || err?.message || err);
      return res.status(500).json({
        success: false,
        error: err?.response?.data?.message || err?.message || "Failed to initiate match payment.",
      });
    }
  });

  serverApp.post("/api/matches/verify-payment", async (req, res) => {
    const fbUser = await requireFirebaseUser(req, res);
    if (!fbUser) return;

    try {
      const orderId = String(req.body?.order_id || "").trim();
      if (!orderId || !orderId.startsWith("mreg_")) {
        return res.status(400).json({ success: false, error: "Invalid match payment order ID." });
      }

      const orderMem = pendingMatchOrders.get(orderId);
      if (orderMem && orderMem.userId !== fbUser.uid) {
        return res.status(403).json({ success: false, error: "Unauthorized order verification." });
      }

      const config: any = await getActiveGateway();
      let isPaid = false;
      let paidAmount = orderMem?.amount || 0;
      let txId = orderId;
      let utr = "";

      if (orderMem?.status === "completed") {
        isPaid = true;
      } else if (config?.id === "cashfree") {
        const clientId = config.apiKey || process.env.CASHFREE_CLIENT_ID;
        const clientSecret = config.secretKey || process.env.CASHFREE_CLIENT_SECRET;
        const isProd = config.isProduction || (clientId && !clientId.includes("TEST"));
        (Cashfree as any).XClientId = clientId;
        (Cashfree as any).XClientSecret = clientSecret;
        (Cashfree as any).XEnvironment = isProd ? (Cashfree as any).Environment.PRODUCTION : (Cashfree as any).Environment.SANDBOX;
        const cfPayments = await (Cashfree as any).PGOrderFetchPayments("2023-08-01", orderId);
        const list = Array.isArray(cfPayments?.data) ? cfPayments.data : [];
        const successPay = list.find((p: any) => String(p.payment_status).toUpperCase() === "SUCCESS");
        if (successPay) {
          isPaid = true;
          paidAmount = Number(successPay.payment_amount || paidAmount);
          txId = String(successPay.cf_payment_id || orderId);
        }
      } else {
        const apiKey = config?.apiKey || process.env.ZAPUPI_API_KEY;
        const customBase = process.env.ZAPUPI_BASE_URL ? process.env.ZAPUPI_BASE_URL.replace(/\/$/, "") : null;
        const hosts = [customBase, "https://pay.zapupi.com", "https://api.zapupi.com"].filter(Boolean);
        const paths = ["/api/get_order", "/api/get-order", "/api/v2/get_order", "/api/v1/get_order"];
        outer: for (const host of hosts) {
          for (const p of paths) {
            try {
              const r = await axios.post(`${host}${p}`, { zap_key: apiKey, order_id: orderId }, { timeout: 6000 });
              const d = r.data || {};
              const st = String(d.status || d.order_status || d.orderStatus || "").toLowerCase();
              if (["success", "completed", "paid"].includes(st)) {
                isPaid = true;
                paidAmount = Number(d.amount || d.order_amount || d.pay_amount || paidAmount);
                txId = String(d.txn_id || d.tx_id || orderId);
                utr = String(d.utr || "");
                break outer;
              }
              if (["failed", "failure", "cancelled", "canceled"].includes(st)) {
                return res.json({ status: "failed" });
              }
            } catch {
              // continue
            }
          }
        }
      }

      if (!isPaid) {
        return res.json({ status: "pending" });
      }

      const result: any = await finalizePaidMatchRegistration(orderId, paidAmount, config?.id || "zapupi", txId, utr);
      let roomCredentials: { roomId: string; roomPassword: string; roomNotes?: string } | null = null;
      if (firestore && result?.matchId) {
        try {
          const credSnap = await firestore.collection("matchCredentials").doc(result.matchId).get();
          if (credSnap.exists) {
            const c = credSnap.data() || {};
            if (c.roomId && c.roomPassword) {
              roomCredentials = {
                roomId: c.roomId,
                roomPassword: c.roomPassword,
                roomNotes: c.roomNotes || "",
              };
            }
          }
        } catch {
          // ignore
        }
      }

      return res.json({ status: "paid", matchId: result?.matchId, roomCredentials });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || "Payment verification failed." });
    }
  });

  serverApp.get("/api/matches/:matchId/room-credentials", async (req, res) => {
    const fbUser = await requireFirebaseUser(req, res);
    if (!fbUser) return;

    const matchId = String(req.params.matchId || "").trim();
    if (!matchId || !/^[a-zA-Z0-9_-]+$/.test(matchId)) {
      return res.status(400).json({ success: false, error: "Invalid match ID." });
    }
    if (!firestore) {
      return res.status(503).json({ success: false, code: "ADMIN_SDK_UNAVAILABLE" });
    }

    try {
      const isAdminEmail = fbUser.email?.toLowerCase() === "amarjeetsingh49136@gmail.com";
      if (!isAdminEmail) {
        const regSnap = await firestore.collection("registrations").doc(`${matchId}_${fbUser.uid}`).get();
        if (!regSnap.exists || regSnap.data()?.paymentStatus !== "paid") {
          return res.status(403).json({ success: false, error: "Room credentials unlock only after paid registration." });
        }
      }
      const credSnap = await firestore.collection("matchCredentials").doc(matchId).get();
      if (!credSnap.exists) {
        return res.json({ success: true, roomCredentials: null });
      }
      const c = credSnap.data() || {};
      return res.json({
        success: true,
        roomCredentials: {
          matchId,
          roomId: c.roomId || "",
          roomPassword: c.roomPassword || "",
          roomNotes: c.roomNotes || "",
        },
      });
    } catch (err: any) {
      return res.status(503).json({ success: false, code: "ADMIN_SDK_UNAVAILABLE", error: err?.message });
    }
  });

  // ===========================================================================
  // DEDICATED TWO-LEVEL ADMIN AUTHENTICATION (MASTER ADMIN & ADMIN MANAGER)
  // ===========================================================================
  type AdminRole = "master_admin" | "admin_manager";

  const ADMIN_SESSION_SECRET =
    process.env.ADMIN_SESSION_SECRET || crypto.randomBytes(32).toString("hex");
  const ADMIN_TOKEN_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
  const revokedAdminTokens = new Set<string>();
  const adminLoginAttempts = new Map<string, { count: number; lockedUntil: number }>();

  interface ClaimedAdminCredential {
    email: string;
    salt: string;
    hash: string;
  }
  interface AdminManagerRecord {
    email: string;
    name: string;
    salt: string;
    hash: string;
    createdAt: string;
    createdBy: string;
  }

  let claimedAdminCredential: ClaimedAdminCredential | null = null;
  let claimedLoadedFromDb = false;
  const adminManagersMap = new Map<string, AdminManagerRecord>();
  let managersLoadedFromDb = false;

  async function loadClaimedAdminCredential(): Promise<ClaimedAdminCredential | null> {
    if (claimedAdminCredential || claimedLoadedFromDb) {
      return claimedAdminCredential;
    }
    claimedLoadedFromDb = true;
    if (!firestore) return null;
    try {
      const snap = await firestore.collection("appSettings").doc("admin_credentials").get();
      if (snap.exists) {
        const data = snap.data();
        if (data?.email && data?.salt && data?.hash) {
          claimedAdminCredential = {
            email: String(data.email).trim().toLowerCase(),
            salt: String(data.salt),
            hash: String(data.hash),
          };
        }
      }
    } catch {
      // Ignore if Firestore Admin SDK lacks IAM permissions in local preview
    }
    return claimedAdminCredential;
  }

  async function loadAdminManagers(): Promise<void> {
    if (managersLoadedFromDb) return;
    managersLoadedFromDb = true;
    if (!firestore) return;
    try {
      const snap = await firestore.collection("appSettings").doc("admin_managers").get();
      if (snap.exists) {
        const rawList = Array.isArray(snap.data()?.managers) ? snap.data()?.managers : [];
        for (const item of rawList) {
          const email = String(item?.email || "").trim().toLowerCase();
          if (email && item?.salt && item?.hash) {
            adminManagersMap.set(email, {
              email,
              name: String(item.name || email.split("@")[0] || "Manager"),
              salt: String(item.salt),
              hash: String(item.hash),
              createdAt: String(item.createdAt || new Date().toISOString()),
              createdBy: String(item.createdBy || "master_admin"),
            });
          }
        }
      }
    } catch {
      // Memory store stays active
    }
  }

  async function persistAdminManagers(): Promise<void> {
    if (!firestore) return;
    try {
      await firestore.collection("appSettings").doc("admin_managers").set({
        managers: Array.from(adminManagersMap.values()),
        updatedAt: FieldValue.serverTimestamp(),
      });
    } catch {
      // Memory store remains active
    }
  }

  function getEnvAdminCredentials(): { email: string; secret: string } | null {
    const email = (process.env.ADMIN_EMAIL || "").trim().toLowerCase();
    const secret = (process.env.ADMIN_PASSWORD || process.env.ADMIN_PIN || "").trim();
    if (email && secret) {
      return { email, secret };
    }
    return null;
  }

  function getEnvManagerCredentials(): { email: string; secret: string } | null {
    const email = (process.env.MANAGER_ADMIN_EMAIL || "").trim().toLowerCase();
    const secret = (process.env.MANAGER_ADMIN_PASSWORD || process.env.MANAGER_ADMIN_PIN || "").trim();
    if (email && secret) {
      return { email, secret };
    }
    return null;
  }

  function safeEqualStrings(a: string, b: string): boolean {
    const digestA = crypto.createHash("sha256").update(a).digest();
    const digestB = crypto.createHash("sha256").update(b).digest();
    return crypto.timingSafeEqual(digestA, digestB);
  }

  function verifyScryptSecret(secret: string, salt: string, storedHash: string): boolean {
    try {
      const derived = crypto.scryptSync(secret, salt, 64);
      const expected = Buffer.from(storedHash, "hex");
      if (derived.length !== expected.length) return false;
      return crypto.timingSafeEqual(derived, expected);
    } catch {
      return false;
    }
  }

  function signAdminToken(email: string, role: AdminRole): string {
    const now = Date.now();
    const payload = {
      role,
      email,
      iat: now,
      exp: now + ADMIN_TOKEN_TTL_MS,
      jti: crypto.randomBytes(16).toString("hex"),
    };
    const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
    const sig = crypto
      .createHmac("sha256", ADMIN_SESSION_SECRET)
      .update(encoded)
      .digest("base64url");
    return `${encoded}.${sig}`;
  }

  function verifyAdminToken(
    token: string | undefined
  ): { email: string; role: AdminRole; jti: string } | null {
    if (!token || typeof token !== "string" || !token.includes(".")) return null;
    const [encoded, sig] = token.split(".");
    if (!encoded || !sig) return null;
    try {
      const expectedSig = crypto
        .createHmac("sha256", ADMIN_SESSION_SECRET)
        .update(encoded)
        .digest("base64url");
      if (!safeEqualStrings(sig, expectedSig)) return null;

      const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
      const role: AdminRole | null =
        payload?.role === "master_admin" || payload?.role === "admin"
          ? "master_admin"
          : payload?.role === "admin_manager"
          ? "admin_manager"
          : null;

      if (!role || !payload?.email || !payload?.exp || !payload?.jti) {
        return null;
      }
      if (Date.now() > Number(payload.exp)) return null;
      if (revokedAdminTokens.has(payload.jti)) return null;

      const tokenEmail = String(payload.email).toLowerCase();

      if (role === "master_admin") {
        const envCreds = getEnvAdminCredentials();
        const activeEmail = envCreds?.email || claimedAdminCredential?.email;
        if (!activeEmail || !safeEqualStrings(tokenEmail, activeEmail)) {
          return null;
        }
      } else {
        const envManager = getEnvManagerCredentials();
        const matchesEnvManager = Boolean(
          envManager && safeEqualStrings(tokenEmail, envManager.email)
        );
        const matchesStoredManager = adminManagersMap.has(tokenEmail);
        if (!matchesEnvManager && !matchesStoredManager) {
          return null;
        }
      }

      return { email: tokenEmail, role, jti: String(payload.jti) };
    } catch {
      return null;
    }
  }

  function extractBearerToken(req: express.Request): string | undefined {
    const authHeader = req.headers.authorization;
    if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
      return authHeader.slice(7).trim();
    }
    return undefined;
  }

  async function requireAdminAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
    await Promise.all([loadClaimedAdminCredential(), loadAdminManagers()]);
    const token = extractBearerToken(req);
    const verified = verifyAdminToken(token);
    if (!verified) {
      return res.status(401).json({ success: false, error: "Admin authentication required." });
    }
    (req as any).adminSession = verified;
    next();
  }

  async function requireMasterAdmin(req: express.Request, res: express.Response, next: express.NextFunction) {
    await Promise.all([loadClaimedAdminCredential(), loadAdminManagers()]);
    const token = extractBearerToken(req);
    const verified = verifyAdminToken(token);
    if (!verified) {
      return res.status(401).json({ success: false, error: "Master Admin authentication required." });
    }
    if (verified.role !== "master_admin") {
      return res.status(403).json({
        success: false,
        error: "Access denied. This action is restricted to Master Admin only.",
      });
    }
    (req as any).adminSession = verified;
    next();
  }

  serverApp.get("/api/admin/auth/status", async (req, res) => {
    await Promise.all([loadClaimedAdminCredential(), loadAdminManagers()]);
    const envCreds = getEnvAdminCredentials();
    const envManager = getEnvManagerCredentials();
    const mode: "env" | "claimed" | "unclaimed" = envCreds
      ? "env"
      : claimedAdminCredential
      ? "claimed"
      : "unclaimed";

    const verified = verifyAdminToken(extractBearerToken(req));
    res.json({
      configured: mode !== "unclaimed",
      mode,
      hasManagers: Boolean(envManager || adminManagersMap.size > 0),
      authenticated: Boolean(verified),
      ...(verified ? { adminEmail: verified.email, role: verified.role } : {}),
    });
  });

  serverApp.post("/api/admin/auth/setup", async (req, res) => {
    await Promise.all([loadClaimedAdminCredential(), loadAdminManagers()]);
    const envCreds = getEnvAdminCredentials();
    if (envCreds || claimedAdminCredential) {
      return res.status(409).json({
        success: false,
        error: "Master Admin credentials are already configured.",
      });
    }

    const rawEmail = String(req.body?.email || "").trim().toLowerCase();
    const rawSecret = String(req.body?.password ?? req.body?.pin ?? "").trim();

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) {
      return res.status(400).json({ success: false, error: "Enter a valid Master Admin email address." });
    }
    if (rawSecret.length < 4 || rawSecret.length > 128) {
      return res.status(400).json({
        success: false,
        error: "Master Admin password / PIN must be 4 to 128 characters.",
      });
    }

    const salt = crypto.randomBytes(16).toString("hex");
    const hash = crypto.scryptSync(rawSecret, salt, 64).toString("hex");
    claimedAdminCredential = { email: rawEmail, salt, hash };

    if (firestore) {
      try {
        await firestore.collection("appSettings").doc("admin_credentials").set({
          email: rawEmail,
          salt,
          hash,
          claimedAt: FieldValue.serverTimestamp(),
        });
      } catch {
        // Memory store remains active for current server process
      }
    }

    const token = signAdminToken(rawEmail, "master_admin");
    return res.json({
      success: true,
      token,
      email: rawEmail,
      role: "master_admin",
      mode: "claimed",
    });
  });

  serverApp.post("/api/admin/auth/login", async (req, res) => {
    const clientIp =
      String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "unknown")
        .split(",")[0]
        .trim();

    const now = Date.now();
    const attemptState = adminLoginAttempts.get(clientIp);
    if (attemptState && attemptState.lockedUntil > now) {
      const waitSecs = Math.ceil((attemptState.lockedUntil - now) / 1000);
      return res.status(429).json({
        success: false,
        error: `Too many failed attempts. Try again in ${waitSecs}s.`,
      });
    }

    await Promise.all([loadClaimedAdminCredential(), loadAdminManagers()]);
    const envCreds = getEnvAdminCredentials();
    const envManager = getEnvManagerCredentials();

    const requestedRoleRaw = req.body?.role ? String(req.body.role).trim() : "";
    const requestedRole: AdminRole | null =
      requestedRoleRaw === "master_admin"
        ? "master_admin"
        : requestedRoleRaw === "admin_manager"
        ? "admin_manager"
        : null;

    if (requestedRole === "master_admin" && !envCreds && !claimedAdminCredential) {
      return res.status(409).json({
        success: false,
        code: "ADMIN_UNCONFIGURED",
        error: "Master Admin credentials have not been set up yet.",
      });
    }

    if (requestedRole === "admin_manager" && !envManager && adminManagersMap.size === 0) {
      return res.status(409).json({
        success: false,
        code: "MANAGER_UNCONFIGURED",
        error: "No Admin Manager accounts exist yet. Ask the Master Admin to add one first.",
      });
    }

    if (!requestedRole && !envCreds && !claimedAdminCredential && !envManager && adminManagersMap.size === 0) {
      return res.status(409).json({
        success: false,
        code: "ADMIN_UNCONFIGURED",
        error: "Admin credentials have not been set up yet.",
      });
    }

    const rawEmail = String(req.body?.email || "").trim().toLowerCase();
    const rawSecret = String(req.body?.password ?? req.body?.pin ?? "").trim();

    if (!rawEmail || !rawSecret) {
      return res.status(400).json({
        success: false,
        error: "Admin email and password / PIN are required.",
      });
    }

    let isValid = false;
    let verifiedEmail = "";
    let verifiedRole: AdminRole = "master_admin";

    // Check Master Admin credentials if requestedRole is unset or master_admin
    if (requestedRole !== "admin_manager") {
      if (envCreds) {
        if (safeEqualStrings(rawEmail, envCreds.email) && safeEqualStrings(rawSecret, envCreds.secret)) {
          isValid = true;
          verifiedEmail = envCreds.email;
          verifiedRole = "master_admin";
        }
      } else if (claimedAdminCredential) {
        if (
          safeEqualStrings(rawEmail, claimedAdminCredential.email) &&
          verifyScryptSecret(rawSecret, claimedAdminCredential.salt, claimedAdminCredential.hash)
        ) {
          isValid = true;
          verifiedEmail = claimedAdminCredential.email;
          verifiedRole = "master_admin";
        }
      }
    }

    // Check Admin Manager credentials if requestedRole is unset (and master didn't match) or admin_manager
    if (!isValid && requestedRole !== "master_admin") {
      if (
        envManager &&
        safeEqualStrings(rawEmail, envManager.email) &&
        safeEqualStrings(rawSecret, envManager.secret)
      ) {
        isValid = true;
        verifiedEmail = envManager.email;
        verifiedRole = "admin_manager";
      } else {
        const storedManager = adminManagersMap.get(rawEmail);
        if (storedManager && verifyScryptSecret(rawSecret, storedManager.salt, storedManager.hash)) {
          isValid = true;
          verifiedEmail = storedManager.email;
          verifiedRole = "admin_manager";
        }
      }
    }

    if (!isValid) {
      const prevCount = attemptState && attemptState.lockedUntil <= now ? attemptState.count : 0;
      const nextCount = prevCount + 1;
      adminLoginAttempts.set(clientIp, {
        count: nextCount,
        lockedUntil: nextCount >= 5 ? now + 60_000 : 0,
      });
      return res.status(401).json({
        success: false,
        error:
          requestedRole === "admin_manager"
            ? "Access denied. Invalid Admin Manager email or password / PIN."
            : requestedRole === "master_admin"
            ? "Access denied. Invalid Master Admin email or password / PIN."
            : "Access denied. Invalid admin email or password / PIN.",
      });
    }

    adminLoginAttempts.delete(clientIp);
    const token = signAdminToken(verifiedEmail, verifiedRole);
    return res.json({
      success: true,
      token,
      email: verifiedEmail,
      role: verifiedRole,
    });
  });

  serverApp.post("/api/admin/auth/logout", async (req, res) => {
    const verified = verifyAdminToken(extractBearerToken(req));
    if (verified) {
      revokedAdminTokens.add(verified.jti);
    }
    return res.json({ success: true });
  });

  // Master Admin ONLY: Manage Admin Manager Accounts
  serverApp.get("/api/admin/managers", requireMasterAdmin, async (_req, res) => {
    const envManager = getEnvManagerCredentials();
    const managers: Array<{ email: string; name: string; source: string; createdAt: string }> = [];

    if (envManager) {
      managers.push({
        email: envManager.email,
        name: "Environment Manager",
        source: "env",
        createdAt: "Configured via Env",
      });
    }

    for (const rec of adminManagersMap.values()) {
      if (envManager && rec.email === envManager.email) continue;
      managers.push({
        email: rec.email,
        name: rec.name,
        source: "store",
        createdAt: rec.createdAt,
      });
    }

    return res.json({ success: true, managers });
  });

  serverApp.post("/api/admin/managers", requireMasterAdmin, async (req, res) => {
    const rawEmail = String(req.body?.email || "").trim().toLowerCase();
    const rawName = String(req.body?.name || "").trim();
    const rawSecret = String(req.body?.password ?? req.body?.pin ?? "").trim();

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) {
      return res.status(400).json({ success: false, error: "Enter a valid email address for Admin Manager." });
    }
    if (rawSecret.length < 4 || rawSecret.length > 128) {
      return res.status(400).json({
        success: false,
        error: "Manager password / PIN must be 4 to 128 characters.",
      });
    }

    const masterEnv = getEnvAdminCredentials();
    const masterEmail = masterEnv?.email || claimedAdminCredential?.email;
    if (masterEmail && safeEqualStrings(rawEmail, masterEmail)) {
      return res.status(400).json({
        success: false,
        error: "Cannot assign the Master Admin email as an Admin Manager.",
      });
    }

    const salt = crypto.randomBytes(16).toString("hex");
    const hash = crypto.scryptSync(rawSecret, salt, 64).toString("hex");
    const session = (req as any).adminSession;

    const record: AdminManagerRecord = {
      email: rawEmail,
      name: rawName || rawEmail.split("@")[0] || "Manager",
      salt,
      hash,
      createdAt: new Date().toISOString(),
      createdBy: session?.email || "master_admin",
    };

    adminManagersMap.set(rawEmail, record);
    await persistAdminManagers();

    return res.json({
      success: true,
      manager: {
        email: record.email,
        name: record.name,
        source: "store",
        createdAt: record.createdAt,
      },
    });
  });

  serverApp.delete("/api/admin/managers/:email", requireMasterAdmin, async (req, res) => {
    const targetEmail = decodeURIComponent(String(req.params.email || "")).trim().toLowerCase();
    if (!targetEmail) {
      return res.status(400).json({ success: false, error: "Manager email is required." });
    }

    const envManager = getEnvManagerCredentials();
    if (envManager && safeEqualStrings(targetEmail, envManager.email) && !adminManagersMap.has(targetEmail)) {
      return res.status(400).json({
        success: false,
        error: "Environment-configured manager must be removed from environment secrets.",
      });
    }

    adminManagersMap.delete(targetEmail);
    await persistAdminManagers();
    return res.json({ success: true });
  });

  function decodeFirestoreValue(val: any): any {
    if (!val || typeof val !== "object") return val;
    if ("stringValue" in val) return val.stringValue;
    if ("integerValue" in val) return Number(val.integerValue);
    if ("doubleValue" in val) return Number(val.doubleValue);
    if ("booleanValue" in val) return Boolean(val.booleanValue);
    if ("nullValue" in val) return null;
    if ("timestampValue" in val) return val.timestampValue;
    if ("arrayValue" in val) {
      return Array.isArray(val.arrayValue?.values)
        ? val.arrayValue.values.map(decodeFirestoreValue)
        : [];
    }
    if ("mapValue" in val) {
      const obj: Record<string, any> = {};
      const fields = val.mapValue?.fields || {};
      for (const [k, v] of Object.entries(fields)) {
        obj[k] = decodeFirestoreValue(v);
      }
      return obj;
    }
    return val;
  }

  function serializeFirestoreDocData(data: Record<string, any>): Record<string, any> {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(data || {})) {
      if (v && typeof v === "object" && typeof v.toDate === "function") {
        out[k] = v.toDate().toISOString();
      } else {
        out[k] = v;
      }
    }
    return out;
  }

  // Shared Admin + Manager Read-Only Transactions Endpoint
  serverApp.get("/api/admin/transactions", requireAdminAuth, async (_req, res) => {
    if (!firestore) {
      return res.status(503).json({ success: false, code: "ADMIN_SDK_UNAVAILABLE" });
    }
    try {
      const snap = await firestore
        .collection("transactions")
        .orderBy("createdAt", "desc")
        .limit(200)
        .get();
      const transactions = snap.docs.map((d: any) => ({
        id: d.id,
        ...serializeFirestoreDocData(d.data() || {}),
      }));
      return res.json({ success: true, transactions });
    } catch (err: any) {
      return res.status(503).json({
        success: false,
        code: "ADMIN_SDK_UNAVAILABLE",
        error: err?.message || "Could not fetch transactions.",
      });
    }
  });

  // Shared Admin + Manager Notifications Endpoints (no PII exposed)
  serverApp.get("/api/admin/notification-targets", requireAdminAuth, async (_req, res) => {
    if (!firestore) {
      return res.status(503).json({ success: false, code: "ADMIN_SDK_UNAVAILABLE" });
    }
    try {
      const snap = await firestore.collection("users").limit(300).get();
      const targets = snap.docs.map((d: any) => {
        const data = d.data() || {};
        return {
          id: d.id,
          username: String(data.username || "Player"),
          ign: data.ign ? String(data.ign) : "",
        };
      });
      return res.json({ success: true, targets });
    } catch (err: any) {
      return res.status(503).json({ success: false, code: "ADMIN_SDK_UNAVAILABLE", error: err?.message });
    }
  });

  serverApp.get("/api/admin/notifications", requireAdminAuth, async (_req, res) => {
    if (!firestore) {
      return res.status(503).json({ success: false, code: "ADMIN_SDK_UNAVAILABLE" });
    }
    try {
      const snap = await firestore
        .collection("notifications")
        .orderBy("createdAt", "desc")
        .limit(30)
        .get();
      const notifications = snap.docs.map((d: any) => ({
        id: d.id,
        ...serializeFirestoreDocData(d.data() || {}),
      }));
      return res.json({ success: true, notifications });
    } catch (err: any) {
      return res.status(503).json({ success: false, code: "ADMIN_SDK_UNAVAILABLE", error: err?.message });
    }
  });

  serverApp.post("/api/admin/notifications", requireAdminAuth, async (req, res) => {
    if (!firestore) {
      return res.status(503).json({ success: false, code: "ADMIN_SDK_UNAVAILABLE" });
    }
    try {
      const body = req.body || {};
      const title = String(body.title || "").trim();
      const message = String(body.message || "").trim();
      const audience = ["all", "match", "user"].includes(String(body.audience))
        ? String(body.audience)
        : "all";
      const type = ["alert", "tournament", "room_creds", "offer"].includes(String(body.type))
        ? String(body.type)
        : audience === "match"
        ? "tournament"
        : "alert";

      if (!title || !message) {
        return res.status(400).json({ success: false, error: "Title and message are required." });
      }

      const session = (req as any).adminSession;
      const docPayload: Record<string, any> = {
        title,
        message,
        type,
        audience,
        readBy: [],
        sentByRole: session?.role || "admin_manager",
        createdAt: FieldValue.serverTimestamp(),
      };

      if (audience === "match" && body.targetMatchId) {
        docPayload.targetMatchId = String(body.targetMatchId);
        docPayload.targetMatchTitle = String(body.targetMatchTitle || "Tournament");
        docPayload.actionPage = "tournaments";
        docPayload.actionText = "View Match";
      }
      if (audience === "user" && body.targetUserId) {
        docPayload.targetUserId = String(body.targetUserId);
        docPayload.targetUsername = String(body.targetUsername || "Player");
      }

      const ref = await firestore.collection("notifications").add(docPayload);
      return res.json({ success: true, id: ref.id });
    } catch (err: any) {
      return res.status(503).json({
        success: false,
        code: "ADMIN_SDK_UNAVAILABLE",
        error: err?.message || "Failed to send notification.",
      });
    }
  });

  serverApp.get("/api/admin/matches", requireAdminAuth, async (_req, res) => {
    try {
      if (firestore) {
        const [snap, credsSnap] = await Promise.all([
          firestore.collection("matches").get(),
          firestore.collection("matchCredentials").get().catch(() => null),
        ]);
        const credsMap: Record<string, any> = {};
        if (credsSnap) {
          credsSnap.docs.forEach((c: any) => {
            credsMap[c.id] = c.data();
          });
        }
        const matches = snap.docs.map((d: any) => {
          const data = d.data() || {};
          const cred = credsMap[d.id];
          const roomId = cred?.roomId ?? data.roomId ?? "";
          const roomPassword = cred?.roomPassword ?? data.roomPassword ?? "";
          const roomNotes = cred?.roomNotes ?? data.roomNotes ?? "";
          return {
            id: d.id,
            ...data,
            roomId,
            roomPassword,
            roomNotes,
            hasRoomCreds: Boolean(roomId && roomPassword) || Boolean(data.hasRoomCreds),
          };
        });
        return res.json({ matches });
      }
    } catch {
      // Fall back to Firestore REST read
    }

    try {
      const restUrl = `https://firestore.googleapis.com/v1/projects/${preferredProjectId}/databases/${encodeURIComponent(databaseId)}/documents/matches?pageSize=200&key=${firebaseConfig.apiKey}`;
      const restRes = await axios.get(restUrl, { timeout: 6000 });
      const docs = Array.isArray(restRes.data?.documents) ? restRes.data.documents : [];
      const matches = docs.map((docItem: any) => {
        const idParts = String(docItem.name || "").split("/");
        const id = idParts[idParts.length - 1];
        const decoded: Record<string, any> = { id };
        for (const [k, v] of Object.entries(docItem.fields || {})) {
          decoded[k] = decodeFirestoreValue(v);
        }
        return decoded;
      });
      return res.json({ matches });
    } catch (err: any) {
      return res.status(503).json({
        success: false,
        code: "ADMIN_SDK_UNAVAILABLE",
        error: err.message || "Could not load matches from server",
      });
    }
  });

  serverApp.post("/api/admin/matches", requireAdminAuth, async (req, res) => {
    const body = req.body || {};
    const title = String(body.title || "").trim();
    const gameId = String(body.gameId || "freefire").trim();
    const map = String(body.map || "Bermuda").trim();
    const time = String(body.time || "").trim();

    if (!title || !gameId || !map || !time) {
      return res.status(400).json({
        success: false,
        error: "Title, game, map, and scheduled time are required.",
      });
    }

    const parsedFee = Number(body.entryFee);
    if (!Number.isFinite(parsedFee) || parsedFee < 1) {
      return res.status(400).json({
        success: false,
        error: "Paid registration is required: Entry fee must be at least ₹1.",
      });
    }

    const allowedStatuses = new Set(["upcoming", "ongoing", "completed"]);
    const status = allowedStatuses.has(String(body.status)) ? String(body.status) : "upcoming";
    const totalSlots = Math.max(2, Number(body.totalSlots || body.maxPlayers || 48));
    const entryFee = Math.max(1, parsedFee);
    const prizeType = body.prizeType === "survival" ? "survival" : "perKill";
    const cleanRoomId = String(body.roomId || "").trim();
    const cleanRoomPass = String(body.roomPassword || "").trim();
    const cleanRoomNotes = String(body.roomNotes || "").trim();

    if (!firestore) {
      return res.status(503).json({ success: false, code: "ADMIN_SDK_UNAVAILABLE" });
    }

    try {
      const result = await firestore.runTransaction(async (tx: any) => {
        const counterRef = firestore.collection("meta").doc("counters");
        const counterSnap = await tx.get(counterRef);
        const newMatchNumber = counterSnap.exists
          ? Number(counterSnap.data()?.matchCount || 0) + 1
          : 1;
        const displayId = `#${newMatchNumber.toString().padStart(3, "0")}`;

        const matchData: Record<string, any> = {
          title,
          gameId,
          modeId: String(body.modeId || "br_solo"),
          image: String(body.image || "").trim(),
          entryFee,
          maxPlayers: totalSlots,
          totalSlots,
          time,
          map,
          mode: String(body.mode || "Solo"),
          section: String(body.section || "Battle Royale"),
          matchNumber: newMatchNumber,
          displayId,
          playersCount: 0,
          players: [],
          status,
          prizeType,
          roomId: "",
          roomPassword: "",
          roomNotes: "",
          hasRoomCreds: Boolean(cleanRoomId && cleanRoomPass),
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        };

        if (prizeType === "survival") {
          const prizeDist = body.prizeDistribution || {};
          const sumDist = Object.values(prizeDist).reduce(
            (sum: number, v: any) => sum + (Number(v) || 0),
            0
          );
          const finalPool = Number(sumDist) > 0 ? Number(sumDist) : Number(body.prizePool || 0);
          matchData.perKillAmount = 0;
          matchData.winnersCount = Number(body.winnersCount || 1);
          matchData.prizeDistribution = prizeDist;
          matchData.prizePool = finalPool;
          matchData.prize = body.prize
            ? String(body.prize).startsWith("₹")
              ? String(body.prize)
              : `₹${body.prize}`
            : `₹${finalPool}`;
          matchData.positionWinnersCount = 0;
          matchData.positionPrizeDistribution = {};
        } else {
          const prizePool = Number(body.prizePool || 0);
          matchData.perKillAmount = Number(body.perKillAmount || 0);
          matchData.prizePool = prizePool;
          matchData.prize = `₹${prizePool}`;
          matchData.positionWinnersCount = Number(body.positionWinnersCount || 0);
          matchData.positionPrizeDistribution = body.positionPrizeDistribution || {};
          matchData.winnersCount = 0;
          matchData.prizeDistribution = {};
        }

        const newMatchRef = firestore.collection("matches").doc();
        tx.set(newMatchRef, matchData);
        if (cleanRoomId || cleanRoomPass || cleanRoomNotes) {
          tx.set(firestore.collection("matchCredentials").doc(newMatchRef.id), {
            matchId: newMatchRef.id,
            roomId: cleanRoomId,
            roomPassword: cleanRoomPass,
            roomNotes: cleanRoomNotes,
            updatedAt: FieldValue.serverTimestamp(),
          });
        }
        tx.set(counterRef, { matchCount: newMatchNumber }, { merge: true });
        return { id: newMatchRef.id, displayId };
      });

      return res.json({ success: true, ...result });
    } catch (err: any) {
      const msg = String(err?.message || "");
      if (msg.includes("PERMISSION_DENIED") || msg.includes("Could not load the default credentials")) {
        return res.status(503).json({
          success: false,
          code: "ADMIN_SDK_UNAVAILABLE",
          error: "Server Firebase Admin permissions unavailable.",
        });
      }
      return res.status(500).json({ success: false, error: msg || "Failed to create match" });
    }
  });

  serverApp.patch("/api/admin/matches/:id", requireAdminAuth, async (req, res) => {
    const matchId = String(req.params.id || "").trim();
    if (!matchId || !/^[a-zA-Z0-9_-]+$/.test(matchId)) {
      return res.status(400).json({ success: false, error: "Invalid match ID" });
    }
    if (!firestore) {
      return res.status(503).json({ success: false, code: "ADMIN_SDK_UNAVAILABLE" });
    }

    const body = req.body || {};
    const updates: Record<string, any> = { updatedAt: FieldValue.serverTimestamp() };

    if (typeof body.title === "string" && body.title.trim()) updates.title = body.title.trim();
    if (typeof body.gameId === "string" && body.gameId.trim()) updates.gameId = body.gameId.trim();
    if (typeof body.modeId === "string") updates.modeId = body.modeId;
    if (typeof body.image === "string") updates.image = body.image.trim();
    if (typeof body.map === "string" && body.map.trim()) updates.map = body.map.trim();
    if (typeof body.mode === "string" && body.mode.trim()) updates.mode = body.mode.trim();
    if (typeof body.section === "string" && body.section.trim()) updates.section = body.section.trim();
    if (typeof body.time === "string" && body.time.trim()) updates.time = body.time.trim();
    if (body.entryFee !== undefined) {
      const fee = Number(body.entryFee);
      if (!Number.isFinite(fee) || fee < 1) {
        return res.status(400).json({ success: false, error: "Entry fee must be at least ₹1." });
      }
      updates.entryFee = fee;
    }
    if (body.totalSlots !== undefined) {
      const slots = Math.max(2, Number(body.totalSlots));
      updates.totalSlots = slots;
      updates.maxPlayers = slots;
    }
    if (["upcoming", "ongoing", "completed"].includes(String(body.status))) {
      updates.status = String(body.status);
    }

    const hasRoomPayload =
      body.roomId !== undefined || body.roomPassword !== undefined || body.roomNotes !== undefined;
    const cleanRoomId = body.roomId !== undefined ? String(body.roomId).trim() : undefined;
    const cleanRoomPass = body.roomPassword !== undefined ? String(body.roomPassword).trim() : undefined;
    const cleanRoomNotes = body.roomNotes !== undefined ? String(body.roomNotes).trim() : undefined;

    if (hasRoomPayload) {
      updates.roomId = "";
      updates.roomPassword = "";
      updates.roomNotes = "";
      updates.hasRoomCreds = Boolean(cleanRoomId && cleanRoomPass);
    }

    if (body.prizeType === "perKill" || body.prizeType === "survival") {
      updates.prizeType = body.prizeType;
      if (body.prizeType === "survival") {
        const prizeDist = body.prizeDistribution || {};
        const sumDist = Object.values(prizeDist).reduce(
          (sum: number, v: any) => sum + (Number(v) || 0),
          0
        );
        const finalPool = Number(sumDist) > 0 ? Number(sumDist) : Number(body.prizePool || 0);
        updates.perKillAmount = 0;
        updates.winnersCount = Number(body.winnersCount || 1);
        updates.prizeDistribution = prizeDist;
        updates.prizePool = finalPool;
        updates.prize = body.prize
          ? String(body.prize).startsWith("₹")
            ? String(body.prize)
            : `₹${body.prize}`
          : `₹${finalPool}`;
        updates.positionWinnersCount = 0;
        updates.positionPrizeDistribution = {};
      } else {
        const prizePool = Number(body.prizePool || 0);
        updates.perKillAmount = Number(body.perKillAmount || 0);
        updates.prizePool = prizePool;
        updates.prize = `₹${prizePool}`;
        updates.positionWinnersCount = Number(body.positionWinnersCount || 0);
        updates.positionPrizeDistribution = body.positionPrizeDistribution || {};
        updates.winnersCount = 0;
        updates.prizeDistribution = {};
      }
    }

    try {
      await firestore.collection("matches").doc(matchId).update(updates);
      if (hasRoomPayload) {
        await firestore.collection("matchCredentials").doc(matchId).set(
          {
            matchId,
            ...(cleanRoomId !== undefined ? { roomId: cleanRoomId } : {}),
            ...(cleanRoomPass !== undefined ? { roomPassword: cleanRoomPass } : {}),
            ...(cleanRoomNotes !== undefined ? { roomNotes: cleanRoomNotes } : {}),
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
      }
      return res.json({ success: true });
    } catch (err: any) {
      const msg = String(err?.message || "");
      if (msg.includes("PERMISSION_DENIED") || msg.includes("Could not load the default credentials")) {
        return res.status(503).json({
          success: false,
          code: "ADMIN_SDK_UNAVAILABLE",
          error: "Server Firebase Admin permissions unavailable.",
        });
      }
      return res.status(500).json({ success: false, error: msg || "Failed to update match" });
    }
  });

  serverApp.delete("/api/admin/matches/:id", requireMasterAdmin, async (req, res) => {
    const matchId = String(req.params.id || "").trim();
    if (!matchId || !/^[a-zA-Z0-9_-]+$/.test(matchId)) {
      return res.status(400).json({ success: false, error: "Invalid match ID" });
    }
    if (!firestore) {
      return res.status(503).json({ success: false, code: "ADMIN_SDK_UNAVAILABLE" });
    }

    try {
      await firestore.runTransaction(async (tx: any) => {
        const matchRef = firestore.collection("matches").doc(matchId);
        const matchSnap = await tx.get(matchRef);
        if (!matchSnap.exists) return;

        const matchData = matchSnap.data() || {};
        const players = Array.isArray(matchData.players) ? matchData.players : [];
        const entryFee = Number(matchData.entryFee || 0);

        if (matchData.status !== "completed" && players.length > 0 && entryFee > 0) {
          for (const player of players) {
            if (!player?.userId || typeof player.userId !== "string") continue;
            const userRef = firestore.collection("users").doc(player.userId);
            tx.update(userRef, { "wallet.deposit": FieldValue.increment(entryFee) });
            const transRef = firestore.collection("transactions").doc();
            tx.set(transRef, {
              userId: player.userId,
              type: "refund",
              amount: entryFee,
              matchId,
              status: "completed",
              title: `REFUND: ${matchData.displayId || "#000"}`,
              createdAt: FieldValue.serverTimestamp(),
            });
          }
        }
        tx.delete(matchRef);
        tx.delete(firestore.collection("matchCredentials").doc(matchId));
      });

      return res.json({ success: true });
    } catch (err: any) {
      const msg = String(err?.message || "");
      if (msg.includes("PERMISSION_DENIED") || msg.includes("Could not load the default credentials")) {
        return res.status(503).json({
          success: false,
          code: "ADMIN_SDK_UNAVAILABLE",
          error: "Server Firebase Admin permissions unavailable.",
        });
      }
      return res.status(500).json({ success: false, error: msg || "Failed to delete match" });
    }
  });

  // API Catch-all for undefined routes
  serverApp.all("/api/*", (req, res) => {
    res.status(404).json({ success: false, error: `API route ${req.method} ${req.originalUrl} not found` });
  });

  // Global error handler for API routes
  serverApp.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (req.path.startsWith("/api/")) {
      console.error(`[API Error] ${req.method} ${req.path}:`, err);
      return res.status(500).json({ 
        success: false, 
        error: "Internal Server Error", 
        message: err.message 
      });
    }
    next(err);
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    serverApp.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    serverApp.use(express.static(distPath));
    serverApp.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  serverApp.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
