import { 
  collection, 
  doc, 
  getDoc, 
  getDocFromServer,
  setDoc, 
  deleteDoc,
  getDocs, 
  getDocsFromServer,
  query, 
  where, 
  serverTimestamp, 
  runTransaction,
  writeBatch 
} from 'firebase/firestore';
import { db, auth, isFirebaseConfigured } from './firebase';
import { StorageService, AttachmentService } from './storage';
import { Business, Village, Customer, Transaction, VillageSummary, DashboardMetrics, AppUser, StoreActivityStats, Product, UnitOfMeasurement, UnitConversion, Supplier, SupplierPayment, PurchaseInvoice, StockItemSummary, StockAdjustment, DailyExpenseItem, DailyCashClosing, DayTransactionItem } from '../types';
import { calculateCustomerBalance, calculateVillageSummaries, calculateDashboardMetrics, calculateCustomerDueDate } from './accounting';
import { toPaise } from '../utils/money';
import { isDayPast9PM } from '../utils/date';
import { 
  getBusinessIdFromEmail, 
  isLegacyOwner, 
  LEGACY_BUSINESS_ID, 
  LEGACY_BUSINESS_TENANT_ID, 
  LEGACY_OWNER_EMAIL,
  getCounterCustomerId,
  isCounterCustomerId 
} from '../utils/tenant';
import { SYSTEM_DEFAULT_UOMS, SYSTEM_DEFAULT_CONVERSIONS } from '../data/defaultUOMs';

/**
 * Strips all `undefined` fields from an object recursively.
 * Cloud Firestore setDoc/fTx.set crashes synchronously with:
 * "Function DocumentReference.set() called with invalid data. Unsupported field value: undefined"
 */
export function cleanForFirestore<T extends Record<string, any>>(obj: T): Record<string, any> {
  const result: Record<string, any> = {};
  for (const key of Object.keys(obj)) {
    const val = obj[key];
    if (val !== undefined) {
      if (Array.isArray(val)) {
        result[key] = val
          .filter((item) => item !== undefined)
          .map((item) => {
            if (
              item !== null &&
              typeof item === 'object' &&
              !(item instanceof Date) &&
              typeof (item as any).toMillis !== 'function'
            ) {
              return cleanForFirestore(item);
            }
            return item;
          });
      } else if (
        val !== null &&
        typeof val === 'object' &&
        !(val instanceof Date) &&
        typeof (val as any).toMillis !== 'function'
      ) {
        result[key] = cleanForFirestore(val);
      } else {
        result[key] = val;
      }
    }
  }
  return result;
}

/**
 * Ensures strict tenant isolation by stripping out auto-seeded demo/preloaded products.
 * Any product with an ID starting with 'prod_seed_' is a demo item and must never
 * pollute a real business catalog or show up across tenant screens.
 */
export function sanitizeProductList(raw: Product[]): { cleaned: Product[]; hadSeed: boolean } {
  if (!Array.isArray(raw)) return { cleaned: [], hadSeed: false };
  const cleaned = raw.filter((p) => {
    if (!p || typeof p !== 'object') return false;
    if (typeof p.id === 'string' && p.id.startsWith('prod_seed_')) {
      return false;
    }
    return true;
  });
  return { cleaned, hadSeed: cleaned.length !== raw.length };
}

function toMillisSafe(val: any): number {
  if (!val) return 0;
  if (typeof val === 'object' && typeof val.toMillis === 'function') {
    return val.toMillis();
  }
  const ms = new Date(val).getTime();
  return isNaN(ms) ? 0 : ms;
}

function formatFirestoreError(err: any): string {
  const code = err?.code || '';
  const msg = err?.message || String(err || '');
  if (code === 'resource-exhausted' || /quota exceeded/i.test(msg)) {
    return '⚠️ Firebase Daily Quota खत्म हो गया है (20,000 Writes/day)। कल दोपहर 1:30 PM पर रीसेट होगा या Blaze Plan चालू करें।';
  }
  if (code === 'permission-denied') {
    return 'क्लाउड अनुमति नहीं मिली (कृपया दोबारा लॉगिन करें)।';
  }
  return msg;
}

async function assertEmailAuthenticated(): Promise<void> {
  const isTestEnv = typeof process !== 'undefined' && process.env && process.env.JEST_WORKER_ID !== undefined;
  if (isTestEnv) {
    return;
  }
  if (auth && typeof (auth as any).authStateReady === 'function') {
    await Promise.race([
      (auth as any).authStateReady(),
      new Promise((resolve) => setTimeout(resolve, 2000)),
    ]).catch(() => {});
  }
  const isGuest = await StorageService.getIsGuest();
  const firebaseEmail = auth?.currentUser?.email;
  if (isGuest || !firebaseEmail || !firebaseEmail.trim()) {
    throw new Error('Firebase लॉगिन सेशन सक्रिय नहीं है (Auth Null)। कृपया ईमेल-पासवर्ड से दोबारा लॉगिन करें।');
  }
}

function mergeProductLists(
  localList: Product[],
  remoteList: Product[]
): { merged: Product[]; hasLocalAdditionsOrUpdates: boolean } {
  const mergedMap = new Map<string, Product>();
  remoteList.forEach((p) => {
    if (p && p.id) mergedMap.set(p.id, p);
  });

  let hasLocalAdditionsOrUpdates = false;
  localList.forEach((localP) => {
    if (!localP || !localP.id) return;
    const remoteP = mergedMap.get(localP.id);
    if (!remoteP) {
      mergedMap.set(localP.id, localP);
      hasLocalAdditionsOrUpdates = true;
    } else {
      const localTime = localP.updatedAt ? new Date(localP.updatedAt).getTime() : 0;
      const remoteTime = remoteP.updatedAt ? new Date(remoteP.updatedAt).getTime() : 0;
      if (localTime > remoteTime) {
        mergedMap.set(localP.id, localP);
        hasLocalAdditionsOrUpdates = true;
      }
    }
  });

  return { merged: Array.from(mergedMap.values()), hasLocalAdditionsOrUpdates };
}

// Short-lived freshness tracker so tab switching doesn't re-download 500+ Firestore docs every second
const lastRemoteSyncMap = new Map<string, number>();
const SYNC_COOLDOWN_MS = 20_000;

function isSyncFresh(key: string): boolean {
  const ts = lastRemoteSyncMap.get(key);
  return ts !== undefined && Date.now() - ts < SYNC_COOLDOWN_MS;
}

function markSyncFresh(key: string): void {
  lastRemoteSyncMap.set(key, Date.now());
}

// Mutex lock so auto-sync and manual sync never run concurrently for the same store
const inFlightSyncMap = new Map<string, Promise<any>>();

function toFirestoreRestValue(val: any): any {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return { integerValue: '0' };
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (typeof val === 'string') return { stringValue: val };
  if (val instanceof Date) return { timestampValue: val.toISOString() };
  if (Array.isArray(val)) {
    return {
      arrayValue: {
        values: val.filter((v) => v !== undefined).map(toFirestoreRestValue),
      },
    };
  }
  if (typeof val === 'object') {
    const fields: Record<string, any> = {};
    for (const k of Object.keys(val)) {
      const v = val[k];
      if (v !== undefined) {
        fields[k] = toFirestoreRestValue(v);
      }
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

async function commitDocsViaRest(
  items: { col: string; id: string; data: Record<string, any> }[]
): Promise<void> {
  if (!items.length) return;
  const idToken = await auth?.currentUser?.getIdToken?.();
  if (!idToken) {
    throw { code: 'permission-denied', message: 'Firebase लॉगिन टोकन उपलब्ध नहीं है (कृपया दोबारा लॉगिन करें)।' };
  }
  const projectId = (db as any)?.app?.options?.projectId || 'khata-ledger-ebb57';
  const writes = items.map(({ col, id, data }) => {
    const cleaned = cleanForFirestore(data);
    const fields: Record<string, any> = {};
    for (const k of Object.keys(cleaned)) {
      fields[k] = toFirestoreRestValue(cleaned[k]);
    }
    return {
      update: {
        name: `projects/${projectId}/databases/(default)/documents/${col}/${id}`,
        fields,
      },
      updateMask: { fieldPaths: Object.keys(fields) },
    };
  });

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 10000) : null;
  try {
    const res = await fetch(
      `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents:commit`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${idToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ writes }),
        signal: controller?.signal,
      }
    );
    if (!res.ok) {
      const errJson = await res.json().catch(() => ({}));
      const status = errJson?.error?.status || '';
      const msg = errJson?.error?.message || `HTTP ${res.status}`;
      if (res.status === 429 || status === 'RESOURCE_EXHAUSTED' || /quota/i.test(msg)) {
        throw { code: 'resource-exhausted', message: `Quota exceeded (${msg})` };
      }
      if (res.status === 401 || res.status === 403 || status === 'PERMISSION_DENIED') {
        throw { code: 'permission-denied', message: msg };
      }
      throw new Error(msg);
    }
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function commitBatchResilient(
  items: { col: string; id: string; data: Record<string, any> }[],
  label: string
): Promise<void> {
  if (!items.length || !db) return;
  try {
    const batch = writeBatch(db);
    items.forEach(({ col, id, data }) => {
      batch.set(
        doc(db!, col, id),
        cleanForFirestore({ ...data, serverTimestamp: serverTimestamp() }),
        { merge: true }
      );
    });
    await Promise.race([
      batch.commit(),
      new Promise<void>((_, reject) =>
        setTimeout(() => reject(new Error(`⚠️ ${label} टाइमआउट (6s)`)), 6000)
      ),
    ]);
  } catch (sdkErr: any) {
    if (sdkErr?.code === 'resource-exhausted') {
      throw sdkErr;
    }
    await commitDocsViaRest(items);
  }
}

const DEMO_RECORD_IDS = new Set([
  'vil_sikandarpur',
  'vil_rampur',
  'vil_mohanpur',
  'cust_shivnandan',
  'cust_manoj',
  'cust_rajesh',
]);

export function isDemoRecordId(id?: string): boolean {
  if (!id || typeof id !== 'string') return false;
  return id.startsWith('prod_seed_') || id.startsWith('tx_sn_') || DEMO_RECORD_IDS.has(id);
}

async function syncMutationWithOutbox(
  businessId: string,
  rawItems: { col: string; id: string; op: 'upsert' | 'delete'; order: number; data?: Record<string, any> }[],
  label = 'डेटा सिंक'
): Promise<void> {
  const items = rawItems.filter((i) => i && i.id && !isDemoRecordId(i.id));
  if (!businessId || !items.length) return;
  await StorageService.enqueueOutboxItems(businessId, items);

  if (!isFirebaseConfigured() || !db || !auth?.currentUser) return;
  const keys = items.map((i) => `${i.col}:${i.id}`);
  const upserts = items.filter((i) => i.op === 'upsert' && i.data);
  const deletes = items.filter((i) => i.op === 'delete');

  Promise.resolve()
    .then(async () => {
      if (upserts.length > 0) {
        await commitBatchResilient(
          upserts.map((u) => ({ col: u.col, id: u.id, data: u.data! })),
          label
        );
      }
      for (const del of deletes) {
        await deleteDoc(doc(db!, del.col, del.id));
      }
      await StorageService.removeOutboxItems(businessId, keys);
      const nowIso = new Date().toISOString();
      StorageService.setSyncStatus(businessId, {
        lastSyncAt: nowIso,
        lastAttemptAt: nowIso,
        lastError: undefined,
      }).catch(() => {});
    })
    .catch(async (err) => {
      const msg = formatFirestoreError(err);
      await StorageService.markOutboxFailed(businessId, keys, msg).catch(() => {});
      StorageService.setSyncStatus(businessId, {
        lastAttemptAt: new Date().toISOString(),
        lastError: msg,
      }).catch(() => {});
    });
}

async function flushOutboxQueue(
  businessId: string
): Promise<{ flushed: number; failed: number; lastError?: string }> {
  if (!isFirebaseConfigured() || !db || !auth?.currentUser) {
    return { flushed: 0, failed: 0 };
  }
  const queue = await StorageService.getOutboxQueue(businessId);
  if (!queue.length) return { flushed: 0, failed: 0 };

  // Strip any demo/seed items so they never leave local storage
  const demoKeys = queue.filter((q) => isDemoRecordId(q.id)).map((q) => q.key);
  if (demoKeys.length > 0) {
    await StorageService.removeOutboxItems(businessId, demoKeys);
  }
  const realQueue = queue.filter((q) => !isDemoRecordId(q.id));
  if (!realQueue.length) return { flushed: 0, failed: 0 };

  const sorted = [...realQueue].sort((a, b) => a.order - b.order);
  const upserts = sorted.filter((q) => q.op === 'upsert' && q.data);
  const deletes = sorted.filter((q) => q.op === 'delete');
  let flushed = 0;
  let failed = 0;
  let lastError: string | undefined;

  for (let i = 0; i < upserts.length; i += 200) {
    const chunk = upserts.slice(i, i + 200);
    const keys = chunk.map((c) => c.key);
    try {
      await commitBatchResilient(
        chunk.map((c) => ({ col: c.col, id: c.id, data: c.data! })),
        'सिंक कतार (Outbox)'
      );
      await StorageService.removeOutboxItems(businessId, keys);
      flushed += chunk.length;
    } catch (err: any) {
      lastError = formatFirestoreError(err);
      await StorageService.markOutboxFailed(businessId, keys, lastError);
      failed += chunk.length;
    }
  }

  for (const del of deletes) {
    try {
      await deleteDoc(doc(db, del.col, del.id));
      await StorageService.removeOutboxItems(businessId, [del.key]);
      flushed++;
    } catch (err: any) {
      lastError = formatFirestoreError(err);
      await StorageService.markOutboxFailed(businessId, [del.key], lastError);
      failed++;
    }
  }

  return { flushed, failed, lastError };
}

export const DataRepository = {
  invalidateSyncCache(businessId: string): void {
    for (const key of Array.from(lastRemoteSyncMap.keys())) {
      if (key.includes(businessId)) {
        lastRemoteSyncMap.delete(key);
      }
    }
  },
  // -------------------------------------------------------------
  // BUSINESS PROFILE & MULTI-TENANCY
  // -------------------------------------------------------------
  async getBusiness(businessId: string): Promise<Business | null> {
    if (isFirebaseConfigured() && db) {
      try {
        const snap = await getDocs(query(collection(db, 'businesses'), where('id', '==', businessId)));
        if (!snap.empty) {
          const remoteBiz = snap.docs[0].data() as Business;
          await StorageService.saveBusiness(remoteBiz);
          return remoteBiz;
        }
      } catch (err) {
        console.warn('Firestore getBusiness fallback to storage:', err);
      }
    }
    return (await StorageService.getBusiness(businessId)) || StorageService.getCurrentBusiness();
  },

  async getAllBusinesses(): Promise<Business[]> {
    const list: Business[] = [];
    if (isFirebaseConfigured() && db) {
      try {
        const snap = await getDocs(collection(db, 'businesses'));
        snap.forEach((d) => {
          const data = d.data() as Business;
          if (data && data.id) {
            // Filter out empty temporary duplicate
            if (data.id === 'biz_sukhveersinghkush_gmail_com') return;
            list.push(data);
          }
        });
      } catch (err) {
        console.warn('Firestore getAllBusinesses error:', err);
      }
    }

    const uniqueMap = new Map<string, Business>();
    list.forEach((b) => {
      // For biz_default_1, make sure Sukhveer's email is visible
      if (b.id === LEGACY_BUSINESS_ID && !b.ownerEmail) {
        b.ownerEmail = LEGACY_OWNER_EMAIL;
      }
      uniqueMap.set(b.id, b);
    });

    const current = await StorageService.getCurrentBusiness();
    if (current && !uniqueMap.has(current.id) && current.id !== 'biz_sukhveersinghkush_gmail_com') {
      if (current.id === LEGACY_BUSINESS_ID && !current.ownerEmail) {
        current.ownerEmail = LEGACY_OWNER_EMAIL;
      }
      uniqueMap.set(current.id, current);
    }
    return Array.from(uniqueMap.values());
  },

  async getStoreActivityOverview(): Promise<StoreActivityStats[]> {
    const allBusinesses = await this.getAllBusinesses();

    let customersList: Customer[] = [];
    let villagesList: Village[] = [];
    let transactionsList: Transaction[] = [];

    if (isFirebaseConfigured() && db) {
      try {
        const curBiz = await StorageService.getCurrentBusiness();
        if (curBiz) {
          await this.syncLocalDataToFirestore(curBiz.id).catch(() => {});
        }

        const [cSnap, vSnap, tSnap] = await Promise.all([
          getDocs(collection(db, 'customers')),
          getDocs(collection(db, 'villages')),
          getDocs(collection(db, 'transactions')),
        ]);

        customersList = cSnap.docs.map((d) => d.data() as Customer);
        villagesList = vSnap.docs.map((d) => d.data() as Village);
        transactionsList = tSnap.docs.map((d) => d.data() as Transaction);
      } catch (err) {
        console.warn('Firestore getStoreActivityOverview error:', err);
      }
    }

    const now = new Date();
    const sevenDaysAgoMs = now.getTime() - 7 * 24 * 60 * 60 * 1000;
    const statsList: StoreActivityStats[] = [];

    // Auto-discover any stores present in customers or transactions that might not have a business document
    const knownBizIds = new Set(allBusinesses.map((b) => b.id));
    knownBizIds.add(LEGACY_BUSINESS_TENANT_ID);

    const candidateIds = new Set<string>();
    customersList.forEach((c) => {
      if (c.businessId) candidateIds.add(c.businessId);
    });
    transactionsList.forEach((t) => {
      if (t.businessId) candidateIds.add(t.businessId);
    });

    for (const bId of candidateIds) {
      if (!knownBizIds.has(bId) && bId !== 'biz_guest') {
        knownBizIds.add(bId);
        const derivedEmail = bId.startsWith('biz_') ? bId.replace('biz_', '').replace(/_/g, '.') : '';
        const syntheticBiz: Business = {
          id: bId,
          name: `दुकान (${derivedEmail.split('@')[0] || bId})`,
          ownerName: derivedEmail ? derivedEmail.split('@')[0] : 'दुकानदार',
          phone: '',
          currency: 'INR',
          ownerEmail: derivedEmail.includes('@') ? derivedEmail : undefined,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        allBusinesses.push(syntheticBiz);
      }
    }

    for (const biz of allBusinesses) {
      // Find customers for this biz
      let bizCustomers = customersList.filter(
        (c) => c.businessId === biz.id || (biz.id === LEGACY_BUSINESS_ID && c.businessId === LEGACY_BUSINESS_TENANT_ID)
      );
      if (bizCustomers.length === 0) {
        bizCustomers = await StorageService.getCustomers(biz.id);
        if (bizCustomers.length === 0 && biz.id === LEGACY_BUSINESS_ID) {
          bizCustomers = await StorageService.getCustomers(LEGACY_BUSINESS_TENANT_ID);
        }
      }

      // Find villages for this biz
      let bizVillages = villagesList.filter(
        (v) => v.businessId === biz.id || (biz.id === LEGACY_BUSINESS_ID && v.businessId === LEGACY_BUSINESS_TENANT_ID)
      );
      if (bizVillages.length === 0) {
        bizVillages = await StorageService.getVillages(biz.id);
        if (bizVillages.length === 0 && biz.id === LEGACY_BUSINESS_ID) {
          bizVillages = await StorageService.getVillages(LEGACY_BUSINESS_TENANT_ID);
        }
      }

      // Find transactions for this biz
      let bizTxs = transactionsList.filter(
        (t) => t.businessId === biz.id || (biz.id === LEGACY_BUSINESS_ID && t.businessId === LEGACY_BUSINESS_TENANT_ID)
      );
      if (bizTxs.length === 0) {
        bizTxs = await StorageService.getTransactions(biz.id);
        if (bizTxs.length === 0 && biz.id === LEGACY_BUSINESS_ID) {
          bizTxs = await StorageService.getTransactions(LEGACY_BUSINESS_TENANT_ID);
        }
      }

      let creditSaleCount = 0;
      let paymentCount = 0;
      let latestTxDate: string | undefined = undefined;
      let latestTxTimeMs = 0;
      let totalOutstandingPaise = 0;

      for (const t of bizTxs) {
        if (t.type === 'CREDIT_SALE') {
          creditSaleCount++;
        } else if (t.type === 'PAYMENT') {
          paymentCount++;
        }

        const txTimeStr = t.createdAt || t.date;
        if (txTimeStr) {
          const txTimeMs = new Date(txTimeStr).getTime();
          if (!isNaN(txTimeMs) && txTimeMs > latestTxTimeMs) {
            latestTxTimeMs = txTimeMs;
            latestTxDate = txTimeStr;
          }
        }
      }

      for (const c of bizCustomers) {
        if (c.currentBalancePaise && c.currentBalancePaise > 0) {
          totalOutstandingPaise += c.currentBalancePaise;
        }
        const cTimeStr = c.updatedAt || c.createdAt;
        if (cTimeStr) {
          const cTimeMs = new Date(cTimeStr).getTime();
          if (!isNaN(cTimeMs) && cTimeMs > latestTxTimeMs) {
            latestTxTimeMs = cTimeMs;
            latestTxDate = cTimeStr;
          }
        }
      }

      for (const v of bizVillages) {
        const vTimeStr = (v as any).updatedAt || (v as any).createdAt;
        if (vTimeStr) {
          const vTimeMs = new Date(vTimeStr).getTime();
          if (!isNaN(vTimeMs) && vTimeMs > latestTxTimeMs) {
            latestTxTimeMs = vTimeMs;
            latestTxDate = vTimeStr;
          }
        }
      }

      const pUpdatedAt = (biz as any).productsUpdatedAt;
      if (pUpdatedAt) {
        const pTimeMs = new Date(pUpdatedAt).getTime();
        if (!isNaN(pTimeMs) && pTimeMs > latestTxTimeMs) {
          latestTxTimeMs = pTimeMs;
          latestTxDate = pUpdatedAt;
        }
      }

      const isActive = latestTxTimeMs > 0 && latestTxTimeMs >= sevenDaysAgoMs;

      const productCount = Array.isArray((biz as any).productsCatalog)
        ? (biz as any).productsCatalog.length
        : 0;

      statsList.push({
        business: biz,
        customerCount: bizCustomers.length,
        villageCount: bizVillages.length,
        creditSaleCount,
        paymentCount,
        totalTransactionCount: bizTxs.length,
        lastActiveDate: latestTxDate,
        isActive,
        totalOutstandingPaise,
        productCount,
      });
    }

    statsList.sort((a, b) => {
      const aTime = a.lastActiveDate ? new Date(a.lastActiveDate).getTime() : 0;
      const bTime = b.lastActiveDate ? new Date(b.lastActiveDate).getTime() : 0;
      return bTime - aTime;
    });

    return statsList;
  },

  async getOrCreateBusinessForUser(user: AppUser): Promise<Business> {
    const email = user.email || '';
    const targetBusinessId = email ? getBusinessIdFromEmail(email) : 'biz_guest';

    // 1. Try local cache first for instant (0ms) response
    const cachedBiz = await StorageService.getBusiness(targetBusinessId);
    if (cachedBiz) {
      // Sync in background from Firestore
      if (isFirebaseConfigured() && db) {
        getDocs(query(collection(db, 'businesses'), where('id', '==', targetBusinessId)))
          .then(async (snap) => {
            if (!snap.empty) {
              const remoteBiz = snap.docs[0].data() as Business;
              await StorageService.saveBusiness(remoteBiz);
            } else if (auth?.currentUser) {
              await this.saveBusiness(cachedBiz);
            }
          })
          .catch((err) => console.warn('Background getBusiness error:', err));
      }
      return cachedBiz;
    }

    // 2. Check Firestore for this specific user's business
    if (isFirebaseConfigured() && db) {
      try {
        const snap = await getDocs(query(collection(db, 'businesses'), where('id', '==', targetBusinessId)));
        if (!snap.empty) {
          const remoteBiz = snap.docs[0].data() as Business;
          if (targetBusinessId === LEGACY_BUSINESS_ID && !remoteBiz.ownerEmail) {
            remoteBiz.ownerEmail = email.toLowerCase();
            this.saveBusiness(remoteBiz).catch(() => {});
          }
          await StorageService.saveBusiness(remoteBiz);
          return remoteBiz;
        }
      } catch (err) {
        console.warn('Firestore getBusiness error:', err);
      }
    }

    // 3. Fallback for legacy owner (Sukhveer): ensure biz_default_1 is used
    if (targetBusinessId === LEGACY_BUSINESS_ID) {
      const legBiz = (await StorageService.getBusiness(LEGACY_BUSINESS_ID)) || (await StorageService.getCurrentBusiness());
      if (legBiz) {
        const updatedLegBiz: Business = {
          ...legBiz,
          id: LEGACY_BUSINESS_ID,
          ownerEmail: email.toLowerCase(),
          updatedAt: new Date().toISOString(),
        };
        await this.saveBusiness(updatedLegBiz);
        return updatedLegBiz;
      }
    }

    // 4. Create new isolated business for new user
    const newBiz: Business = {
      id: targetBusinessId,
      name: user.displayName || (email.split('@')[0] ? `${email.split('@')[0]} की दुकान` : 'लेजर (Ledger)'),
      ownerName: user.displayName || email.split('@')[0] || 'दुकानदार',
      phone: '',
      currency: 'INR',
      ownerEmail: email.toLowerCase(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await this.saveBusiness(newBiz);
    return newBiz;
  },

  async saveBusiness(business: Business): Promise<void> {
    await StorageService.saveBusiness(business);
    const bizPayload = { ...business, updatedAt: new Date().toISOString() };
    await StorageService.enqueueOutboxItems(business.id, [
      { col: 'businesses', id: business.id, op: 'upsert', order: 0, data: bizPayload },
    ]);
    if (isFirebaseConfigured() && db) {
      if (auth && typeof (auth as any).authStateReady === 'function') {
        await Promise.race([
          (auth as any).authStateReady(),
          new Promise((resolve) => setTimeout(resolve, 2000)),
        ]).catch(() => {});
      }
      if (!auth?.currentUser) {
        await StorageService.setSyncStatus(business.id, {
          lastAttemptAt: new Date().toISOString(),
          lastError: 'दुकान प्रोफ़ाइल सिंक नहीं हुई (Auth Null)। कृपया दोबारा लॉगिन करें।',
        }).catch(() => {});
        return;
      }
      try {
        await commitBatchResilient(
          [{ col: 'businesses', id: business.id, data: bizPayload }],
          'दुकान प्रोफ़ाइल'
        );
        await StorageService.removeOutboxItems(business.id, [`businesses:${business.id}`]);
      } catch (err: any) {
        await StorageService.setSyncStatus(business.id, {
          lastAttemptAt: new Date().toISOString(),
          lastError: formatFirestoreError(err),
        }).catch(() => {});
        console.warn('Firestore saveBusiness error:', err);
      }
    }
  },

  // -------------------------------------------------------------
  // VILLAGES
  // -------------------------------------------------------------
  async getVillages(businessId: string, forceRefresh = false): Promise<Village[]> {
    let localVillages = await StorageService.getVillages(businessId);

    // If local cache is empty and this is the legacy owner, check legacy key
    if (localVillages.length === 0 && businessId === LEGACY_BUSINESS_TENANT_ID) {
      const legLocal = await StorageService.getVillages(LEGACY_BUSINESS_ID);
      if (legLocal.length > 0) {
        localVillages = legLocal.map((v) => ({ ...v, businessId }));
        await StorageService.saveVillages(businessId, localVillages);
      }
    }

    if (isFirebaseConfigured() && db) {
      const syncVillagesTask = async () => {
        try {
          const snap = await getDocs(query(collection(db, 'villages'), where('businessId', '==', businessId)));
          if (!snap.empty) {
            const list = snap.docs.map((d) => d.data() as Village);
            await StorageService.saveVillages(businessId, list);
            return list;
          } else if (businessId === LEGACY_BUSINESS_TENANT_ID) {
            const legSnap = await getDocs(query(collection(db, 'villages'), where('businessId', '==', LEGACY_BUSINESS_ID)));
            if (!legSnap.empty) {
              const list = legSnap.docs.map((d) => ({ ...d.data(), businessId } as Village));
              await StorageService.saveVillages(businessId, list);
              list.forEach((v) => {
                setDoc(doc(db, 'villages', v.id), { ...v, serverTimestamp: serverTimestamp() }, { merge: true }).catch(() => {});
              });
              return list;
            }
          }
        } catch (err) {
          console.warn('Firestore getVillages error:', err);
        }
        return localVillages;
      };

      if (!forceRefresh && localVillages.length > 0) {
        // FAST 0ms PATH: Return local cache immediately, sync in background
        syncVillagesTask().catch(() => {});
        return [...localVillages];
      }

      // Explicit pull-to-refresh or empty local cache: await Firestore
      return await syncVillagesTask();
    }
    return [...localVillages];
  },

  async saveVillage(village: Village): Promise<{ success: boolean; error?: string }> {
    await assertEmailAuthenticated();
    const villages = await StorageService.getVillages(village.businessId);
    // Duplicate village name check (case-insensitive)
    const duplicate = villages.find(
      (v) => v.id !== village.id && v.name.trim().toLowerCase() === village.name.trim().toLowerCase()
    );
    if (duplicate) {
      return { success: false, error: 'A village with this name already exists' };
    }

    const index = villages.findIndex((v) => v.id === village.id);
    if (index >= 0) {
      villages[index] = { ...village, updatedAt: new Date().toISOString() };
      // Also update villageName in customers who belong to this village
      const customers = await StorageService.getCustomers(village.businessId);
      let custsChanged = false;
      customers.forEach((c) => {
        if (c.villageId === village.id) {
          c.villageName = village.name;
          custsChanged = true;
        }
      });
      if (custsChanged) {
        await StorageService.saveCustomers(village.businessId, customers);
      }
    } else {
      villages.push(village);
    }

    await StorageService.saveVillages(village.businessId, villages);
    await StorageService.enqueueOutboxItems(village.businessId, [
      { col: 'villages', id: village.id, op: 'upsert', order: 1, data: village },
    ]);

    if (isFirebaseConfigured() && db && auth?.currentUser) {
      setDoc(doc(db, 'villages', village.id), cleanForFirestore({
        ...village,
        serverTimestamp: serverTimestamp(),
      }))
        .then(() => StorageService.removeOutboxItems(village.businessId, [`villages:${village.id}`]))
        .catch((err) => {
          console.warn('Firestore saveVillage error (queued in outbox):', err);
        });
    }

    return { success: true };
  },

  async deleteVillage(businessId: string, villageId: string): Promise<{ success: boolean; error?: string }> {
    await assertEmailAuthenticated();
    const villages = await StorageService.getVillages(businessId);
    const targetVillage = villages.find((v) => v.id === villageId);
    const villageName = targetVillage?.name;

    const filtered = villages.filter((v) => v.id !== villageId && v.id !== 'other');
    await StorageService.saveVillages(businessId, filtered);

    // Unassign customers from this deleted village (ledger and balance remain 100% safe)
    const customers = await StorageService.getCustomers(businessId);
    let custsChanged = false;
    customers.forEach((c) => {
      if (
        c.villageId === villageId ||
        (villageId === 'other' && (!c.villageId || c.villageId === 'other' || c.villageName === 'Other')) ||
        (villageName && c.villageName === villageName)
      ) {
        c.villageId = '';
        c.villageName = '';
        c.updatedAt = new Date().toISOString();
        custsChanged = true;
      }
    });
    if (custsChanged) {
      await StorageService.saveCustomers(businessId, customers);
    }

    // Also clear denormalized villageName on transactions
    if (villageName || villageId === 'other') {
      const txs = await StorageService.getTransactions(businessId);
      let txChanged = false;
      txs.forEach((tx) => {
        if ((villageName && tx.villageName === villageName) || (villageId === 'other' && tx.villageName === 'Other')) {
          tx.villageName = '';
          txChanged = true;
        }
      });
      if (txChanged) {
        await StorageService.saveTransactions(businessId, txs);
      }
    }

    if (isFirebaseConfigured() && db && villageId !== 'other') {
      try {
        await deleteDoc(doc(db, 'villages', villageId));
      } catch (err) {
        console.warn('Firestore deleteVillage error:', err);
      }
    }

    return { success: true };
  },

  // -------------------------------------------------------------
  // CUSTOMERS
  // -------------------------------------------------------------
  async getCustomers(businessId: string, forceRefresh = false): Promise<Customer[]> {
    let localCustomers = await StorageService.getCustomers(businessId);

    // If local cache is empty and this is the legacy owner, check legacy key
    if (localCustomers.length === 0 && businessId === LEGACY_BUSINESS_TENANT_ID) {
      const legLocal = await StorageService.getCustomers(LEGACY_BUSINESS_ID);
      if (legLocal.length > 0) {
        localCustomers = legLocal.map((c) => ({ ...c, businessId }));
        await StorageService.saveCustomers(businessId, localCustomers);
      }
    }

    if (isFirebaseConfigured() && db) {
      const syncCustomersTask = async () => {
        try {
          const snap = await getDocs(query(collection(db, 'customers'), where('businessId', '==', businessId)));
          if (!snap.empty) {
            const list = snap.docs.map((d) => d.data() as Customer);
            const currentLocal = await StorageService.getCustomers(businessId);
            const mergedMap = new Map<string, Customer>();
            currentLocal.forEach((c) => mergedMap.set(c.id, c));
            list.forEach((c) => {
              const existing = mergedMap.get(c.id);
              if (!existing || new Date(c.updatedAt).getTime() >= new Date(existing.updatedAt).getTime()) {
                mergedMap.set(c.id, c);
              }
            });
            const mergedList = Array.from(mergedMap.values());
            await StorageService.saveCustomers(businessId, mergedList);
            return mergedList;
          } else if (businessId === LEGACY_BUSINESS_TENANT_ID) {
            const legSnap = await getDocs(query(collection(db, 'customers'), where('businessId', '==', LEGACY_BUSINESS_ID)));
            if (!legSnap.empty) {
              const list = legSnap.docs.map((d) => ({ ...d.data(), businessId } as Customer));
              await StorageService.saveCustomers(businessId, list);
              list.forEach((c) => {
                setDoc(doc(db, 'customers', c.id), { ...c, serverTimestamp: serverTimestamp() }, { merge: true }).catch(() => {});
              });
              return list;
            }
          }
        } catch (err) {
          console.warn('Firestore getCustomers error:', err);
        }
        return localCustomers;
      };

      const syncKey = `customers_${businessId}`;
      if ((!forceRefresh || isSyncFresh(syncKey)) && localCustomers.length > 0) {
        // FAST 0ms PATH: Return local cache immediately; sync in background only if stale
        if (!isSyncFresh(syncKey)) {
          syncCustomersTask().then(() => markSyncFresh(syncKey)).catch(() => {});
        }
        return [...localCustomers];
      }

      // Explicit pull-to-refresh or empty local cache: await Firestore
      const res = await syncCustomersTask();
      markSyncFresh(syncKey);
      return res;
    }
    return [...localCustomers];
  },

  async getOrCreateCounterCustomer(businessId: string): Promise<Customer> {
    const counterId = getCounterCustomerId(businessId);
    const customers = await StorageService.getCustomers(businessId);
    const existing = customers.find((c) => c.id === counterId || isCounterCustomerId(c.id));
    if (existing) {
      return existing;
    }

    // Check in Firestore if available
    if (isFirebaseConfigured() && db) {
      try {
        const snap = await getDoc(doc(db, 'customers', counterId));
        if (snap.exists()) {
          const remoteCust = snap.data() as Customer;
          await StorageService.saveCustomers(businessId, [...customers, remoteCust]);
          return remoteCust;
        }
      } catch (err) {
        console.warn('Firestore getOrCreateCounterCustomer error:', err);
      }
    }

    // Create virtual counter customer
    const newCounterCust: Customer = {
      id: counterId,
      businessId,
      name: 'फुटकर / काउंटर ग्राहक',
      villageId: 'other',
      villageName: 'काउंटर बिक्री',
      mobile: '',
      openingBalancePaise: 0,
      currentBalancePaise: 0,
      totalCreditPaise: 0,
      totalPaymentPaise: 0,
      transactionCount: 0,
      status: 'ACTIVE',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const updated = [...customers, newCounterCust];
    await StorageService.saveCustomers(businessId, updated);

    if (isFirebaseConfigured() && db) {
      setDoc(
        doc(db, 'customers', counterId),
        cleanForFirestore({
          ...newCounterCust,
          serverTimestamp: serverTimestamp(),
        }),
        { merge: true }
      ).catch(() => {});
    }

    return newCounterCust;
  },

  async saveCustomer(customer: Customer): Promise<{ success: boolean; customer: Customer; error?: string }> {
    await assertEmailAuthenticated();
    const customers = await StorageService.getCustomers(customer.businessId);

    // Duplicate check: Customer with same name AND same village (either creation or modification)
    const normName = customer.name.trim().toLowerCase();
    const targetVillageId = (customer.villageId || '').trim();
    const targetVillageName = (customer.villageName || '').trim().toLowerCase();

    const duplicate = customers.find((c) => {
      // Exclude current customer when modifying
      if (c.id === customer.id) return false;

      const cName = c.name.trim().toLowerCase();
      if (cName !== normName) return false;

      const cVillageId = (c.villageId || '').trim();
      const cVillageName = (c.villageName || '').trim().toLowerCase();

      if (targetVillageId && cVillageId) {
        return targetVillageId === cVillageId || (targetVillageName && cVillageName && targetVillageName === cVillageName);
      }
      return targetVillageName === cVillageName;
    });

    if (duplicate) {
      return {
        success: false,
        customer,
        error: 'DUPLICATE_CUSTOMER',
      };
    }

    const index = customers.findIndex((c) => c.id === customer.id);
    let updatedCustomer = { ...customer };

    if (index >= 0) {
      updatedCustomer.updatedAt = new Date().toISOString();
      const prevCustomer = customers[index];
      customers[index] = updatedCustomer;

      // Update denormalized customer name and village on transactions if changed
      if (prevCustomer.name !== updatedCustomer.name || prevCustomer.villageName !== updatedCustomer.villageName) {
        const txs = await StorageService.getTransactions(customer.businessId);
        let txChanged = false;
        txs.forEach((tx) => {
          if (tx.customerId === customer.id) {
            tx.customerName = updatedCustomer.name;
            tx.villageName = updatedCustomer.villageName;
            txChanged = true;
          }
        });
        if (txChanged) {
          await StorageService.saveTransactions(customer.businessId, txs);
        }
      }
    } else {
      // New customer: initialize currentBalance to openingBalance
      updatedCustomer.currentBalancePaise = customer.openingBalancePaise || 0;
      updatedCustomer.totalCreditPaise = 0;
      updatedCustomer.totalPaymentPaise = 0;
      updatedCustomer.transactionCount = 0;
      customers.push(updatedCustomer);
    }

    await StorageService.saveCustomers(customer.businessId, customers);
    await StorageService.enqueueOutboxItems(customer.businessId, [
      { col: 'customers', id: customer.id, op: 'upsert', order: 2, data: updatedCustomer },
    ]);
    this.invalidateSyncCache(customer.businessId);

    if (isFirebaseConfigured() && db && auth?.currentUser) {
      try {
        await commitBatchResilient(
          [{ col: 'customers', id: customer.id, data: updatedCustomer }],
          'ग्राहक सेव'
        );
        await StorageService.removeOutboxItems(customer.businessId, [`customers:${customer.id}`]);
      } catch (err) {
        console.warn('Firestore saveCustomer error (queued in outbox):', err);
      }
    }

    return { success: true, customer: updatedCustomer };
  },

  async deleteCustomer(businessId: string, customerId: string): Promise<{ success: boolean; error?: string }> {
    await assertEmailAuthenticated();
    const txs = await StorageService.getTransactions(businessId);
    const hasTransactions = txs.some((t) => t.customerId === customerId);
    if (hasTransactions) {
      return { success: false, error: 'HAS_TRANSACTIONS' };
    }

    const customers = await StorageService.getCustomers(businessId);
    const filteredCustomers = customers.filter((c) => c.id !== customerId);
    await StorageService.saveCustomers(businessId, filteredCustomers);

    if (isFirebaseConfigured() && db) {
      try {
        await deleteDoc(doc(db, 'customers', customerId));
      } catch (err) {
        console.warn('Firestore deleteCustomer error:', err);
      }
    }

    return { success: true };
  },

  // -------------------------------------------------------------
  // TRANSACTIONS & BALANCE RECONCILIATION
  // -------------------------------------------------------------
  async syncLocalDataToFirestore(
    businessId: string,
    onProgress?: (info: { percent: number; label: string; completed: number; total: number; failed: number }) => void
  ): Promise<{
    businessId: string;
    authEmail: string | null;
    businessSynced: boolean;
    localVillageCount: number;
    remoteVillageCount: number;
    syncedVillageCount: number;
    localCustCount: number;
    remoteCustCount: number;
    syncedCustCount: number;
    localProdCount: number;
    remoteProdCount: number;
    syncedProdCount: number;
    localCategoryCount: number;
    localTxCount: number;
    remoteTxCount: number;
    unsyncedTxCount: number;
    syncedTxCount: number;
    failedTxCount: number;
    errors: string[];
    lastError?: string;
  }> {
    const existingSync = inFlightSyncMap.get(businessId);
    if (existingSync) {
      return existingSync;
    }
    const syncPromise = this._runSyncLocalDataToFirestore(businessId, onProgress).finally(() => {
      inFlightSyncMap.delete(businessId);
    });
    inFlightSyncMap.set(businessId, syncPromise);
    return syncPromise;
  },

  async _runSyncLocalDataToFirestore(
    businessId: string,
    onProgress?: (info: { percent: number; label: string; completed: number; total: number; failed: number }) => void
  ): Promise<{
    businessId: string;
    authEmail: string | null;
    businessSynced: boolean;
    localVillageCount: number;
    remoteVillageCount: number;
    syncedVillageCount: number;
    localCustCount: number;
    remoteCustCount: number;
    syncedCustCount: number;
    localProdCount: number;
    remoteProdCount: number;
    syncedProdCount: number;
    localCategoryCount: number;
    localTxCount: number;
    remoteTxCount: number;
    unsyncedTxCount: number;
    syncedTxCount: number;
    failedTxCount: number;
    errors: string[];
    lastError?: string;
  }> {
    const report = {
      businessId,
      authEmail: auth?.currentUser?.email || null,
      businessSynced: false,
      localVillageCount: 0,
      remoteVillageCount: 0,
      syncedVillageCount: 0,
      localCustCount: 0,
      remoteCustCount: 0,
      syncedCustCount: 0,
      localProdCount: 0,
      remoteProdCount: 0,
      syncedProdCount: 0,
      localCategoryCount: 0,
      localTxCount: 0,
      remoteTxCount: 0,
      unsyncedTxCount: 0,
      syncedTxCount: 0,
      failedTxCount: 0,
      errors: [] as string[],
      lastError: undefined as string | undefined,
    };
    const addStepError = (stepLabel: string, err: any) => {
      const msg = `${stepLabel}: ${formatFirestoreError(err)}`;
      if (!report.errors.includes(msg)) {
        report.errors.push(msg);
      }
      report.lastError = report.errors.join('\n');
    };
    const emit = (percent: number, label: string, completed = 0, total = 0) => {
      if (onProgress) {
        onProgress({ percent: Math.min(100, Math.max(0, Math.round(percent))), label, completed, total, failed: report.failedTxCount });
      }
    };
    if (!isFirebaseConfigured() || !db) {
      report.lastError = 'Firebase configured नहीं है';
      emit(100, 'Firebase कॉन्फ़िगर नहीं है');
      return report;
    }
    if (auth && typeof (auth as any).authStateReady === 'function') {
      await Promise.race([
        (auth as any).authStateReady(),
        new Promise((resolve) => setTimeout(resolve, 3000)),
      ]).catch(() => {});
    }
    if (!auth?.currentUser) {
      report.lastError = 'Firebase लॉगिन सेशन सक्रिय नहीं है (Auth Null)। कृपया लॉगआउट करके दोबारा ईमेल-पासवर्ड से लॉगिन करें।';
      emit(100, 'लॉगिन सेशन सक्रिय नहीं है');
      return report;
    }

    const withTimeout = <T,>(promise: Promise<T>, ms: number, label: string): Promise<T> =>
      Promise.race([
        promise,
        new Promise<T>((_, reject) =>
          setTimeout(() => reject(new Error(`⚠️ ${label} टाइमआउट (${ms / 1000}s) — संभवतः Firebase Daily Quota पूरा है या सर्वर धीमा है। डेटा IndexedDB में सुरक्षित है।`)), ms)
        ),
      ]);

    const commitBatchResilient = async (
      items: { col: string; id: string; data: Record<string, any> }[],
      label: string
    ): Promise<void> => {
      if (!items.length || !db) return;
      try {
        const batch = writeBatch(db);
        items.forEach(({ col, id, data }) => {
          batch.set(
            doc(db!, col, id),
            cleanForFirestore({ ...data, serverTimestamp: serverTimestamp() }),
            { merge: true }
          );
        });
        await withTimeout(batch.commit(), 6000, label);
      } catch (sdkErr: any) {
        if (sdkErr?.code === 'resource-exhausted') {
          throw sdkErr;
        }
        // Fallback to direct Firestore REST commit (bypasses jammed SDK write queue & returns exact HTTP error)
        await commitDocsViaRest(items);
      }
    };
    try {
      emit(3, 'सिंक कतार (Outbox) जांची जा रही है...');
      const outboxRes = await flushOutboxQueue(businessId);
      if (outboxRes.lastError && outboxRes.failed > 0) {
        addStepError('सिंक कतार (Outbox)', outboxRes.lastError);
      }

      emit(5, 'क्लाउड और लोकल डेटा जांचा जा रहा है...');

      // Read all local IndexedDB collections and server snapshots in parallel (1 round-trip instead of 5!)
      const [localVillages, localCusts, rawLocalProducts, localTxs] = await Promise.all([
        StorageService.getVillages(businessId),
        StorageService.getCustomers(businessId),
        StorageService.getProducts(businessId),
        StorageService.getTransactions(businessId),
      ]);

      const { cleaned: sanitizedLocal, hadSeed } = sanitizeProductList(rawLocalProducts);
      let localProducts = sanitizedLocal;
      if (hadSeed) {
        await StorageService.saveProducts(businessId, sanitizedLocal);
      }

      const [preBizSnap, vSnap, custSnap, prodSnap, txSnap] = await Promise.all([
        withTimeout(getDocFromServer(doc(db, 'businesses', businessId)), 12000, 'दुकान प्रोफ़ाइल जांच'),
        localVillages.length > 0
          ? withTimeout(getDocsFromServer(query(collection(db, 'villages'), where('businessId', '==', businessId))), 12000, 'गाँव लोड')
          : Promise.resolve(null),
        localCusts.length > 0
          ? withTimeout(getDocsFromServer(query(collection(db, 'customers'), where('businessId', '==', businessId))), 12000, 'ग्राहक लोड')
          : Promise.resolve(null),
        localProducts.length > 0
          ? withTimeout(getDocsFromServer(query(collection(db, 'products'), where('businessId', '==', businessId))), 12000, 'प्रोडक्ट लोड').catch(() => null)
          : Promise.resolve(null),
        localTxs.length > 0
          ? withTimeout(getDocsFromServer(query(collection(db, 'transactions'), where('businessId', '==', businessId))), 12000, 'लेन-देन लोड')
          : Promise.resolve(null),
      ]);

      // 0. Ensure Business Profile exists on Firestore first
      if (!preBizSnap.exists()) {
        let localBiz = (await StorageService.getBusiness(businessId)) || (await StorageService.getCurrentBusiness());
        if (!localBiz || localBiz.id !== businessId) {
          const email = auth?.currentUser?.email || '';
          localBiz = {
            id: businessId,
            name: auth?.currentUser?.displayName || (email.split('@')[0] ? `${email.split('@')[0]} की दुकान` : 'लेजर (Ledger)'),
            ownerName: auth?.currentUser?.displayName || email.split('@')[0] || 'दुकानदार',
            phone: '',
            currency: 'INR',
            ownerEmail: email.toLowerCase(),
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          };
        }
        await commitBatchResilient(
          [{ col: 'businesses', id: businessId, data: { ...localBiz, updatedAt: new Date().toISOString() } }],
          'दुकान प्रोफ़ाइल सिंक'
        );
        await StorageService.saveBusiness(localBiz);
      }
      report.businessSynced = true;

      // 1. Sync Villages
      report.localVillageCount = localVillages.length;
      if (localVillages.length > 0 && vSnap) {
        report.remoteVillageCount = vSnap.size;
        const remoteVIds = new Set(vSnap.docs.map((d) => d.id));
        const unsyncedVillages = localVillages.filter((v) => !remoteVIds.has(v.id) && !isDemoRecordId(v.id));
        for (let i = 0; i < unsyncedVillages.length; i += 200) {
          const chunk = unsyncedVillages.slice(i, i + 200);
          try {
            await commitBatchResilient(
              chunk.map((v) => ({ col: 'villages', id: v.id, data: v })),
              'गाँव बैच सिंक'
            );
            report.syncedVillageCount += chunk.length;
            report.remoteVillageCount += chunk.length;
          } catch (vErr: any) {
            addStepError('गाँव सिंक', vErr);
          }
        }
      }

      // 2. Sync Customers (lifecycle step 2 — never blocked by transaction failures)
      report.localCustCount = localCusts.length;
      if (localCusts.length > 0 && custSnap) {
        report.remoteCustCount = custSnap.size;
        emit(35, `ग्राहक सिंक हो रहे हैं (${localCusts.length})...`);
        const remoteCustMap = new Map<string, any>();
        custSnap.docs.forEach((d) => remoteCustMap.set(d.id, d.data()));
        const custsToPush = localCusts.filter((c) => {
          if (isDemoRecordId(c.id)) return false;
          const remote = remoteCustMap.get(c.id);
          if (!remote) return true;
          const localTime = toMillisSafe(c.updatedAt);
          const remoteTime = toMillisSafe(remote?.updatedAt);
          // Only push if local record is genuinely newer (>2s) to avoid redundant writes
          return localTime > remoteTime + 2000;
        });

        for (let i = 0; i < custsToPush.length; i += 200) {
          const chunk = custsToPush.slice(i, i + 200);
          try {
            await commitBatchResilient(
              chunk.map((c) => ({ col: 'customers', id: c.id, data: c })),
              'ग्राहक बैच सिंक'
            );
            const newCount = chunk.filter((c) => !remoteCustMap.has(c.id)).length;
            report.syncedCustCount += chunk.length;
            report.remoteCustCount += newCount;
          } catch (custErr: any) {
            addStepError('ग्राहक सिंक', custErr);
            console.warn('Sync customer batch error (continuing):', custErr);
          }
          emit(35 + ((i + chunk.length) / Math.max(1, custsToPush.length)) * 20, `ग्राहक सिंक (${i + chunk.length}/${custsToPush.length})...`);
        }
      }

      emit(55, 'प्रोडक्ट व रेट मास्टर सिंक...');

      // 3. Sync User-Created Products to both businesses/{id}.productsCatalog AND standalone products collection
      try {
        const remoteCatalog = preBizSnap.exists() && Array.isArray(preBizSnap.data()?.productsCatalog)
          ? sanitizeProductList(preBizSnap.data()!.productsCatalog as Product[]).cleaned
          : [];
        const remoteColProducts = prodSnap
          ? sanitizeProductList(prodSnap.docs.map((d) => d.data() as Product)).cleaned
          : [];
        const { merged: withCol } = mergeProductLists(localProducts, remoteColProducts);
        const { merged, hasLocalAdditionsOrUpdates } = mergeProductLists(withCol, remoteCatalog);

        report.localProdCount = merged.length;
        report.localCategoryCount = new Set(merged.map((p) => p.category).filter(Boolean)).size;
        report.remoteProdCount = remoteColProducts.length;

        if (merged.length > 0) {
          await StorageService.saveProducts(businessId, merged);
          if (hasLocalAdditionsOrUpdates || hadSeed || remoteCatalog.length === 0) {
            await commitBatchResilient(
              [{ col: 'businesses', id: businessId, data: { productsCatalog: merged, productsUpdatedAt: new Date().toISOString() } }],
              'प्रोडक्ट कैटलॉग सिंक'
            );
          }

          // Also sync custom products to standalone `products` collection (only missing or newer)
          if (prodSnap) {
            const remoteProdMap = new Map<string, any>();
            prodSnap.docs.forEach((d) => remoteProdMap.set(d.id, d.data()));
            const prodsToPush = merged.filter((p) => {
              const remote = remoteProdMap.get(p.id);
              if (!remote) return true;
              return toMillisSafe(p.updatedAt || p.createdAt) > toMillisSafe(remote.updatedAt || remote.createdAt) + 2000;
            });
            for (let i = 0; i < prodsToPush.length; i += 200) {
              const chunk = prodsToPush.slice(i, i + 200);
              await commitBatchResilient(
                chunk.map((p) => ({ col: 'products', id: p.id, data: p })),
                'प्रोडक्ट बैच सिंक'
              );
              const newCount = chunk.filter((p) => !remoteProdMap.has(p.id)).length;
              report.syncedProdCount += chunk.length;
              report.remoteProdCount += newCount;
            }
          }
        }
      } catch (prodErr: any) {
        addStepError('प्रोडक्ट सिंक', prodErr);
        console.warn('Sync products error (continuing):', prodErr);
      }

      emit(70, 'लेन-देन (सेल व पेमेंट) सिंक हो रहे हैं...');
      // 4. Sync Transactions (lifecycle step 4 — Sale, Payment, etc.)
      report.localTxCount = localTxs.length;
      if (localTxs.length > 0 && txSnap) {
        report.remoteTxCount = txSnap.size;
        const remoteIds = new Set(txSnap.docs.map((d) => d.id));

        const unsynced = localTxs.filter((t) => !remoteIds.has(t.id) && !isDemoRecordId(t.id));
        report.unsyncedTxCount = unsynced.length;
        if (unsynced.length > 0) {
          for (let i = 0; i < unsynced.length; i += 200) {
            const chunk = unsynced.slice(i, i + 200);
            try {
              await commitBatchResilient(
                chunk.map((tx) => ({
                  col: 'transactions',
                  id: tx.id,
                  data: {
                    ...tx,
                    amountPaise: Math.round(Number(tx.amountPaise) || 0),
                  },
                })),
                'ट्रांजैक्शन सिंक'
              );
              report.syncedTxCount += chunk.length;
              report.remoteTxCount += chunk.length;
            } catch (batchErr: any) {
              const formattedErr = formatFirestoreError(batchErr);
              const isQuotaOrAuth =
                batchErr?.code === 'resource-exhausted' ||
                batchErr?.code === 'permission-denied' ||
                /टाइमआउट|quota/i.test(formattedErr);
              if (isQuotaOrAuth) {
                report.failedTxCount += unsynced.length - i;
                addStepError('ट्रांजैक्शन सिंक', batchErr);
                break;
              }
              for (const tx of chunk) {
                try {
                  await commitBatchResilient(
                    [
                      {
                        col: 'transactions',
                        id: tx.id,
                        data: {
                          ...tx,
                          amountPaise: Math.round(Number(tx.amountPaise) || 0),
                        },
                      },
                    ],
                    'ट्रांजैक्शन सिंक'
                  );
                  report.syncedTxCount++;
                } catch (txErr: any) {
                  report.failedTxCount++;
                  addStepError('ट्रांजैक्शन सिंक', txErr || batchErr);
                }
              }
            }
            const pct = 70 + ((i + chunk.length) / unsynced.length) * 20;
            emit(pct, `लेन-देन सिंक (${i + chunk.length}/${unsynced.length})...`, report.syncedTxCount, unsynced.length);
          }
        }
      }

      // 5. Sync all secondary entry collections using one shared table-driven loop
      const secondarySpecs: {
        collectionName: string;
        label: string;
        getLocal: () => Promise<any[]>;
      }[] = [
        { collectionName: 'uoms', label: 'UOM', getLocal: () => StorageService.getUOMs(businessId) },
        { collectionName: 'uom_conversions', label: 'UOM कन्वर्जन', getLocal: () => StorageService.getUOMConversions(businessId) },
        { collectionName: 'suppliers', label: 'सप्लायर', getLocal: () => StorageService.getSuppliers(businessId) },
        { collectionName: 'purchases', label: 'खरीद बिल', getLocal: () => StorageService.getPurchases(businessId) },
        { collectionName: 'supplier_payments', label: 'सप्लायर भुगतान', getLocal: () => StorageService.getSupplierPayments(businessId) },
        { collectionName: 'stock_adjustments', label: 'स्टॉक एडजस्टमेंट', getLocal: () => StorageService.getStockAdjustments(businessId) },
        { collectionName: 'daily_expenses', label: 'दैनिक खर्च', getLocal: () => StorageService.getDailyExpenses(businessId) },
        { collectionName: 'daily_cash_closings', label: 'गल्ला क्लोजिंग', getLocal: () => StorageService.getDailyCashClosings(businessId) },
      ];

      emit(92, 'खरीद, स्टॉक, सप्लायर व गल्ला सिंक...');
      const localLists = await Promise.all(secondarySpecs.map((s) => s.getLocal()));
      const remoteSnaps = await Promise.all(
        secondarySpecs.map((spec, idx) =>
          localLists[idx].length > 0
            ? withTimeout(
                getDocsFromServer(query(collection(db, spec.collectionName), where('businessId', '==', businessId))),
                12000,
                `${spec.label} लोड`
              ).catch(() => null)
            : Promise.resolve(null)
        )
      );

      for (let idx = 0; idx < secondarySpecs.length; idx++) {
        const spec = secondarySpecs[idx];
        const localItems = localLists[idx];
        const rSnap = remoteSnaps[idx];
        if (!localItems.length || !rSnap) continue;

        const remoteMap = new Map<string, any>();
        rSnap.docs.forEach((d) => remoteMap.set(d.id, d.data()));
        const toPush = localItems.filter((item) => {
          if (!item || !item.id || item.isSystemDefault || isDemoRecordId(item.id)) return false;
          const remote = remoteMap.get(item.id);
          if (!remote) return true;
          const localTime = toMillisSafe(item.updatedAt || item.createdAt);
          const remoteTime = toMillisSafe(remote.updatedAt || remote.createdAt);
          return localTime > remoteTime + 2000;
        });

        for (let i = 0; i < toPush.length; i += 200) {
          const chunk = toPush.slice(i, i + 200);
          try {
            await commitBatchResilient(
              chunk.map((item) => ({ col: spec.collectionName, id: item.id, data: item })),
              `${spec.label} सिंक`
            );
          } catch (secErr: any) {
            addStepError(spec.label, secErr);
            console.warn(`Sync ${spec.collectionName} error (continuing):`, secErr);
          }
        }
      }
    } catch (err: any) {
      addStepError('सामान्य सिंक', err);
      console.warn('syncLocalDataToFirestore error:', err);
    }
    const nowIso = new Date().toISOString();
    if (report.lastError || report.failedTxCount > 0) {
      await StorageService.setSyncStatus(businessId, {
        lastAttemptAt: nowIso,
        lastError: report.lastError || `${report.failedTxCount} एंट्री सिंक नहीं हो सकीं`,
      }).catch(() => {});
    } else {
      await StorageService.setSyncStatus(businessId, {
        lastSyncAt: nowIso,
        lastAttemptAt: nowIso,
        lastError: undefined,
      }).catch(() => {});
    }
    emit(100, report.lastError ? 'सिंक एरर के साथ समाप्त' : 'सिंक पूर्ण (100%)');
    return report;
  },

  async getTransactions(businessId: string, customerId?: string, forceRefresh = false): Promise<Transaction[]> {
    const localTx = await StorageService.getTransactions(businessId);
    if (isFirebaseConfigured() && db) {
      let q = query(collection(db, 'transactions'), where('businessId', '==', businessId));
      if (customerId) {
        q = query(collection(db, 'transactions'), where('businessId', '==', businessId), where('customerId', '==', customerId));
      }

      const syncTransactionsTask = async () => {
        try {
          const snap = await getDocs(q);
          const allLocal = await StorageService.getTransactions(businessId);

          if (!snap.empty) {
            const list = snap.docs.map((d) => d.data() as Transaction);
            const mergedMap = new Map<string, Transaction>();
            allLocal.forEach((t) => mergedMap.set(t.id, t));
            list.forEach((t) => {
              mergedMap.set(t.id, t);
            });
            const mergedList = Array.from(mergedMap.values());
            await StorageService.saveTransactions(businessId, mergedList).catch(() => {});
            return customerId ? mergedList.filter((t) => t.customerId === customerId) : mergedList;
          }
        } catch (err) {
          console.warn('Firestore getTransactions error:', err);
        }
        return customerId ? localTx.filter((t) => t.customerId === customerId) : localTx;
      };

      const syncKey = customerId ? `tx_${businessId}_${customerId}` : `tx_${businessId}`;
      const relevantLocal = customerId ? localTx.filter((t) => t.customerId === customerId) : localTx;
      if ((!forceRefresh || isSyncFresh(syncKey)) && relevantLocal.length > 0) {
        // FAST 0ms PATH: Return local cache immediately; sync in background only if stale
        if (!isSyncFresh(syncKey)) {
          syncTransactionsTask().then(() => markSyncFresh(syncKey)).catch(() => {});
        }
        return [...relevantLocal];
      }

      // Explicit pull-to-refresh or empty local cache: await Firestore
      const res = await syncTransactionsTask();
      markSyncFresh(syncKey);
      return res;
    }

    if (customerId) {
      return localTx.filter((t) => t.customerId === customerId);
    }
    return [...localTx];
  },

  /**
   * Records a new financial transaction atomically.
   * Updates:
   * 1. Transaction collection (with idempotency check).
   * 2. Customer cached balance (currentBalancePaise, totalCredit, totalPayment).
   */
  async recordTransaction(
    transaction: Transaction
  ): Promise<{ success: boolean; transaction: Transaction; newBalancePaise: number; error?: string; syncWarning?: string }> {
    const res = await this.recordTransactionsBatch([transaction]);
    return {
      success: res.success,
      transaction: res.transactions[0] || transaction,
      newBalancePaise: res.newBalancePaise,
      error: res.error,
      syncWarning: res.syncWarning,
    };
  },

  /**
   * Records one or more financial transactions (e.g. Sale + immediate Payment)
   * in a single local write and a single atomic Firestore writeBatch (max 4s wait).
   */
  async recordTransactionsBatch(
    txList: Transaction[]
  ): Promise<{ success: boolean; transactions: Transaction[]; newBalancePaise: number; error?: string; syncWarning?: string }> {
    await assertEmailAuthenticated();
    if (!txList.length) {
      return { success: true, transactions: [], newBalancePaise: 0 };
    }

    const businessId = txList[0].businessId;
    const transactions = await StorageService.getTransactions(businessId);
    const customers = await StorageService.getCustomers(businessId);

    const finalizedList: Transaction[] = [];
    const touchedCustomerIds = new Set<string>();
    let lastBalance = 0;

    for (const tx of txList) {
      if (tx.idempotencyKey) {
        const existing = transactions.find((t) => t.idempotencyKey === tx.idempotencyKey);
        if (existing) {
          const cust = customers.find((c) => c.id === tx.customerId);
          lastBalance = cust?.currentBalancePaise || 0;
          finalizedList.push(existing);
          continue;
        }
      }

      const customerIndex = customers.findIndex((c) => c.id === tx.customerId);
      if (customerIndex < 0) {
        return {
          success: false,
          transactions: finalizedList,
          newBalancePaise: 0,
          error: 'Customer not found',
        };
      }

      const customer = customers[customerIndex];
      let change = 0;
      if (tx.type === 'CREDIT_SALE') {
        change = tx.amountPaise;
        customer.totalCreditPaise = (customer.totalCreditPaise || 0) + tx.amountPaise;
        if (tx.dueDate) {
          if (!customer.dueDate || (customer.currentBalancePaise || 0) <= 0) {
            customer.dueDate = tx.dueDate;
          } else if (tx.dueDate < customer.dueDate) {
            customer.dueDate = tx.dueDate;
          }
        }
      } else if (tx.type === 'PAYMENT') {
        const discount = tx.discountPaise || 0;
        change = -(tx.amountPaise + discount);
        customer.totalPaymentPaise = (customer.totalPaymentPaise || 0) + tx.amountPaise;
      } else if (tx.type === 'ADJUSTMENT') {
        change = tx.amountPaise;
      } else if (tx.type === 'REVERSAL') {
        change = -tx.amountPaise;
      }

      const newBalance = (customer.currentBalancePaise || 0) + change;
      customer.currentBalancePaise = newBalance;
      customer.transactionCount = (customer.transactionCount || 0) + 1;
      if (newBalance <= 0) {
        customer.dueDate = undefined;
      }
      customer.updatedAt = new Date().toISOString();
      lastBalance = newBalance;

      const finalizedTx: Transaction = {
        ...tx,
        amountPaise: Math.round(Number(tx.amountPaise) || 0),
        runningBalancePaise: newBalance,
        customerName: tx.isCounterSale
          ? (tx.counterCustomerName?.trim() ? `फुटकर - ${tx.counterCustomerName.trim()}` : 'फुटकर')
          : customer.name,
        villageName: customer.villageName,
      };

      transactions.push(finalizedTx);
      customers[customerIndex] = customer;
      finalizedList.push(finalizedTx);
      touchedCustomerIds.add(customer.id);
    }

    // Persist locally once for the whole batch (local is primary — keep sync cache fresh for 0ms next screen)
    const outboxKeysForBatch: string[] = [];
    if (touchedCustomerIds.size > 0) {
      await StorageService.saveTransactions(businessId, transactions);
      await StorageService.saveCustomers(businessId, customers);
      const outboxEntries: { col: string; id: string; op: 'upsert'; order: number; data: Record<string, any> }[] = [];
      for (const ftx of finalizedList) {
        outboxEntries.push({ col: 'transactions', id: ftx.id, op: 'upsert', order: 4, data: ftx });
        outboxKeysForBatch.push(`transactions:${ftx.id}`);
      }
      for (const custId of touchedCustomerIds) {
        const cust = customers.find((c) => c.id === custId);
        if (cust) {
          outboxEntries.push({ col: 'customers', id: cust.id, op: 'upsert', order: 2, data: cust });
          outboxKeysForBatch.push(`customers:${cust.id}`);
        }
      }
      await StorageService.enqueueOutboxItems(businessId, outboxEntries);
      markSyncFresh(`customers_${businessId}`);
      markSyncFresh(`tx_${businessId}`);
      for (const custId of touchedCustomerIds) {
        markSyncFresh(`tx_${businessId}_${custId}`);
      }
    }

    // Fire-and-forget Firestore batch commit so Save completes in <0.2s without blocking UI.
    // If background commit fails, schedule a fast 15s auto-retry (plus 5-min silent sync).
    let syncWarning: string | undefined;
    if (touchedCustomerIds.size > 0 && isFirebaseConfigured() && db) {
      if (!auth?.currentUser) {
        syncWarning = 'Firebase लॉगिन सेशन सक्रिय नहीं है। एंट्री फ़ोन में सुरक्षित है, क्लाउड सिंक के लिए कृपया दोबारा लॉगिन करें।';
        StorageService.setSyncStatus(businessId, {
          lastAttemptAt: new Date().toISOString(),
          lastError: 'Firebase लॉगिन सेशन सक्रिय नहीं है (Auth Null)। कृपया लॉगआउट करके दोबारा लॉगिन करें।',
        }).catch(() => {});
      } else {
        try {
          const batch = writeBatch(db);
          for (const ftx of finalizedList) {
            batch.set(
              doc(db, 'transactions', ftx.id),
              cleanForFirestore({
                ...ftx,
                serverTimestamp: serverTimestamp(),
              })
            );
          }
          for (const custId of touchedCustomerIds) {
            const cust = customers.find((c) => c.id === custId);
            if (!cust) continue;
            batch.set(
              doc(db, 'customers', cust.id),
              cleanForFirestore({
                currentBalancePaise: cust.currentBalancePaise,
                totalCreditPaise: cust.totalCreditPaise,
                totalPaymentPaise: cust.totalPaymentPaise,
                transactionCount: cust.transactionCount,
                dueDate: cust.dueDate || null,
                updatedAt: cust.updatedAt || new Date().toISOString(),
              }),
              { merge: true }
            );
          }
          batch
            .commit()
            .then(() => {
              if (outboxKeysForBatch.length > 0) {
                StorageService.removeOutboxItems(businessId, outboxKeysForBatch).catch(() => {});
              }
              const nowIso = new Date().toISOString();
              StorageService.setSyncStatus(businessId, {
                lastSyncAt: nowIso,
                lastAttemptAt: nowIso,
                lastError: undefined,
              }).catch(() => {});
            })
            .catch((err) => {
              const code = err?.code || '';
              const reason =
                code === 'unavailable'
                  ? 'इंटरनेट बंद या नेटवर्क बहुत धीमा है'
                  : formatFirestoreError(err);
              StorageService.setSyncStatus(businessId, {
                lastAttemptAt: new Date().toISOString(),
                lastError: reason,
              }).catch(() => {});
              console.warn('Firestore background commit error (scheduling 15s retry):', err);
              const retryTimer = setTimeout(() => {
                this.syncLocalDataToFirestore(businessId).catch(() => {});
              }, 15000);
              if (typeof (retryTimer as any)?.unref === 'function') {
                (retryTimer as any).unref();
              }
            });
        } catch (err: any) {
          const code = err?.code || '';
          syncWarning =
            code === 'permission-denied'
              ? 'क्लाउड अनुमति नहीं मिली (कृपया दोबारा लॉगिन करें)। एंट्री फ़ोन में सुरक्षित है।'
              : `क्लाउड सिंक त्रुटि (${err?.message || 'Offline'}) — एंट्री फ़ोन में सुरक्षित है, इंटरनेट आने पर अपने आप सिंक होगी।`;
          StorageService.setSyncStatus(businessId, {
            lastAttemptAt: new Date().toISOString(),
            lastError: syncWarning,
          }).catch(() => {});
          console.warn('Firestore transaction sync error (queued locally):', err);
        }
      }
    }

    return {
      success: true,
      transactions: finalizedList,
      newBalancePaise: lastBalance,
      syncWarning,
    };
  },

  /**
   * Updates an existing financial transaction and recalculates customer balance atomically.
   */
  async updateTransaction(
    transaction: Transaction
  ): Promise<{ success: boolean; error?: string; newBalancePaise: number }> {
    await assertEmailAuthenticated();
    const businessId = transaction.businessId;
    const transactions = await StorageService.getTransactions(businessId);
    const customers = await StorageService.getCustomers(businessId);

    const txIndex = transactions.findIndex((t) => t.id === transaction.id);
    if (txIndex < 0) {
      return { success: false, error: 'Transaction not found', newBalancePaise: 0 };
    }

    const custIndex = customers.findIndex((c) => c.id === transaction.customerId);
    if (custIndex < 0) {
      return { success: false, error: 'Customer not found', newBalancePaise: 0 };
    }

    const customer = customers[custIndex];
    const updatedTx: Transaction = {
      ...transaction,
      customerName: transaction.isCounterSale
        ? (transaction.counterCustomerName?.trim() ? `फुटकर - ${transaction.counterCustomerName.trim()}` : 'फुटकर')
        : customer.name,
      villageName: customer.villageName,
    };

    transactions[txIndex] = updatedTx;

    // Recalculate customer's balance, totals, and due date
    const custTxs = transactions.filter((t) => t.customerId === customer.id && !t.isReversed);
    const { totalCreditPaise, totalPaymentPaise, netOutstandingPaise, transactionCount } =
      calculateCustomerBalance(customer.openingBalancePaise, custTxs);

    customer.totalCreditPaise = totalCreditPaise;
    customer.totalPaymentPaise = totalPaymentPaise;
    customer.currentBalancePaise = netOutstandingPaise;
    customer.transactionCount = transactionCount;
    customer.dueDate = calculateCustomerDueDate(custTxs, netOutstandingPaise);
    customer.updatedAt = new Date().toISOString();

    customers[custIndex] = customer;

    await StorageService.saveTransactions(businessId, transactions);
    await StorageService.saveCustomers(businessId, customers);

    if (isFirebaseConfigured() && db) {
      try {
        const txRef = doc(db, 'transactions', updatedTx.id);
        const custRef = doc(db, 'customers', customer.id);
        const batch = writeBatch(db);
        batch.set(txRef, cleanForFirestore({
          ...updatedTx,
          serverTimestamp: serverTimestamp(),
        }));
        batch.set(
          custRef,
          cleanForFirestore({
            currentBalancePaise: netOutstandingPaise,
            totalCreditPaise: customer.totalCreditPaise,
            totalPaymentPaise: customer.totalPaymentPaise,
            transactionCount: customer.transactionCount,
            dueDate: customer.dueDate || null,
            updatedAt: new Date().toISOString(),
          }),
          { merge: true }
        );
        batch.commit().catch((err) => {
          console.warn('Firestore updateTransaction error:', err);
        });
      } catch (err) {
        console.warn('Firestore updateTransaction error:', err);
      }
    }

    return { success: true, newBalancePaise: netOutstandingPaise };
  },

  /**
   * Deletes a financial transaction and recalculates customer balance atomically.
   */
  async deleteTransaction(
    businessId: string,
    transactionId: string
  ): Promise<{ success: boolean; error?: string; newBalancePaise: number }> {
    await assertEmailAuthenticated();
    const transactions = await StorageService.getTransactions(businessId);
    const customers = await StorageService.getCustomers(businessId);

    const targetTx = transactions.find((t) => t.id === transactionId);
    if (!targetTx) {
      return { success: false, error: 'Transaction not found', newBalancePaise: 0 };
    }

    // Identify linked paired transactions (e.g. counter sale paired with payment)
    const txIdsToDelete = new Set<string>([transactionId]);
    if (targetTx.type === 'CREDIT_SALE') {
      const linkedPayment = transactions.find(
        (t) => t.type === 'PAYMENT' && t.referenceNumber === targetTx.id
      );
      if (linkedPayment) {
        txIdsToDelete.add(linkedPayment.id);
      }
    } else if (targetTx.type === 'PAYMENT' && targetTx.referenceNumber?.startsWith('tx_')) {
      const linkedSale = transactions.find(
        (t) => t.type === 'CREDIT_SALE' && t.id === targetTx.referenceNumber && t.isCounterSale
      );
      if (linkedSale) {
        txIdsToDelete.add(linkedSale.id);
      }
    }

    const remainingTxs = transactions.filter((t) => !txIdsToDelete.has(t.id));

    const custIndex = customers.findIndex((c) => c.id === targetTx.customerId);
    let newBalance = 0;
    if (custIndex >= 0) {
      const customer = customers[custIndex];
      const custTxs = remainingTxs.filter((t) => t.customerId === customer.id && !t.isReversed);
      const { totalCreditPaise, totalPaymentPaise, netOutstandingPaise, transactionCount } =
        calculateCustomerBalance(customer.openingBalancePaise, custTxs);

      customer.totalCreditPaise = totalCreditPaise;
      customer.totalPaymentPaise = totalPaymentPaise;
      customer.currentBalancePaise = netOutstandingPaise;
      customer.transactionCount = transactionCount;
      customer.dueDate = calculateCustomerDueDate(custTxs, netOutstandingPaise);
      customer.updatedAt = new Date().toISOString();

      customers[custIndex] = customer;
      newBalance = netOutstandingPaise;
    }

    await StorageService.saveTransactions(businessId, remainingTxs);
    await StorageService.saveCustomers(businessId, customers);

    if (isFirebaseConfigured() && db) {
      try {
        for (const id of txIdsToDelete) {
          deleteDoc(doc(db, 'transactions', id)).catch((err) => {
            console.warn('Firestore deleteTransaction error:', err);
          });
        }
        if (custIndex >= 0) {
          const customer = customers[custIndex];
          setDoc(doc(db, 'customers', customer.id), cleanForFirestore({
            ...customer,
            serverTimestamp: serverTimestamp(),
          })).catch((err) => {
            console.warn('Firestore deleteTransaction customer sync error:', err);
          });
        }
      } catch (err) {
        console.warn('Firestore deleteTransaction error:', err);
      }
    }

    return { success: true, newBalancePaise: newBalance };
  },

  // -------------------------------------------------------------
  // AGGREGATIONS & REPORTS
  // -------------------------------------------------------------
  async getDashboardData(businessId: string): Promise<DashboardMetrics> {
    const [customers, transactions, villages] = await Promise.all([
      this.getCustomers(businessId),
      this.getTransactions(businessId),
      this.getVillages(businessId),
    ]);
    return calculateDashboardMetrics(customers, transactions, villages.length);
  },

  async getVillageSummaries(businessId: string, includeUnassigned: boolean = false): Promise<VillageSummary[]> {
    const [villages, customers] = await Promise.all([
      this.getVillages(businessId),
      this.getCustomers(businessId),
    ]);
    return calculateVillageSummaries(villages, customers, includeUnassigned);
  },

  // -------------------------------------------------------------
  // SEED SAMPLE DATA (Matching user's handwritten ledger image)
  // -------------------------------------------------------------
  async seedDemoData(businessId: string): Promise<void> {
    const isTestEnv = typeof process !== 'undefined' && process.env && process.env.JEST_WORKER_ID !== undefined;
    if (!isTestEnv && !isLegacyOwner(auth?.currentUser?.email)) {
      throw new Error('डेमो डेटा लोड करने की अनुमति केवल एडमिन को है।');
    }
    const defaultBusiness: Business = {
      id: businessId,
      name: 'श्री गणेश खाद एवं बीज भण्डार (Kisan Agro)',
      ownerName: 'रामेश्वर दयाल',
      phone: '9896012345',
      address: 'मुख्य बाजार, मण्डी गेट के पास',
      upiId: 'kisanagro@upi',
      currency: 'INR',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await StorageService.setCurrentBusiness(defaultBusiness);

    // Villages
    const v1: Village = {
      id: 'vil_sikandarpur',
      businessId,
      name: 'सिकन्दरपुर (Sikandarpur)',
      nameHindi: 'सिकन्दरपुर',
      status: 'ACTIVE',
      createdAt: '2025-12-01T00:00:00Z',
      updatedAt: '2025-12-01T00:00:00Z',
    };
    const v2: Village = {
      id: 'vil_rampur',
      businessId,
      name: 'रामपुर (Rampur)',
      nameHindi: 'रामपुर',
      status: 'ACTIVE',
      createdAt: '2025-12-01T00:00:00Z',
      updatedAt: '2025-12-01T00:00:00Z',
    };
    const v3: Village = {
      id: 'vil_mohanpur',
      businessId,
      name: 'मोहनपुर (Mohanpur)',
      nameHindi: 'मोहनपुर',
      status: 'ACTIVE',
      createdAt: '2025-12-01T00:00:00Z',
      updatedAt: '2025-12-01T00:00:00Z',
    };
    await StorageService.saveVillages(businessId, [v1, v2, v3]);

    // Customers: Shivnandan from Sikandarpur (from reference image) + 2 more
    const c1: Customer = {
      id: 'cust_shivnandan',
      businessId,
      name: 'शिवनन्दन (Shivnandan)',
      mobile: '9876543210',
      villageId: v1.id,
      villageName: v1.name,
      address: 'सिकन्दरपुर',
      openingBalancePaise: toPaise(0),
      currentBalancePaise: 0,
      totalCreditPaise: 0,
      totalPaymentPaise: 0,
      transactionCount: 0,
      status: 'ACTIVE',
      createdAt: '2025-12-31T09:00:00Z',
      updatedAt: '2026-08-17T18:00:00Z',
    };

    const c2: Customer = {
      id: 'cust_manoj',
      businessId,
      name: 'मनोज कुमार (Manoj Kumar)',
      mobile: '9876500001',
      villageId: v1.id,
      villageName: v1.name,
      address: 'सिकन्दरपुर',
      openingBalancePaise: toPaise(1500),
      currentBalancePaise: toPaise(1500),
      totalCreditPaise: 0,
      totalPaymentPaise: 0,
      transactionCount: 0,
      status: 'ACTIVE',
      createdAt: '2026-01-10T09:00:00Z',
      updatedAt: '2026-01-10T09:00:00Z',
    };

    const c3: Customer = {
      id: 'cust_rajesh',
      businessId,
      name: 'राजेश पटेल (Rajesh Patel)',
      mobile: '9876500002',
      villageId: v2.id,
      villageName: v2.name,
      address: 'रामपुर',
      openingBalancePaise: toPaise(2800),
      currentBalancePaise: toPaise(2800),
      totalCreditPaise: 0,
      totalPaymentPaise: 0,
      transactionCount: 0,
      status: 'ACTIVE',
      createdAt: '2026-02-15T09:00:00Z',
      updatedAt: '2026-02-15T09:00:00Z',
    };

    await StorageService.saveCustomers(businessId, [c1, c2, c3]);

    // Exact transactions from the handwritten ledger photo:
    // 31/12/25: 260
    // 05/01/26: 200
    // 05/01/26: 460 जमा
    // 25/04/26: 220
    // 25/04/26: 220 जमा
    // 14/06/26: धान 2250
    // 14/06/26: 2200
    // 30/07/26: डिसेस इमामेक्टीन मुन्नू मनोज 755
    // 30/07/26: 320 मक्का वाले
    // 07/08/26: टेम्पो अल्ट्राजीन मनोज 380
    // 17/08/26: डिसेस इमेक्टीन मुन्नू 525

    const txRecords: Transaction[] = [
      {
        id: 'tx_sn_1',
        businessId,
        customerId: c1.id,
        type: 'CREDIT_SALE',
        amountPaise: toPaise(260),
        description: 'उधार सामान',
        date: '2025-12-31',
        createdAt: '2025-12-31T10:00:00Z',
      },
      {
        id: 'tx_sn_2',
        businessId,
        customerId: c1.id,
        type: 'CREDIT_SALE',
        amountPaise: toPaise(200),
        description: 'उधार सामान',
        date: '2026-01-05',
        createdAt: '2026-01-05T09:30:00Z',
      },
      {
        id: 'tx_sn_3',
        businessId,
        customerId: c1.id,
        type: 'PAYMENT',
        amountPaise: toPaise(460),
        description: '460 जमा (Cash Paid)',
        paymentMethod: 'CASH',
        date: '2026-01-05',
        createdAt: '2026-01-05T10:00:00Z',
      },
      {
        id: 'tx_sn_4',
        businessId,
        customerId: c1.id,
        type: 'CREDIT_SALE',
        amountPaise: toPaise(220),
        description: 'उधार सामान',
        date: '2026-04-25',
        createdAt: '2026-04-25T11:00:00Z',
      },
      {
        id: 'tx_sn_5',
        businessId,
        customerId: c1.id,
        type: 'PAYMENT',
        amountPaise: toPaise(220),
        description: '220 जमा',
        paymentMethod: 'CASH',
        date: '2026-04-25',
        createdAt: '2026-04-25T11:30:00Z',
      },
      {
        id: 'tx_sn_6',
        businessId,
        customerId: c1.id,
        type: 'CREDIT_SALE',
        amountPaise: toPaise(2250),
        description: 'धान (Dhan Seeds)',
        date: '2026-06-14',
        createdAt: '2026-06-14T09:00:00Z',
      },
      {
        id: 'tx_sn_7',
        businessId,
        customerId: c1.id,
        type: 'PAYMENT',
        amountPaise: toPaise(2200),
        description: 'जमा (Payment received)',
        paymentMethod: 'CASH',
        date: '2026-06-14',
        createdAt: '2026-06-14T10:00:00Z',
      },
      {
        id: 'tx_sn_8',
        businessId,
        customerId: c1.id,
        type: 'CREDIT_SALE',
        amountPaise: toPaise(755),
        description: 'डिसेस इमामेक्टीन मुन्नू, मनोज',
        date: '2026-07-30',
        createdAt: '2026-07-30T10:00:00Z',
      },
      {
        id: 'tx_sn_9',
        businessId,
        customerId: c1.id,
        type: 'PAYMENT',
        amountPaise: toPaise(320),
        description: '320 मक्का वाले',
        paymentMethod: 'CASH',
        date: '2026-07-30',
        createdAt: '2026-07-30T14:00:00Z',
      },
      {
        id: 'tx_sn_10',
        businessId,
        customerId: c1.id,
        type: 'CREDIT_SALE',
        amountPaise: toPaise(380),
        description: 'टेम्पो अल्ट्राजीन मनोज',
        date: '2026-08-07',
        createdAt: '2026-08-07T11:00:00Z',
      },
      {
        id: 'tx_sn_11',
        businessId,
        customerId: c1.id,
        type: 'CREDIT_SALE',
        amountPaise: toPaise(525),
        description: 'डिसेस इमेक्टीन मुन्नू',
        date: '2026-08-17',
        createdAt: '2026-08-17T12:00:00Z',
      },
    ];

    // Compute balance for c1
    const { totalCreditPaise, totalPaymentPaise, netOutstandingPaise, transactionCount } =
      calculateCustomerBalance(c1.openingBalancePaise, txRecords);

    c1.totalCreditPaise = totalCreditPaise;
    c1.totalPaymentPaise = totalPaymentPaise;
    c1.currentBalancePaise = netOutstandingPaise;
    c1.transactionCount = transactionCount;

    await StorageService.saveTransactions(businessId, txRecords);
    await StorageService.saveCustomers(businessId, [c1, c2, c3]);
  },

  // -------------------------------------------------------------
  // PRODUCTS / RATE MASTER
  // -------------------------------------------------------------
  async getProducts(businessId: string, forceRefresh = false): Promise<Product[]> {
    let localProducts = await StorageService.getProducts(businessId);

    // Sanitize any existing local cache immediately (purges auto-seeded demo items)
    const { cleaned: sanitizedLocal, hadSeed: hadLocalSeed } = sanitizeProductList(localProducts);
    if (hadLocalSeed) {
      localProducts = sanitizedLocal;
      await StorageService.saveProducts(businessId, sanitizedLocal);
    }

    // If Firebase is configured, try loading from Firestore
    if (isFirebaseConfigured() && db) {
      // Fast path: if not forceRefresh (or recently synced) and we already have local, return immediately
      const syncKey = `products_${businessId}`;
      if ((!forceRefresh || isSyncFresh(syncKey)) && localProducts.length > 0) {
        if (!isSyncFresh(syncKey)) {
          // Sync in background from business doc (MERGE local + remote, never delete local!)
          getDoc(doc(db, 'businesses', businessId))
            .then(async (bizDoc) => {
              markSyncFresh(syncKey);
              if (bizDoc.exists()) {
                const bizData = bizDoc.data();
                if (bizData && Array.isArray(bizData.productsCatalog)) {
                  const { cleaned: sanitizedRemote, hadSeed } = sanitizeProductList(bizData.productsCatalog as Product[]);
                  const currentLocal = await StorageService.getProducts(businessId);
                  const { cleaned: sanitizedCurLocal } = sanitizeProductList(currentLocal);
                  const { merged, hasLocalAdditionsOrUpdates } = mergeProductLists(sanitizedCurLocal, sanitizedRemote);
                  await StorageService.saveProducts(businessId, merged);
                  if (hadSeed || hasLocalAdditionsOrUpdates) {
                    setDoc(
                      doc(db, 'businesses', businessId),
                      cleanForFirestore({
                        productsCatalog: merged,
                        productsUpdatedAt: new Date().toISOString(),
                      }),
                      { merge: true }
                    ).catch(() => {});
                  }
                }
              }
            })
            .catch(() => {});
        }
        return [...localProducts];
      }

      // Initial load or forceRefresh: check business doc first (MERGE local + remote, never delete local!)
      try {
        const bizDoc = await getDoc(doc(db, 'businesses', businessId));
        if (bizDoc.exists()) {
          const bizData = bizDoc.data();
          if (bizData && Array.isArray(bizData.productsCatalog)) {
            const { cleaned: remoteProducts, hadSeed } = sanitizeProductList(bizData.productsCatalog as Product[]);
            const { merged, hasLocalAdditionsOrUpdates } = mergeProductLists(localProducts, remoteProducts);
            await StorageService.saveProducts(businessId, merged);
            if (hadSeed || hasLocalAdditionsOrUpdates) {
              setDoc(
                doc(db, 'businesses', businessId),
                cleanForFirestore({
                  productsCatalog: merged,
                  productsUpdatedAt: new Date().toISOString(),
                }),
                { merge: true }
              ).catch(() => {});
            }
            return [...merged];
          }
        }
      } catch (err) {
        console.warn('Firestore getProducts from business doc error:', err);
      }

      // Fallback: check products collection (MERGE local + remote)
      try {
        const snap = await getDocs(query(collection(db, 'products'), where('businessId', '==', businessId)));
        if (!snap.empty) {
          const rawList = snap.docs.map((d) => d.data() as Product);
          const { cleaned: remoteColList, hadSeed } = sanitizeProductList(rawList);
          const { merged } = mergeProductLists(localProducts, remoteColList);
          await StorageService.saveProducts(businessId, merged);
          // Backport merged list to business doc so it is accessible
          setDoc(
            doc(db, 'businesses', businessId),
            cleanForFirestore({
              productsCatalog: merged,
              productsUpdatedAt: new Date().toISOString(),
            }),
            { merge: true }
          ).catch(() => {});

          // If hadSeed, clean standalone docs
          if (hadSeed) {
            snap.docs.forEach((d) => {
              if (d.id.startsWith('prod_seed_')) {
                deleteDoc(d.ref).catch(() => {});
              }
            });
          }
          return [...merged];
        }
      } catch (err) {
        console.warn('Firestore getProducts error, using local:', err);
      }
    }

    // Return strictly what the business has (or empty array [] if none) - NEVER auto-seed!
    return [...localProducts];
  },

  async saveProduct(product: Product): Promise<{ success: boolean; error?: string }> {
    await assertEmailAuthenticated();
    const products = await StorageService.getProducts(product.businessId);

    // Check duplicate (same brand name, product name, and pack size)
    const duplicate = products.find(
      (p) =>
        p.id !== product.id &&
        p.brandName.trim().toLowerCase() === product.brandName.trim().toLowerCase() &&
        p.productName.trim().toLowerCase() === product.productName.trim().toLowerCase() &&
        p.packSize.trim().toLowerCase() === product.packSize.trim().toLowerCase()
    );
    if (duplicate) {
      return { success: false, error: 'A product with this Brand, Name and Pack Size already exists' };
    }

    const index = products.findIndex((p) => p.id === product.id);
    if (index >= 0) {
      products[index] = { ...product, updatedAt: new Date().toISOString() };
    } else {
      products.unshift({ ...product, createdAt: product.createdAt || new Date().toISOString(), updatedAt: new Date().toISOString() });
    }

    await StorageService.saveProducts(product.businessId, products);
    const catalogPayload = { productsCatalog: products, productsUpdatedAt: new Date().toISOString() };
    await StorageService.enqueueOutboxItems(product.businessId, [
      { col: 'businesses', id: product.businessId, op: 'upsert', order: 0, data: catalogPayload },
      { col: 'products', id: product.id, op: 'upsert', order: 3, data: product },
    ]);

    if (isFirebaseConfigured() && db && auth?.currentUser) {
      try {
        // 1. Update businesses/{businessId} doc (ALWAYS PERMITTED by cloud rules)
        setDoc(
          doc(db, 'businesses', product.businessId),
          cleanForFirestore(catalogPayload),
          { merge: true }
        )
          .then(() => StorageService.removeOutboxItems(product.businessId, [`businesses:${product.businessId}`]))
          .catch((err) => console.warn('Firestore saveProduct to business doc error:', err));

        // 2. Also update standalone products collection
        setDoc(
          doc(db, 'products', product.id),
          cleanForFirestore({
            ...product,
            serverTimestamp: serverTimestamp(),
          })
        )
          .then(() => StorageService.removeOutboxItems(product.businessId, [`products:${product.id}`]))
          .catch((err) => console.warn('Firestore saveProduct error:', err));
      } catch (err) {
        console.warn('Firestore saveProduct sync error (queued in outbox):', err);
      }
    }

    return { success: true };
  },

  async deleteProduct(businessId: string, productId: string): Promise<{ success: boolean; error?: string }> {
    await assertEmailAuthenticated();
    const products = await StorageService.getProducts(businessId);
    const filtered = products.filter((p) => p.id !== productId);
    await StorageService.saveProducts(businessId, filtered);

    if (isFirebaseConfigured() && db) {
      try {
        // 1. Update businesses/{businessId} doc (ALWAYS PERMITTED)
        setDoc(
          doc(db, 'businesses', businessId),
          cleanForFirestore({
            productsCatalog: filtered,
            productsUpdatedAt: new Date().toISOString(),
          }),
          { merge: true }
        ).catch((err) => console.warn('Firestore deleteProduct from business doc error:', err));

        // 2. Also delete from standalone products collection
        deleteDoc(doc(db, 'products', productId)).catch((err) =>
          console.warn('Firestore deleteProduct error:', err)
        );
      } catch (err) {
        console.warn('Firestore deleteProduct sync error:', err);
      }
    }

    return { success: true };
  },

  async getProductByBarcode(businessId: string, rawBarcode: string): Promise<Product | null> {
    if (!rawBarcode || !rawBarcode.trim()) return null;
    const clean = rawBarcode.trim();
    const products = await this.getProducts(businessId);
    const found = products.find(
      (p) =>
        p.isActive !== false &&
        (p.barcode === clean ||
          (p.secondaryBarcodes && p.secondaryBarcodes.includes(clean)))
    );
    return found || null;
  },

  async isBarcodeUsed(
    businessId: string,
    rawBarcode: string,
    excludeProductId?: string
  ): Promise<{ isUsed: boolean; product?: Product }> {
    if (!rawBarcode || !rawBarcode.trim()) return { isUsed: false };
    const clean = rawBarcode.trim();
    const products = await this.getProducts(businessId);
    const found = products.find(
      (p) =>
        p.id !== excludeProductId &&
        (p.barcode === clean ||
          (p.secondaryBarcodes && p.secondaryBarcodes.includes(clean)))
    );
    return found ? { isUsed: true, product: found } : { isUsed: false };
  },

  async linkProductBarcode(
    businessId: string,
    productId: string,
    rawBarcode: string
  ): Promise<{ success: boolean; product?: Product; error?: string }> {
    if (!rawBarcode || !rawBarcode.trim()) {
      return { success: false, error: 'Invalid barcode' };
    }
    const clean = rawBarcode.trim();
    const check = await this.isBarcodeUsed(businessId, clean, productId);
    if (check.isUsed && check.product) {
      return {
        success: false,
        error: `यह बारकोड पहले से "${check.product.productName} (${check.product.packSize})" पर रजिस्टर्ड है।`,
      };
    }

    const products = await StorageService.getProducts(businessId);
    const prod = products.find((p) => p.id === productId);
    if (!prod) {
      return { success: false, error: 'उत्पाद नहीं मिला' };
    }

    prod.barcode = clean;
    prod.updatedAt = new Date().toISOString();
    await this.saveProduct(prod);
    return { success: true, product: prod };
  },

  // -------------------------------------------------------------
  // UNIT OF MEASUREMENT (UOM)
  // -------------------------------------------------------------
  async getUOMs(businessId: string): Promise<UnitOfMeasurement[]> {
    let localList = await StorageService.getUOMs(businessId);

    // Seed defaults if empty
    if (localList.length === 0) {
      const seeded: UnitOfMeasurement[] = SYSTEM_DEFAULT_UOMS.map((u) => ({
        ...u,
        businessId,
      }));
      await StorageService.saveUOMs(businessId, seeded);
      localList = seeded;

      if (isFirebaseConfigured() && db) {
        setDoc(
          doc(db, 'businesses', businessId),
          cleanForFirestore({
            uomMaster: seeded,
            uomUpdatedAt: new Date().toISOString(),
          }),
          { merge: true }
        ).catch(() => {});
      }
    }

    // Background sync from Firestore if connected
    if (isFirebaseConfigured() && db) {
      getDoc(doc(db, 'businesses', businessId))
        .then((bDoc) => {
          if (bDoc.exists()) {
            const data = bDoc.data();
            if (Array.isArray(data?.uomMaster) && data.uomMaster.length > 0) {
              StorageService.saveUOMs(businessId, data.uomMaster).catch(() => {});
            }
          }
        })
        .catch(() => {});
    }

    return localList;
  },

  async saveUOM(uom: UnitOfMeasurement): Promise<{ success: boolean; uom: UnitOfMeasurement }> {
    await assertEmailAuthenticated();
    const list = await this.getUOMs(uom.businessId);
    const index = list.findIndex((u) => u.id === uom.id);
    const now = new Date().toISOString();
    let savedItem: UnitOfMeasurement;

    if (index >= 0) {
      savedItem = { ...uom, updatedAt: now };
      list[index] = savedItem;
    } else {
      savedItem = { ...uom, createdAt: uom.createdAt || now, updatedAt: now };
      list.push(savedItem);
    }

    await StorageService.saveUOMs(uom.businessId, list);
    await syncMutationWithOutbox(
      uom.businessId,
      [
        { col: 'uoms', id: savedItem.id, op: 'upsert', order: 5, data: savedItem },
        { col: 'businesses', id: uom.businessId, op: 'upsert', order: 0, data: { uomMaster: list, uomUpdatedAt: now } },
      ],
      'UOM सिंक'
    );

    return { success: true, uom: savedItem };
  },

  async deleteUOM(businessId: string, uomId: string): Promise<{ success: boolean; error?: string }> {
    await assertEmailAuthenticated();
    const list = await this.getUOMs(businessId);
    const target = list.find((u) => u.id === uomId);
    if (target?.isSystemDefault) {
      return { success: false, error: 'सिस्टम डिफ़ॉल्ट इकाई को हटाया नहीं जा सकता।' };
    }
    const filtered = list.filter((u) => u.id !== uomId);
    await StorageService.saveUOMs(businessId, filtered);
    await syncMutationWithOutbox(
      businessId,
      [
        { col: 'uoms', id: uomId, op: 'delete', order: 5 },
        { col: 'businesses', id: businessId, op: 'upsert', order: 0, data: { uomMaster: filtered, uomUpdatedAt: new Date().toISOString() } },
      ],
      'UOM डिलीट सिंक'
    );

    return { success: true };
  },

  // -------------------------------------------------------------
  // UNIT CONVERSIONS
  // -------------------------------------------------------------
  async getUOMConversions(businessId: string): Promise<UnitConversion[]> {
    let localList = await StorageService.getUOMConversions(businessId);

    if (localList.length === 0) {
      const seeded: UnitConversion[] = SYSTEM_DEFAULT_CONVERSIONS.map((c) => ({
        ...c,
        businessId,
      }));
      await StorageService.saveUOMConversions(businessId, seeded);
      localList = seeded;

      if (isFirebaseConfigured() && db) {
        setDoc(
          doc(db, 'businesses', businessId),
          cleanForFirestore({
            uomConversions: seeded,
            uomConversionsUpdatedAt: new Date().toISOString(),
          }),
          { merge: true }
        ).catch(() => {});
      }
    }

    if (isFirebaseConfigured() && db) {
      getDoc(doc(db, 'businesses', businessId))
        .then((bDoc) => {
          if (bDoc.exists()) {
            const data = bDoc.data();
            if (Array.isArray(data?.uomConversions) && data.uomConversions.length > 0) {
              StorageService.saveUOMConversions(businessId, data.uomConversions).catch(() => {});
            }
          }
        })
        .catch(() => {});
    }

    return localList;
  },

  async saveUOMConversion(conv: UnitConversion): Promise<{ success: boolean; conversion: UnitConversion }> {
    await assertEmailAuthenticated();
    const list = await this.getUOMConversions(conv.businessId);
    const index = list.findIndex((c) => c.id === conv.id);
    const now = new Date().toISOString();
    let savedItem: UnitConversion;

    if (index >= 0) {
      savedItem = { ...conv, updatedAt: now };
      list[index] = savedItem;
    } else {
      savedItem = { ...conv, createdAt: conv.createdAt || now, updatedAt: now };
      list.push(savedItem);
    }

    await StorageService.saveUOMConversions(conv.businessId, list);
    await syncMutationWithOutbox(
      conv.businessId,
      [
        { col: 'uom_conversions', id: savedItem.id, op: 'upsert', order: 5, data: savedItem },
        { col: 'businesses', id: conv.businessId, op: 'upsert', order: 0, data: { uomConversions: list, uomConversionsUpdatedAt: now } },
      ],
      'UOM कन्वर्जन सिंक'
    );

    return { success: true, conversion: savedItem };
  },

  async deleteUOMConversion(businessId: string, conversionId: string): Promise<{ success: boolean; error?: string }> {
    await assertEmailAuthenticated();
    const list = await this.getUOMConversions(businessId);
    const filtered = list.filter((c) => c.id !== conversionId);
    await StorageService.saveUOMConversions(businessId, filtered);
    await syncMutationWithOutbox(
      businessId,
      [
        { col: 'uom_conversions', id: conversionId, op: 'delete', order: 5 },
        { col: 'businesses', id: businessId, op: 'upsert', order: 0, data: { uomConversions: filtered, uomConversionsUpdatedAt: new Date().toISOString() } },
      ],
      'UOM कन्वर्जन डिलीट सिंक'
    );

    return { success: true };
  },

  // -------------------------------------------------------------
  // SUPPLIERS (Vendors / Dealers)
  // -------------------------------------------------------------
  async getSuppliers(businessId: string): Promise<Supplier[]> {
    let local = await StorageService.getSuppliers(businessId);
    if (isFirebaseConfigured() && db) {
      try {
        const snap = await getDocs(query(collection(db, 'suppliers'), where('businessId', '==', businessId)));
        if (!snap.empty) {
          const remoteList = snap.docs.map((d) => d.data() as Supplier);
          const mergedMap = new Map<string, Supplier>();
          remoteList.forEach((s) => mergedMap.set(s.id, s));
          local.forEach((s) => {
            if (!mergedMap.has(s.id)) {
              mergedMap.set(s.id, s);
            }
          });
          const merged = Array.from(mergedMap.values()).sort(
            (a, b) => (a.name || '').localeCompare(b.name || '')
          );
          await StorageService.saveSuppliers(businessId, merged);
          return merged;
        }
      } catch (err) {
        console.warn('Firestore getSuppliers error:', err);
      }
    }
    return local;
  },

  async saveSupplier(supplier: Supplier): Promise<{ success: boolean; supplier?: Supplier; error?: string }> {
    await assertEmailAuthenticated();
    try {
      const list = await StorageService.getSuppliers(supplier.businessId);
      const idx = list.findIndex((s) => s.id === supplier.id);
      const savedItem: Supplier = {
        ...supplier,
        updatedAt: new Date().toISOString(),
      };

      if (idx >= 0) {
        list[idx] = savedItem;
      } else {
        list.unshift(savedItem);
      }

      await StorageService.saveSuppliers(supplier.businessId, list);
      await syncMutationWithOutbox(
        supplier.businessId,
        [{ col: 'suppliers', id: supplier.id, op: 'upsert', order: 5, data: savedItem }],
        'सप्लायर सिंक'
      );

      return { success: true, supplier: savedItem };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  },

  async deleteSupplier(businessId: string, supplierId: string): Promise<{ success: boolean; error?: string }> {
    await assertEmailAuthenticated();
    try {
      const list = await StorageService.getSuppliers(businessId);
      const filtered = list.filter((s) => s.id !== supplierId);
      await StorageService.saveSuppliers(businessId, filtered);
      await syncMutationWithOutbox(
        businessId,
        [{ col: 'suppliers', id: supplierId, op: 'delete', order: 5 }],
        'सप्लायर डिलीट सिंक'
      );

      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  },

  // -------------------------------------------------------------
  // PURCHASES (Inward Bills)
  // -------------------------------------------------------------
  async getPurchases(businessId: string): Promise<PurchaseInvoice[]> {
    let local = await StorageService.getPurchases(businessId);
    if (isFirebaseConfigured() && db) {
      try {
        const snap = await getDocs(query(collection(db, 'purchases'), where('businessId', '==', businessId)));
        if (!snap.empty) {
          const remoteList = snap.docs.map((d) => d.data() as PurchaseInvoice);
          const mergedMap = new Map<string, PurchaseInvoice>();
          remoteList.forEach((p) => mergedMap.set(p.id, p));
          local.forEach((p) => {
            if (!mergedMap.has(p.id)) {
              mergedMap.set(p.id, p);
            }
          });
          const merged = Array.from(mergedMap.values()).sort(
            (a, b) => new Date(b.createdAt || b.invoiceDate).getTime() - new Date(a.createdAt || a.invoiceDate).getTime()
          );
          await StorageService.savePurchases(businessId, merged);
          return merged;
        }
      } catch (err) {
        console.warn('Firestore getPurchases error:', err);
      }
    }
    return local;
  },

  async savePurchase(purchase: PurchaseInvoice): Promise<{ success: boolean; purchase?: PurchaseInvoice; error?: string }> {
    await assertEmailAuthenticated();
    try {
      const list = await StorageService.getPurchases(purchase.businessId);
      const idx = list.findIndex((p) => p.id === purchase.id);
      const oldPurchase = idx >= 0 ? list[idx] : null;
      const savedItem: PurchaseInvoice = {
        ...purchase,
        updatedAt: new Date().toISOString(),
      };

      if (idx >= 0) {
        list[idx] = savedItem;
      } else {
        list.unshift(savedItem);
      }

      await StorageService.savePurchases(purchase.businessId, list);

      // Also update supplier outstanding balance and total purchases
      const suppliers = await StorageService.getSuppliers(purchase.businessId);
      let suppliersChanged = false;

      // If supplier changed on edit, revert old supplier balances first
      if (oldPurchase && oldPurchase.supplierId && oldPurchase.supplierId !== purchase.supplierId) {
        const oldSIdx = suppliers.findIndex((s) => s.id === oldPurchase.supplierId);
        if (oldSIdx >= 0) {
          const oldSup = suppliers[oldSIdx];
          const updatedOldSup: Supplier = {
            ...oldSup,
            totalPurchasePaise: Math.max(0, (oldSup.totalPurchasePaise || 0) - oldPurchase.totalAmountPaise),
            totalPaidPaise: Math.max(0, (oldSup.totalPaidPaise || 0) - (oldPurchase.paidAmountPaise || 0)),
            currentOutstandingPaise: Math.max(0, (oldSup.currentOutstandingPaise || 0) - (oldPurchase.dueAmountPaise || 0)),
            updatedAt: new Date().toISOString(),
          };
          suppliers[oldSIdx] = updatedOldSup;
          suppliersChanged = true;

          if (isFirebaseConfigured() && db) {
            setDoc(
              doc(db, 'suppliers', oldSup.id),
              cleanForFirestore({
                ...updatedOldSup,
                updatedAt: serverTimestamp(),
              }),
              { merge: true }
            ).catch((err) => console.warn('Firestore revert old supplier on purchase edit error:', err));
          }
        }
      }

      if (purchase.supplierId) {
        const sIdx = suppliers.findIndex((s) => s.id === purchase.supplierId);
        if (sIdx >= 0) {
          const sup = suppliers[sIdx];
          const prevTotal = oldPurchase && oldPurchase.supplierId === purchase.supplierId ? oldPurchase.totalAmountPaise : 0;
          const prevPaid = oldPurchase && oldPurchase.supplierId === purchase.supplierId ? (oldPurchase.paidAmountPaise || 0) : 0;
          const prevDue = oldPurchase && oldPurchase.supplierId === purchase.supplierId ? (oldPurchase.dueAmountPaise || 0) : 0;

          const updatedSupplier: Supplier = {
            ...sup,
            totalPurchasePaise: Math.max(0, (sup.totalPurchasePaise || 0) - prevTotal + purchase.totalAmountPaise),
            totalPaidPaise: Math.max(0, (sup.totalPaidPaise || 0) - prevPaid + (purchase.paidAmountPaise || 0)),
            currentOutstandingPaise: Math.max(0, (sup.currentOutstandingPaise || 0) - prevDue + (purchase.dueAmountPaise || 0)),
            updatedAt: new Date().toISOString(),
          };
          suppliers[sIdx] = updatedSupplier;
          suppliersChanged = true;

          if (isFirebaseConfigured() && db) {
            setDoc(
              doc(db, 'suppliers', sup.id),
              cleanForFirestore({
                ...updatedSupplier,
                updatedAt: serverTimestamp(),
              }),
              { merge: true }
            ).catch((err) => console.warn('Firestore update supplier on purchase error:', err));
          }
        }
      }

      if (suppliersChanged) {
        await StorageService.saveSuppliers(purchase.businessId, suppliers);
      }

      const firestoreData: any = { ...savedItem };
      // Cloud Firestore documents must be strictly under 1,048,576 bytes.
      // If billPhotoUri > 500KB, omit it from the remote Firestore doc to avoid Firebase document size errors
      if (firestoreData.billPhotoUri && firestoreData.billPhotoUri.length > 500000) {
        delete firestoreData.billPhotoUri;
      }
      const purchaseOutbox: { col: string; id: string; op: 'upsert'; order: number; data: Record<string, any> }[] = [
        { col: 'purchases', id: purchase.id, op: 'upsert', order: 5, data: firestoreData },
      ];
      if (purchase.supplierId) {
        const sup = suppliers.find((s) => s.id === purchase.supplierId);
        if (sup) purchaseOutbox.push({ col: 'suppliers', id: sup.id, op: 'upsert', order: 5, data: sup });
      }
      if (oldPurchase?.supplierId && oldPurchase.supplierId !== purchase.supplierId) {
        const oldSup = suppliers.find((s) => s.id === oldPurchase.supplierId);
        if (oldSup) purchaseOutbox.push({ col: 'suppliers', id: oldSup.id, op: 'upsert', order: 5, data: oldSup });
      }
      await syncMutationWithOutbox(purchase.businessId, purchaseOutbox, 'खरीद बिल सिंक');

      return { success: true, purchase: savedItem };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  },

  async deletePurchase(businessId: string, purchaseId: string): Promise<{ success: boolean; error?: string }> {
    await assertEmailAuthenticated();
    try {
      const list = await StorageService.getPurchases(businessId);
      const toDelete = list.find((p) => p.id === purchaseId);
      const filtered = list.filter((p) => p.id !== purchaseId);
      await StorageService.savePurchases(businessId, filtered);
      AttachmentService.remove(purchaseId);

      // Revert supplier balance if needed
      if (toDelete && toDelete.supplierId) {
        const suppliers = await StorageService.getSuppliers(businessId);
        const sIdx = suppliers.findIndex((s) => s.id === toDelete.supplierId);
        if (sIdx >= 0) {
          const sup = suppliers[sIdx];
          const updatedSupplier: Supplier = {
            ...sup,
            totalPurchasePaise: Math.max(0, (sup.totalPurchasePaise || 0) - toDelete.totalAmountPaise),
            totalPaidPaise: Math.max(0, (sup.totalPaidPaise || 0) - (toDelete.paidAmountPaise || 0)),
            currentOutstandingPaise: Math.max(0, (sup.currentOutstandingPaise || 0) - (toDelete.dueAmountPaise || 0)),
            updatedAt: new Date().toISOString(),
          };
          suppliers[sIdx] = updatedSupplier;
          await StorageService.saveSuppliers(businessId, suppliers);

          if (isFirebaseConfigured() && db) {
            setDoc(
              doc(db, 'suppliers', sup.id),
              cleanForFirestore({
                ...updatedSupplier,
                updatedAt: serverTimestamp(),
              }),
              { merge: true }
            ).catch((err) => console.warn('Firestore update supplier on delete purchase error:', err));
          }
        }
      }

      if (isFirebaseConfigured() && db) {
        deleteDoc(doc(db, 'purchases', purchaseId)).catch((err) => console.warn('Firestore deletePurchase error:', err));
      }

      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  },

  // -------------------------------------------------------------
  // SUPPLIER PAYMENTS
  // -------------------------------------------------------------
  async getSupplierPayments(businessId: string, supplierId?: string): Promise<SupplierPayment[]> {
    const list = await StorageService.getSupplierPayments(businessId);
    if (supplierId) {
      return list.filter((p) => p.supplierId === supplierId);
    }
    return list;
  },

  async saveSupplierPayment(payment: SupplierPayment): Promise<{ success: boolean; payment?: SupplierPayment; error?: string }> {
    await assertEmailAuthenticated();
    try {
      const list = await StorageService.getSupplierPayments(payment.businessId);
      list.unshift(payment);
      await StorageService.saveSupplierPayments(payment.businessId, list);

      const payOutbox: { col: string; id: string; op: 'upsert'; order: number; data: Record<string, any> }[] = [
        { col: 'supplier_payments', id: payment.id, op: 'upsert', order: 5, data: payment },
      ];
      const suppliers = await StorageService.getSuppliers(payment.businessId);
      const sIdx = suppliers.findIndex((s) => s.id === payment.supplierId);
      if (sIdx >= 0) {
        const sup = suppliers[sIdx];
        const updatedSupplier: Supplier = {
          ...sup,
          totalPaidPaise: (sup.totalPaidPaise || 0) + payment.amountPaise,
          currentOutstandingPaise: Math.max(0, (sup.currentOutstandingPaise || 0) - payment.amountPaise),
          updatedAt: new Date().toISOString(),
        };
        suppliers[sIdx] = updatedSupplier;
        await StorageService.saveSuppliers(payment.businessId, suppliers);
        payOutbox.push({ col: 'suppliers', id: sup.id, op: 'upsert', order: 5, data: updatedSupplier });
      }
      await syncMutationWithOutbox(payment.businessId, payOutbox, 'सप्लायर भुगतान सिंक');

      return { success: true, payment };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  },

  // -------------------------------------------------------------
  // STOCK ADJUSTMENTS (Damaged, Expiry, Physical Count Audit)
  // -------------------------------------------------------------
  async getStockAdjustments(businessId: string): Promise<StockAdjustment[]> {
    let local = await StorageService.getStockAdjustments(businessId);
    if (isFirebaseConfigured() && db) {
      try {
        const snap = await getDocs(query(collection(db, 'stock_adjustments'), where('businessId', '==', businessId)));
        if (!snap.empty) {
          const remoteList = snap.docs.map((d) => d.data() as StockAdjustment);
          const mergedMap = new Map<string, StockAdjustment>();
          remoteList.forEach((a) => mergedMap.set(a.id, a));
          local.forEach((a) => {
            if (!mergedMap.has(a.id)) {
              mergedMap.set(a.id, a);
            }
          });
          const merged = Array.from(mergedMap.values()).sort(
            (a, b) => new Date(b.createdAt || b.date).getTime() - new Date(a.createdAt || a.date).getTime()
          );
          await StorageService.saveStockAdjustments(businessId, merged);
          return merged;
        }
      } catch (err) {
        console.warn('Firestore getStockAdjustments error:', err);
      }
    }
    return local;
  },

  async saveStockAdjustment(
    adj: StockAdjustment
  ): Promise<{ success: boolean; adjustment?: StockAdjustment; error?: string }> {
    try {
      await assertEmailAuthenticated();
      const list = await StorageService.getStockAdjustments(adj.businessId);
      const idx = list.findIndex((a) => a.id === adj.id);
      const now = new Date().toISOString();
      const savedItem: StockAdjustment = {
        ...adj,
        updatedAt: now,
      };

      if (idx >= 0) {
        list[idx] = savedItem;
      } else {
        list.unshift(savedItem);
      }

      await StorageService.saveStockAdjustments(adj.businessId, list);
      await syncMutationWithOutbox(
        adj.businessId,
        [{ col: 'stock_adjustments', id: adj.id, op: 'upsert', order: 5, data: savedItem }],
        'स्टॉक एडजस्टमेंट सिंक'
      );

      return { success: true, adjustment: savedItem };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  },

  async deleteStockAdjustment(
    businessId: string,
    adjustmentId: string
  ): Promise<{ success: boolean; error?: string }> {
    try {
      await assertEmailAuthenticated();
      const list = await StorageService.getStockAdjustments(businessId);
      const filtered = list.filter((a) => a.id !== adjustmentId);
      await StorageService.saveStockAdjustments(businessId, filtered);
      await syncMutationWithOutbox(
        businessId,
        [{ col: 'stock_adjustments', id: adjustmentId, op: 'delete', order: 5 }],
        'स्टॉक एडजस्टमेंट डिलीट सिंक'
      );

      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  },

  // -------------------------------------------------------------
  // LIVE STOCK LEDGER SUMMARY (Purchases - Sales + Adjustments = Available Stock)
  // -------------------------------------------------------------
  async getStockLedgerSummary(businessId: string): Promise<StockItemSummary[]> {
    const [products, purchases, transactions, adjustments] = await Promise.all([
      this.getProducts(businessId),
      this.getPurchases(businessId),
      this.getTransactions(businessId),
      this.getStockAdjustments(businessId),
    ]);

    const summaries: StockItemSummary[] = products
      .filter((p) => p.isActive)
      .map((p) => {
        const idKey = p.id;
        const nameKey = (p.productName || '').toLowerCase().trim();
        const brandKey = (p.brandName || '').toLowerCase().trim();
        const packKey = (p.packSize || '').toLowerCase().trim();

        // Calculate total purchased base units for this product
        let totalPurchased = 0;
        for (const pur of purchases) {
          for (const item of pur.items || []) {
            const matchesId = Boolean(item.productId && item.productId === idKey);
            const itemName = (item.productName || '').toLowerCase().trim();
            const matchesName = Boolean(itemName && nameKey && itemName === nameKey);
            if (matchesId || (!item.productId && matchesName)) {
              totalPurchased += (item.totalBaseUnits || item.purchaseQty || 0);
            }
          }
        }

        // Calculate total sold units from transactions
        let totalSold = 0;
        for (const tx of transactions) {
          if (tx.type === 'CREDIT_SALE' && !tx.isReversed) {
            const desc = (tx.description || '').toLowerCase().trim();
            if (desc && nameKey) {
              const exactMatch = desc === nameKey;
              const containsBoth = brandKey ? desc.includes(nameKey) && desc.includes(brandKey) : desc.includes(nameKey);
              if (exactMatch || containsBoth) {
                totalSold += (tx.quantity || 1);
              }
            }
          }
        }

        // Calculate net adjustments (+ surplus / - damage, expiry, loss)
        let netAdjusted = 0;
        for (const adj of adjustments) {
          const matchesId = Boolean(adj.productId && adj.productId === idKey);
          const adjName = (adj.productName || '').toLowerCase().trim();
          const matchesName = Boolean(adjName && nameKey && adjName === nameKey);
          if (matchesId || (!adj.productId && matchesName)) {
            const qty = Math.abs(adj.quantityBaseUnits || 0);
            const isSurplus = adj.adjustmentType === 'AUDIT_SURPLUS' || adj.adjustmentType === 'MANUAL_IN';
            netAdjusted += (isSurplus ? qty : -qty);
          }
        }

        const currentStock = Math.max(0, totalPurchased - totalSold + netAdjusted);

        const unitsPerCase = p.unitsPerCase || p.conversionFactor || 10;
        const cases = Math.floor(currentStock / unitsPerCase);
        const loose = currentStock % unitsPerCase;

        const unitCost = p.withGstRatePaise || p.billingRatePaise || 0;
        const totalValue = currentStock * unitCost;

        let status: 'IN_STOCK' | 'LOW_STOCK' | 'OUT_OF_STOCK' = 'IN_STOCK';
        if (currentStock <= 0) {
          status = 'OUT_OF_STOCK';
        } else if (currentStock <= 5) {
          status = 'LOW_STOCK';
        }

        return {
          productId: p.id,
          productName: p.productName,
          brandName: p.brandName,
          category: p.category,
          packSize: p.packSize,
          casePacking: p.casePacking,
          unitsPerCase,
          caseVolumeOrWeight: p.caseVolumeOrWeight,
          sellingUnit: p.primarySellingUnit || p.unit || 'Piece',
          purchasePackagingUnit: p.purchasePackagingUnit || 'Box',
          totalPurchasedBaseUnits: totalPurchased,
          totalSoldBaseUnits: totalSold,
          totalAdjustedBaseUnits: netAdjusted,
          currentStockBaseUnits: currentStock,
          currentStockCases: cases,
          currentStockLooseUnits: loose,
          unitCostPaise: unitCost,
          totalStockValuePaise: totalValue,
          status,
        };
      });

    return summaries;
  },

  // -------------------------------------------------------------
  // DAILY PETTY EXPENSES
  // -------------------------------------------------------------
  async getDailyExpenses(businessId: string, date?: string): Promise<DailyExpenseItem[]> {
    const local = await StorageService.getDailyExpenses(businessId, date);
    if (isFirebaseConfigured() && db) {
      try {
        let q = query(collection(db, 'daily_expenses'), where('businessId', '==', businessId));
        if (date) {
          q = query(collection(db, 'daily_expenses'), where('businessId', '==', businessId), where('date', '==', date));
        }
        const snap = await getDocs(q);
        if (!snap.empty) {
          const remoteMap = new Map<string, DailyExpenseItem>();
          snap.docs.forEach((d) => remoteMap.set(d.id, { ...(d.data() as any), id: d.id }));
          const allCurrent = await StorageService.getDailyExpenses(businessId);
          allCurrent.forEach((item) => {
            if (!remoteMap.has(item.id)) remoteMap.set(item.id, item);
          });
          const merged = Array.from(remoteMap.values());
          await StorageService.saveDailyExpenses(businessId, merged);
          return date ? merged.filter((e) => e.date === date) : merged;
        }
      } catch (err) {
        console.warn('Firestore getDailyExpenses sync error:', err);
      }
    }
    return local;
  },

  async saveDailyExpense(expense: DailyExpenseItem): Promise<{ success: boolean; expense?: DailyExpenseItem; error?: string }> {
    await assertEmailAuthenticated();
    try {
      const all = await StorageService.getDailyExpenses(expense.businessId);
      const idx = all.findIndex((e) => e.id === expense.id);
      const savedItem = { ...expense, updatedAt: new Date().toISOString() };
      if (idx >= 0) {
        all[idx] = savedItem;
      } else {
        all.unshift(savedItem);
      }
      await StorageService.saveDailyExpenses(expense.businessId, all);
      await syncMutationWithOutbox(
        expense.businessId,
        [{ col: 'daily_expenses', id: expense.id, op: 'upsert', order: 5, data: savedItem }],
        'दैनिक खर्च सिंक'
      );
      return { success: true, expense: savedItem };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  },

  async deleteDailyExpense(businessId: string, expenseId: string): Promise<{ success: boolean; error?: string }> {
    await assertEmailAuthenticated();
    try {
      const all = await StorageService.getDailyExpenses(businessId);
      const filtered = all.filter((e) => e.id !== expenseId);
      await StorageService.saveDailyExpenses(businessId, filtered);
      await syncMutationWithOutbox(
        businessId,
        [{ col: 'daily_expenses', id: expenseId, op: 'delete', order: 5 }],
        'दैनिक खर्च डिलीट सिंक'
      );
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  },

  // -------------------------------------------------------------
  // DAILY CASH CLOSINGS (Galla Reconciliation)
  // -------------------------------------------------------------
  async getDailyCashClosings(businessId: string): Promise<DailyCashClosing[]> {
    const local = await StorageService.getDailyCashClosings(businessId);
    if (isFirebaseConfigured() && db) {
      try {
        const snap = await getDocs(
          query(collection(db, 'daily_cash_closings'), where('businessId', '==', businessId))
        );
        if (!snap.empty) {
          const remoteMap = new Map<string, DailyCashClosing>();
          snap.docs.forEach((d) => remoteMap.set(d.id, { ...(d.data() as any), id: d.id }));
          local.forEach((c) => {
            if (!remoteMap.has(c.id)) remoteMap.set(c.id, c);
          });
          const merged = Array.from(remoteMap.values());
          await StorageService.saveDailyCashClosings(businessId, merged);
          return merged;
        }
      } catch (err) {
        console.warn('Firestore getDailyCashClosings sync error:', err);
      }
    }
    return local;
  },

  async getDailyCashClosing(businessId: string, date: string): Promise<DailyCashClosing | null> {
    const list = await this.getDailyCashClosings(businessId);
    return list.find((c) => c.date === date) || null;
  },

  async saveDailyCashClosing(closing: DailyCashClosing): Promise<{ success: boolean; closing?: DailyCashClosing; error?: string }> {
    await assertEmailAuthenticated();
    try {
      const list = await StorageService.getDailyCashClosings(closing.businessId);
      const idx = list.findIndex((c) => c.id === closing.id || c.date === closing.date);
      const savedItem = { ...closing, updatedAt: new Date().toISOString() };
      // Once locked, it permanently remains locked
      if (idx >= 0 && list[idx].isLocked) {
        savedItem.isLocked = true;
      }
      if (idx >= 0) {
        list[idx] = savedItem;
      } else {
        list.unshift(savedItem);
      }
      await StorageService.saveDailyCashClosings(closing.businessId, list);
      await syncMutationWithOutbox(
        closing.businessId,
        [{ col: 'daily_cash_closings', id: closing.id, op: 'upsert', order: 5, data: savedItem }],
        'गल्ला क्लोजिंग सिंक'
      );
      return { success: true, closing: savedItem };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  },

  /**
   * Dynamically calculates full daily cash flow summary for a given business and date,
   * enforces ₹0 opening cash by default (customer feedback: retailer takes cash home),
   * auto-locks closing at 9:00 PM IST, and aggregates all transactions for that date.
   */
  async calculateDailyCashSummary(businessId: string, targetDate: string): Promise<{
    openingCashPaise: number;
    cashSalesPaise: number;
    cashRecoveriesPaise: number;
    cashSupplierPaidPaise: number;
    cashExpensesPaise: number;
    expectedCashPaise: number;
    upiSalesPaise: number;
    upiRecoveriesPaise: number;
    upiExpensesPaise: number;
    creditSalesPaise: number;
    totalDaySalesPaise: number;
    totalDayCollectionsPaise: number;
    totalDiscountPaise: number;
    netCreditAddedTodayPaise: number;
    existingClosing: DailyCashClosing | null;
    isAutoLocked: boolean;
    dayTransactions: DayTransactionItem[];
  }> {
    const [txs, purchases, supPayments, expenses, closings, customers] = await Promise.all([
      this.getTransactions(businessId, undefined, true),
      this.getPurchases(businessId),
      this.getSupplierPayments(businessId),
      this.getDailyExpenses(businessId, targetDate),
      this.getDailyCashClosings(businessId),
      this.getCustomers(businessId, true),
    ]);

    const custMap = new Map<string, string>();
    customers.forEach((c) => {
      if (c.id && c.name) custMap.set(c.id, c.name);
    });

    let existingClosing = closings.find((c) => c.date === targetDate) || null;

    // 1. OPENING CASH:
    // Default to ₹0 every day.
    // Retailers take their balance home at night and bring fresh cash (or 0) in the morning.
    // If a closing was already saved with a custom opening for this date, use that opening cash.
    let openingCashPaise = 0;
    if (existingClosing) {
      openingCashPaise = existingClosing.openingCashPaise || 0;
    }

    let cashSalesPaise = 0;
    let cashRecoveriesPaise = 0;
    let upiSalesPaise = 0;
    let upiRecoveriesPaise = 0;
    let creditSalesPaise = 0;
    let totalDiscountPaise = 0;

    const dayTransactions: DayTransactionItem[] = [];

    // Group CREDIT_SALE transactions per customer so same-day multi-item purchases
    // and over-payments (receivedAmount > billAmount) adjust cleanly against today's udhaar.
    const custSalesMap = new Map<
      string,
      { totalBilledPaise: number; cashRecvPaise: number; upiRecvPaise: number }
    >();

    for (const t of txs) {
      if (t.isReversed) continue;
      const tDate = t.date ? t.date.split('T')[0] : '';
      if (tDate !== targetDate) continue;

      const pMethod = t.paymentMethod || 'CASH';
      const custName = custMap.get(t.customerId) || t.customerName || (t.isCounterSale ? 'काउंटर नकद ग्राहक' : 'ग्राहक');
      const timeStr = t.createdAt ? new Date(t.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';

      if (t.type === 'CREDIT_SALE') {
        const totalBill = t.amountPaise || 0;
        const recv = t.receivedAmountPaise || 0;

        const bucket = custSalesMap.get(t.customerId) || {
          totalBilledPaise: 0,
          cashRecvPaise: 0,
          upiRecvPaise: 0,
        };
        bucket.totalBilledPaise += totalBill;
        if (pMethod === 'UPI') {
          bucket.upiRecvPaise += recv;
        } else {
          bucket.cashRecvPaise += recv;
        }
        custSalesMap.set(t.customerId, bucket);

        const unpaidUdhaar = Math.max(0, totalBill - recv);
        if (unpaidUdhaar > 0) {
          dayTransactions.push({
            id: `${t.id}_credit`,
            timeStr,
            partyName: custName,
            type: 'CREDIT_SALE',
            typeLabelHi: 'उधार बिक्री (खाता)',
            amountPaise: unpaidUdhaar,
            paymentMethod: 'CREDIT',
            description: t.description || 'उधार सामान',
            isDebitOrCredit: 'IN',
          });
        }

        if (recv > 0) {
          const saleCashPart = Math.min(recv, totalBill);
          const recoveryExcessPart = Math.max(0, recv - totalBill);

          if (saleCashPart > 0) {
            dayTransactions.push({
              id: `${t.id}_cash`,
              timeStr,
              partyName: custName,
              type: 'CASH_SALE',
              typeLabelHi: pMethod === 'UPI' ? 'ऑनलाइन बिक्री (UPI)' : 'नकद बिक्री (गल्ला)',
              amountPaise: saleCashPart,
              paymentMethod: pMethod === 'UPI' ? 'UPI' : 'CASH',
              description: t.description || 'नकद बिलिंग',
              isDebitOrCredit: 'IN',
            });
          }

          if (recoveryExcessPart > 0) {
            dayTransactions.push({
              id: `${t.id}_excess_rec`,
              timeStr,
              partyName: custName,
              type: 'RECOVERY',
              typeLabelHi: pMethod === 'UPI' ? 'उधारी वसूली / अतिरिक्त जमा (UPI)' : 'उधारी वसूली / अतिरिक्त जमा (नकद)',
              amountPaise: recoveryExcessPart,
              paymentMethod: pMethod === 'UPI' ? 'UPI' : 'CASH',
              description: t.description ? `${t.description} (अतिरिक्त प्राप्त)` : 'अतिरिक्त प्राप्त राशि',
              isDebitOrCredit: 'IN',
            });
          }
        }
      } else if (t.type === 'PAYMENT') {
        totalDiscountPaise += Math.round(t.discountPaise || 0);
        // Skip payments recorded at the exact time of sale (already accounted for via receivedAmountPaise above)
        if (
          (t.referenceNumber && t.referenceNumber.startsWith('tx_') && !t.referenceNumber.startsWith('tx_pay_')) ||
          (t.idempotencyKey && t.idempotencyKey.startsWith('idemp_pay_sale_'))
        ) {
          continue;
        }
        if (pMethod === 'UPI') {
          upiRecoveriesPaise += t.amountPaise || 0;
        } else {
          cashRecoveriesPaise += t.amountPaise || 0;
        }

        dayTransactions.push({
          id: t.id,
          timeStr,
          partyName: custName,
          type: 'RECOVERY',
          typeLabelHi: pMethod === 'UPI' ? 'उधारी वसूली (UPI)' : 'उधारी वसूली (नकद)',
          amountPaise: t.amountPaise || 0,
          paymentMethod: pMethod === 'UPI' ? 'UPI' : 'CASH',
          description: t.description || 'उधारी जमा',
          isDebitOrCredit: 'IN',
        });
      }
    }

    // Apply customer-wise net adjustment so over-payments on any item adjust
    // against same-day credit items first, and remaining excess goes to recoveries.
    for (const bucket of custSalesMap.values()) {
      const totalRecv = bucket.cashRecvPaise + bucket.upiRecvPaise;
      if (totalRecv <= bucket.totalBilledPaise) {
        cashSalesPaise += bucket.cashRecvPaise;
        upiSalesPaise += bucket.upiRecvPaise;
        creditSalesPaise += bucket.totalBilledPaise - totalRecv;
      } else {
        const cashForSale = Math.min(bucket.cashRecvPaise, bucket.totalBilledPaise);
        const upiForSale = Math.min(bucket.upiRecvPaise, bucket.totalBilledPaise - cashForSale);
        cashSalesPaise += cashForSale;
        upiSalesPaise += upiForSale;
        cashRecoveriesPaise += bucket.cashRecvPaise - cashForSale;
        upiRecoveriesPaise += bucket.upiRecvPaise - upiForSale;
      }
    }

    let cashSupplierPaidPaise = 0;
    for (const p of purchases) {
      const pDate = p.invoiceDate || (p.createdAt ? p.createdAt.split('T')[0] : '');
      if (pDate === targetDate && (p.paidAmountPaise || 0) > 0) {
        const pMethod = p.paymentMethod || 'CASH';
        if (pMethod === 'CASH') {
          cashSupplierPaidPaise += p.paidAmountPaise;
        }
        const timeStr = p.createdAt ? new Date(p.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
        dayTransactions.push({
          id: p.id,
          timeStr,
          partyName: p.supplierName || 'सप्लायर',
          type: 'SUPPLIER_PAYMENT',
          typeLabelHi: pMethod === 'CASH' ? 'सप्लायर खरीद (नकद दिया)' : 'सप्लायर खरीद (UPI)',
          amountPaise: p.paidAmountPaise,
          paymentMethod: pMethod === 'CASH' ? 'CASH' : 'UPI',
          description: `बिल #${p.invoiceNo || p.id.substring(0, 8)}`,
          isDebitOrCredit: 'OUT',
        });
      }
    }

    for (const sp of supPayments) {
      const spDate = sp.date ? sp.date.split('T')[0] : (sp.createdAt ? sp.createdAt.split('T')[0] : '');
      if (spDate === targetDate && (sp.amountPaise || 0) > 0) {
        const spMethod = sp.paymentMethod || 'CASH';
        if (spMethod === 'CASH') {
          cashSupplierPaidPaise += sp.amountPaise;
        }
        const timeStr = sp.createdAt ? new Date(sp.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
        dayTransactions.push({
          id: sp.id,
          timeStr,
          partyName: sp.supplierName || 'सप्लायर',
          type: 'SUPPLIER_PAYMENT',
          typeLabelHi: spMethod === 'CASH' ? 'सप्लायर भुगतान (नकद)' : 'सप्लायर भुगतान (UPI)',
          amountPaise: sp.amountPaise,
          paymentMethod: spMethod === 'CASH' ? 'CASH' : 'UPI',
          description: sp.notes || 'सप्लायर खाता भुगतान',
          isDebitOrCredit: 'OUT',
        });
      }
    }

    let cashExpensesPaise = 0;
    let upiExpensesPaise = 0;
    for (const exp of expenses) {
      if (exp.paymentMethod === 'UPI') {
        upiExpensesPaise += exp.amountPaise || 0;
      } else {
        cashExpensesPaise += exp.amountPaise || 0;
      }
      const timeStr = exp.createdAt ? new Date(exp.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
      dayTransactions.push({
        id: exp.id,
        timeStr,
        partyName: exp.paidTo || exp.title || 'दुकान खर्च',
        type: 'EXPENSE',
        typeLabelHi: exp.paymentMethod === 'UPI' ? 'दुकान खर्च (UPI)' : 'दुकान खर्च (गल्ला नकद)',
        amountPaise: exp.amountPaise || 0,
        paymentMethod: exp.paymentMethod === 'UPI' ? 'UPI' : 'CASH',
        description: exp.title || 'विविध खर्च',
        isDebitOrCredit: 'OUT',
      });
    }

    const expectedCashPaise = Math.max(
      0,
      openingCashPaise + cashSalesPaise + cashRecoveriesPaise - cashSupplierPaidPaise - cashExpensesPaise
    );
    const totalDaySalesPaise = cashSalesPaise + upiSalesPaise + creditSalesPaise;
    const totalDayCollectionsPaise = cashSalesPaise + upiSalesPaise + cashRecoveriesPaise + upiRecoveriesPaise;

    // Chronological per-customer Net Udhaar Added Today:
    // Payments/discounts BEFORE today's credit pay off old dues (credit stays 0);
    // only payments/discounts AFTER today's credit reduce today's new credit.
    const custTodayTxMap = new Map<string, Transaction[]>();
    for (const t of txs) {
      if (t.isReversed) continue;
      const tDate = t.date ? t.date.split('T')[0] : '';
      if (tDate !== targetDate) continue;
      if (t.type !== 'CREDIT_SALE' && t.type !== 'PAYMENT') continue;
      if (
        t.type === 'PAYMENT' &&
        ((t.referenceNumber && t.referenceNumber.startsWith('tx_') && !t.referenceNumber.startsWith('tx_pay_')) ||
          (t.idempotencyKey && t.idempotencyKey.startsWith('idemp_pay_sale_')))
      ) {
        continue;
      }
      const arr = custTodayTxMap.get(t.customerId) || [];
      arr.push(t);
      custTodayTxMap.set(t.customerId, arr);
    }
    let netCreditAddedTodayPaise = 0;
    for (const custTxs of custTodayTxMap.values()) {
      custTxs.sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || '') || a.id.localeCompare(b.id));
      let custRunningCredit = 0;
      for (const t of custTxs) {
        if (t.type === 'CREDIT_SALE') {
          custRunningCredit += Math.max(0, (t.amountPaise || 0) - (t.receivedAmountPaise || 0));
        } else if (t.type === 'PAYMENT') {
          const settled = (t.amountPaise || 0) + (t.discountPaise || 0);
          custRunningCredit = Math.max(0, custRunningCredit - settled);
        }
      }
      netCreditAddedTodayPaise += custRunningCredit;
    }

    // 2. AUTO-LOCK AT 9:00 PM (21:00 IST):
    // Automatically close day and lock cash drawer at 9:00 PM or for any past date
    const past9PM = isDayPast9PM(targetDate);
    if (past9PM) {
      if (!existingClosing) {
        // Auto-generate locked day closing
        const autoClosing: DailyCashClosing = {
          id: `close_${targetDate}`,
          businessId,
          date: targetDate,
          closedAt: new Date().toISOString(),
          closedBy: 'सिस्टम (ऑटो 9:00 PM)',
          openingCashPaise,
          cashSalesPaise,
          cashRecoveriesPaise,
          cashSupplierPaidPaise,
          cashExpensesPaise,
          expectedCashPaise,
          denominations: {
            note500: 0,
            note200: 0,
            note100: 0,
            note50: 0,
            note20: 0,
            note10: 0,
            coins: 0,
          },
          physicalCashPaise: expectedCashPaise,
          variancePaise: 0,
          varianceReason: 'रात 9:00 बजे ऑटोमैटिक दिन समाप्त व गल्ला लॉक',
          upiSalesPaise,
          upiRecoveriesPaise,
          upiExpensesPaise,
          creditSalesPaise,
          totalDaySalesPaise,
          totalDayCollectionsPaise,
          isLocked: true,
          notes: 'रात 9:00 बजे ऑटोमैटिक सिस्टम द्वारा गल्ला लॉक किया गया',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        await this.saveDailyCashClosing(autoClosing);
        existingClosing = autoClosing;
      } else if (!existingClosing.isLocked) {
        // Automatically lock existing draft closing
        existingClosing.isLocked = true;
        existingClosing.updatedAt = new Date().toISOString();
        if (!existingClosing.notes) {
          existingClosing.notes = 'रात 9:00 बजे ऑटोमैटिक सिस्टम द्वारा गल्ला लॉक किया गया';
        }
        await this.saveDailyCashClosing(existingClosing);
      }
    }

    return {
      openingCashPaise,
      cashSalesPaise,
      cashRecoveriesPaise,
      cashSupplierPaidPaise,
      cashExpensesPaise,
      expectedCashPaise,
      upiSalesPaise,
      upiRecoveriesPaise,
      upiExpensesPaise,
      creditSalesPaise,
      totalDaySalesPaise,
      totalDayCollectionsPaise,
      totalDiscountPaise,
      netCreditAddedTodayPaise,
      existingClosing,
      isAutoLocked: past9PM || Boolean(existingClosing?.isLocked),
      dayTransactions,
    };
  },

  // -------------------------------------------------------------
  // CLEAR ALL DATA (Reset)
  // -------------------------------------------------------------
  async clearAllData(businessId: string, requestingUserEmail?: string | null): Promise<void> {
    if (!businessId) {
      throw new Error('businessId is required to clear data.');
    }

    // LAYER 1: Hard Protection for Sukhveer / Legacy Master Store (NEVER allow wiping)
    if (businessId === LEGACY_BUSINESS_ID || businessId === LEGACY_BUSINESS_TENANT_ID) {
      throw new Error('सुरक्षा प्रतिबंध: मुख्य/सुरक्षित स्टोर (Kushi kersi seva kendar) का डेटा मिटाना सख्त मना है!');
    }

    // LAYER 2: Strict Tenant Ownership Check
    if (requestingUserEmail) {
      const ownBizId = getBusinessIdFromEmail(requestingUserEmail);
      if (businessId !== ownBizId) {
        throw new Error('सुरक्षा प्रतिबंध: आप केवल अपने ही स्टोर का डेटा मिटा सकते हैं! अन्य यूज़र का डेटा सुरक्षित है।');
      }
    }

    // 1. Clear local storage and memory cache ONLY for this businessId
    await StorageService.clearBusinessData(businessId);
    await StorageService.saveCustomers(businessId, []);
    await StorageService.saveVillages(businessId, []);
    await StorageService.saveTransactions(businessId, []);
    await StorageService.saveProducts(businessId, []);

    // 2. If Firebase is active, delete records from Firestore strictly matching this businessId
    if (isFirebaseConfigured() && db) {
      try {
        const collections = ['customers', 'villages', 'transactions', 'products'];
        for (const colName of collections) {
          const snap = await getDocs(query(collection(db, colName), where('businessId', '==', businessId)));
          const deletes = snap.docs.map((docSnap) => deleteDoc(docSnap.ref));
          await Promise.all(deletes);
        }
      } catch (err) {
        console.warn('Firestore clearAllData error:', err);
      }
    }
  },
};

