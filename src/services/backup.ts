import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { doc, setDoc, getDoc, serverTimestamp } from 'firebase/firestore';
import { StorageService } from './storage';
import { DataRepository } from './db';
import { db, isFirebaseConfigured } from './firebase';
import { toRupees } from '../utils/money';
import { Business } from '../types';
import { LEGACY_BUSINESS_ID, LEGACY_OWNER_EMAIL } from '../utils/tenant';

const GDRIVE_LINK_KEY = (businessId: string) => `@khata_gdrive_link_${businessId}`;

export interface ShopBackupData {
  villages?: any[];
  customers: any[];
  transactions: any[];
  products: any[];
  uoms?: any[];
  uomConversions?: any[];
  suppliers: any[];
  purchases: any[];
  supplierPayments: any[];
  stockAdjustments: any[];
  dailyExpenses: any[];
  dailyClosings: any[];
}

export interface FullBackupPayload {
  version: number;
  exportedAt: string;
  businessId: string;
  businessName: string;
  ownerEmail?: string;
  data: ShopBackupData;
}

export interface MasterBackupPayload {
  version: 2;
  type: 'ALL_SHOPS_MASTER_BACKUP';
  exportedAt: string;
  totalShops: number;
  shops: Array<{
    business: Business;
    data: ShopBackupData;
  }>;
}

export const BackupService = {
  async getGoogleDriveLink(businessId: string): Promise<string> {
    try {
      const local = await AsyncStorage.getItem(GDRIVE_LINK_KEY(businessId));
      if (local) return local;

      if (isFirebaseConfigured() && db) {
        const snap = await getDoc(doc(db, 'businesses', businessId));
        if (snap.exists() && snap.data()?.googleDriveBackupUrl) {
          const url = String(snap.data().googleDriveBackupUrl);
          await AsyncStorage.setItem(GDRIVE_LINK_KEY(businessId), url);
          return url;
        }
      }
      return '';
    } catch {
      return '';
    }
  },

  async saveGoogleDriveLink(businessId: string, url: string): Promise<void> {
    const clean = url.trim();
    await AsyncStorage.setItem(GDRIVE_LINK_KEY(businessId), clean);
    if (isFirebaseConfigured() && db) {
      setDoc(
        doc(db, 'businesses', businessId),
        { googleDriveBackupUrl: clean, updatedAt: serverTimestamp() },
        { merge: true }
      ).catch((err) => console.warn('Firestore saveGoogleDriveLink error:', err));
    }
  },

  async syncRestoredShopToFirestore(bizId: string, d: ShopBackupData): Promise<void> {
    if (!isFirebaseConfigured() || !db) return;
    const firestore = db;
    const pushList = async (colName: string, items: any[]) => {
      if (!Array.isArray(items) || items.length === 0) return;
      for (const item of items) {
        if (!item?.id) continue;
        await setDoc(
          doc(firestore, colName, item.id),
          { ...item, businessId: bizId, updatedAt: serverTimestamp() },
          { merge: true }
        ).catch(() => {});
      }
    };

    await Promise.all([
      pushList('villages', d.villages || []),
      pushList('customers', d.customers || []),
      pushList('uoms', d.uoms || []),
      pushList('uom_conversions', d.uomConversions || []),
      pushList('suppliers', d.suppliers || []),
      pushList('purchases', d.purchases || []),
      pushList('supplier_payments', d.supplierPayments || []),
      pushList('stock_adjustments', d.stockAdjustments || []),
      pushList('daily_expenses', d.dailyExpenses || []),
      pushList('daily_cash_closings', d.dailyClosings || []),
    ]);
    await DataRepository.syncLocalDataToFirestore(bizId).catch(() => {});
  },

  async exportSingleShopBackup(biz: Business): Promise<{
    json: string;
    filename: string;
    counts: { shops: number; customers: number; transactions: number; dailyClosings: number };
  }> {
    const [
      villages,
      customers,
      transactions,
      products,
      uoms,
      uomConversions,
      suppliers,
      purchases,
      supplierPayments,
      stockAdjustments,
      dailyExpenses,
      dailyClosings,
    ] = await Promise.all([
      DataRepository.getVillages(biz.id, true),
      DataRepository.getCustomers(biz.id, true),
      DataRepository.getTransactions(biz.id, undefined, true),
      DataRepository.getProducts(biz.id, true),
      DataRepository.getUOMs(biz.id),
      DataRepository.getUOMConversions(biz.id),
      DataRepository.getSuppliers(biz.id),
      DataRepository.getPurchases(biz.id),
      DataRepository.getSupplierPayments(biz.id),
      DataRepository.getStockAdjustments(biz.id),
      DataRepository.getDailyExpenses(biz.id),
      DataRepository.getDailyCashClosings(biz.id),
    ]);

    const loginEmail =
      biz.ownerEmail ||
      (biz.id === LEGACY_BUSINESS_ID
        ? LEGACY_OWNER_EMAIL
        : biz.id.startsWith('biz_')
        ? biz.id.slice(4).replace(/_([a-z0-9]+)_([a-z]+)$/i, '@$1.$2')
        : '');

    const payload: FullBackupPayload = {
      version: 1,
      exportedAt: new Date().toISOString(),
      businessId: biz.id,
      businessName: biz.name,
      ownerEmail: loginEmail,
      data: {
        villages,
        customers,
        transactions,
        products,
        uoms,
        uomConversions,
        suppliers,
        purchases,
        supplierPayments,
        stockAdjustments,
        dailyExpenses,
        dailyClosings,
      },
    };

    const safeName = (biz.name || 'Shop').replace(/[^a-zA-Z0-9\u0900-\u097F_-]/g, '_');
    const safeEmail = (loginEmail || biz.id).replace(/[^a-zA-Z0-9._-]/g, '_');
    const dateStr = new Date().toISOString().split('T')[0];
    const filename = `KhataBook_${safeName}_${safeEmail}_${dateStr}.json`;

    return {
      json: JSON.stringify(payload, null, 2),
      filename,
      counts: {
        shops: 1,
        customers: customers.length,
        transactions: transactions.length,
        dailyClosings: dailyClosings.length,
      },
    };
  },

  async restoreSingleShopFromBackup(
    jsonString: string,
    shopIdToRestore: string
  ): Promise<{
    success: boolean;
    error?: string;
    counts?: { shops: number; customers: number; transactions: number; dailyClosings: number };
  }> {
    try {
      const parsed = JSON.parse(jsonString);
      if (!parsed || typeof parsed !== 'object') {
        return { success: false, error: 'अमान्य बैकअप फ़ाइल।' };
      }

      if (parsed.version === 2 && Array.isArray(parsed.shops)) {
        const shopEntry = parsed.shops.find((s: any) => s?.business?.id === shopIdToRestore);
        if (!shopEntry) {
          return { success: false, error: 'इस बैकअप फ़ाइल में चुनी गई शॉप नहीं मिली।' };
        }
        const singlePayload: FullBackupPayload = {
          version: 1,
          exportedAt: parsed.exportedAt || new Date().toISOString(),
          businessId: shopEntry.business.id,
          businessName: shopEntry.business.name,
          data: shopEntry.data,
        };
        await StorageService.saveBusiness(shopEntry.business);
        return await this.restoreAllShopsMasterBackup(JSON.stringify(singlePayload), shopEntry.business.id);
      }

      return await this.restoreAllShopsMasterBackup(jsonString, shopIdToRestore);
    } catch (err: any) {
      return { success: false, error: err?.message || 'शॉप रिस्टोर करने में त्रुटि हुई।' };
    }
  },

  async exportAllShopsMasterBackup(): Promise<{
    json: string;
    filename: string;
    counts: { shops: number; customers: number; transactions: number; dailyClosings: number };
  }> {
    const allBusinesses = await DataRepository.getAllBusinesses();
    const shops: MasterBackupPayload['shops'] = [];

    let totalCustomers = 0;
    let totalTransactions = 0;
    let totalClosings = 0;

    for (const biz of allBusinesses) {
      const [
        customers,
        transactions,
        products,
        suppliers,
        purchases,
        supplierPayments,
        stockAdjustments,
        dailyExpenses,
        dailyClosings,
      ] = await Promise.all([
        StorageService.getCustomers(biz.id),
        StorageService.getTransactions(biz.id),
        StorageService.getProducts(biz.id),
        StorageService.getSuppliers(biz.id),
        StorageService.getPurchases(biz.id),
        StorageService.getSupplierPayments(biz.id),
        StorageService.getStockAdjustments(biz.id),
        StorageService.getDailyExpenses(biz.id),
        StorageService.getDailyCashClosings(biz.id),
      ]);

      totalCustomers += customers.length;
      totalTransactions += transactions.length;
      totalClosings += dailyClosings.length;

      shops.push({
        business: biz,
        data: {
          customers,
          transactions,
          products,
          suppliers,
          purchases,
          supplierPayments,
          stockAdjustments,
          dailyExpenses,
          dailyClosings,
        },
      });
    }

    const payload: MasterBackupPayload = {
      version: 2,
      type: 'ALL_SHOPS_MASTER_BACKUP',
      exportedAt: new Date().toISOString(),
      totalShops: shops.length,
      shops,
    };

    const dateStr = new Date().toISOString().split('T')[0];
    const filename = `KhataBook_MASTER_BACKUP_${dateStr}.json`;

    return {
      json: JSON.stringify(payload, null, 2),
      filename,
      counts: {
        shops: shops.length,
        customers: totalCustomers,
        transactions: totalTransactions,
        dailyClosings: totalClosings,
      },
    };
  },

  async restoreAllShopsMasterBackup(
    jsonString: string,
    fallbackBusinessId?: string
  ): Promise<{
    success: boolean;
    error?: string;
    counts?: { shops: number; customers: number; transactions: number; dailyClosings: number };
  }> {
    try {
      const parsed = JSON.parse(jsonString);
      if (!parsed || typeof parsed !== 'object') {
        return { success: false, error: 'अमान्य बैकअप फ़ाइल।' };
      }

      // Version 2: All-Shops Master Backup
      if (parsed.version === 2 && Array.isArray(parsed.shops)) {
        let totalCustomers = 0;
        let totalTransactions = 0;
        let totalClosings = 0;

        for (const shopEntry of parsed.shops) {
          const biz: Business | undefined = shopEntry.business;
          const d: ShopBackupData = shopEntry.data || ({} as ShopBackupData);
          if (!biz || !biz.id) continue;

          const villages = Array.isArray(d.villages) ? d.villages : [];
          const customers = Array.isArray(d.customers) ? d.customers : [];
          const transactions = Array.isArray(d.transactions) ? d.transactions : [];
          const products = Array.isArray(d.products) ? d.products : [];
          const uoms = Array.isArray(d.uoms) ? d.uoms : [];
          const uomConversions = Array.isArray(d.uomConversions) ? d.uomConversions : [];
          const suppliers = Array.isArray(d.suppliers) ? d.suppliers : [];
          const purchases = Array.isArray(d.purchases) ? d.purchases : [];
          const supplierPayments = Array.isArray(d.supplierPayments) ? d.supplierPayments : [];
          const stockAdjustments = Array.isArray(d.stockAdjustments) ? d.stockAdjustments : [];
          const dailyExpenses = Array.isArray(d.dailyExpenses) ? d.dailyExpenses : [];
          const dailyClosings = Array.isArray(d.dailyClosings) ? d.dailyClosings : [];

          await StorageService.saveBusiness(biz);
          await Promise.all([
            StorageService.saveVillages(biz.id, villages),
            StorageService.saveCustomers(biz.id, customers),
            StorageService.saveTransactions(biz.id, transactions),
            StorageService.saveProducts(biz.id, products),
            StorageService.saveUOMs(biz.id, uoms),
            StorageService.saveUOMConversions(biz.id, uomConversions),
            StorageService.saveSuppliers(biz.id, suppliers),
            StorageService.savePurchases(biz.id, purchases),
            StorageService.saveSupplierPayments(biz.id, supplierPayments),
            StorageService.saveStockAdjustments(biz.id, stockAdjustments),
            StorageService.saveDailyExpenses(biz.id, dailyExpenses),
            StorageService.saveDailyCashClosings(biz.id, dailyClosings),
          ]);

          await this.syncRestoredShopToFirestore(biz.id, d);

          totalCustomers += customers.length;
          totalTransactions += transactions.length;
          totalClosings += dailyClosings.length;
        }

        return {
          success: true,
          counts: {
            shops: parsed.shops.length,
            customers: totalCustomers,
            transactions: totalTransactions,
            dailyClosings: totalClosings,
          },
        };
      }

      // Version 1 fallback: Single-shop backup
      if (parsed.data) {
        const bizId = parsed.businessId || fallbackBusinessId;
        if (!bizId) {
          return { success: false, error: 'बिज़नेस ID नहीं मिली।' };
        }
        const d = parsed.data;
        const villages = Array.isArray(d.villages) ? d.villages : [];
        const customers = Array.isArray(d.customers) ? d.customers : [];
        const transactions = Array.isArray(d.transactions) ? d.transactions : [];
        const products = Array.isArray(d.products) ? d.products : [];
        const uoms = Array.isArray(d.uoms) ? d.uoms : [];
        const uomConversions = Array.isArray(d.uomConversions) ? d.uomConversions : [];
        const suppliers = Array.isArray(d.suppliers) ? d.suppliers : [];
        const purchases = Array.isArray(d.purchases) ? d.purchases : [];
        const supplierPayments = Array.isArray(d.supplierPayments) ? d.supplierPayments : [];
        const stockAdjustments = Array.isArray(d.stockAdjustments) ? d.stockAdjustments : [];
        const dailyExpenses = Array.isArray(d.dailyExpenses) ? d.dailyExpenses : [];
        const dailyClosings = Array.isArray(d.dailyClosings) ? d.dailyClosings : [];

        await Promise.all([
          StorageService.saveVillages(bizId, villages),
          StorageService.saveCustomers(bizId, customers),
          StorageService.saveTransactions(bizId, transactions),
          StorageService.saveProducts(bizId, products),
          StorageService.saveUOMs(bizId, uoms),
          StorageService.saveUOMConversions(bizId, uomConversions),
          StorageService.saveSuppliers(bizId, suppliers),
          StorageService.savePurchases(bizId, purchases),
          StorageService.saveSupplierPayments(bizId, supplierPayments),
          StorageService.saveStockAdjustments(bizId, stockAdjustments),
          StorageService.saveDailyExpenses(bizId, dailyExpenses),
          StorageService.saveDailyCashClosings(bizId, dailyClosings),
        ]);

        await this.syncRestoredShopToFirestore(bizId, d);

        return {
          success: true,
          counts: {
            shops: 1,
            customers: customers.length,
            transactions: transactions.length,
            dailyClosings: dailyClosings.length,
          },
        };
      }

      return { success: false, error: 'अमान्य बैकअप फ़ाइल। कृपया सही Khata-Book JSON बैकअप चुनें।' };
    } catch (err: any) {
      return { success: false, error: err?.message || 'फ़ाइल पढ़ने में त्रुटि हुई।' };
    }
  },

  async exportCustomersLedgerCSV(businessId: string, businessName: string): Promise<{ csv: string; filename: string }> {
    const customers = await StorageService.getCustomers(businessId);
    const header = ['ग्राहक का नाम', 'फ़ोन नंबर', 'गाँव/पता', 'कुल उधार (₹)', 'कुल जमा (₹)', 'बकाया राशि (₹)', 'स्थिति'];
    const escapeCell = (val: string | number) => `"${String(val ?? '').replace(/"/g, '""')}"`;

    const rows = customers.map((c: any) => [
      escapeCell(c.name),
      escapeCell(c.phoneNumber || c.phone || ''),
      escapeCell(c.villageName || c.villageId || ''),
      toRupees(c.totalCreditPaise || 0),
      toRupees(c.totalPaymentPaise || c.totalPaidPaise || 0),
      toRupees(c.currentBalancePaise || 0),
      escapeCell(c.status === 'ACTIVE' ? 'सक्रिय' : 'बंद'),
    ]);

    const csv = '\uFEFF' + [header.map(escapeCell).join(','), ...rows.map((r) => r.join(','))].join('\n');
    const safeName = (businessName || 'KhataBook').replace(/[^a-zA-Z0-9\u0900-\u097F_-]/g, '_');
    const dateStr = new Date().toISOString().split('T')[0];
    return { csv, filename: `KhataBook_Customers_${safeName}_${dateStr}.csv` };
  },

  async exportDailyClosingsCSV(businessId: string, businessName: string): Promise<{ csv: string; filename: string }> {
    const closings = await StorageService.getDailyCashClosings(businessId);
    const sorted = [...closings].sort((a, b) => b.date.localeCompare(a.date));
    const header = [
      'तारीख',
      'ओपनिंग कैश (₹)',
      'नकद बिक्री (₹)',
      'नकद वसूली (₹)',
      'सप्लायर नकद (₹)',
      'दुकान खर्च (₹)',
      'अपेक्षित कैश (₹)',
      'गिने गए कैश (₹)',
      'अंतर (₹)',
      'UPI आवक (₹)',
      'कुल बिक्री (₹)',
      'स्थिति',
    ];
    const escapeCell = (val: string | number) => `"${String(val ?? '').replace(/"/g, '""')}"`;

    const rows = sorted.map((c) => [
      escapeCell(c.date),
      toRupees(c.openingCashPaise || 0),
      toRupees(c.cashSalesPaise || 0),
      toRupees(c.cashRecoveriesPaise || 0),
      toRupees(c.cashSupplierPaidPaise || 0),
      toRupees(c.cashExpensesPaise || 0),
      toRupees(c.expectedCashPaise || 0),
      toRupees(c.physicalCashPaise || 0),
      toRupees(c.variancePaise || 0),
      toRupees((c.upiSalesPaise || 0) + (c.upiRecoveriesPaise || 0)),
      toRupees(c.totalDaySalesPaise || 0),
      escapeCell(c.isLocked ? 'लॉक' : 'ड्राफ्ट'),
    ]);

    const csv = '\uFEFF' + [header.map(escapeCell).join(','), ...rows.map((r) => r.join(','))].join('\n');
    const safeName = (businessName || 'KhataBook').replace(/[^a-zA-Z0-9\u0900-\u097F_-]/g, '_');
    const dateStr = new Date().toISOString().split('T')[0];
    return { csv, filename: `KhataBook_Galla_Closing_${safeName}_${dateStr}.csv` };
  },

  async downloadOrShareFile(content: string, filename: string, mimeType: string): Promise<void> {
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      const blob = new Blob([content], { type: mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      return;
    }

    const docDir = (FileSystem as any).documentDirectory || (FileSystem as any).cacheDirectory || '';
    const fileUri = `${docDir}${filename}`;
    await FileSystem.writeAsStringAsync(fileUri, content, { encoding: 'utf8' as any });
    const canShare = await Sharing.isAvailableAsync();
    if (canShare) {
      await Sharing.shareAsync(fileUri, { mimeType, dialogTitle: filename });
    }
  },
};
