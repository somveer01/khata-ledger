import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { doc, setDoc, getDoc, serverTimestamp } from 'firebase/firestore';
import { StorageService } from './storage';
import { DataRepository } from './db';
import { db, isFirebaseConfigured } from './firebase';
import { toRupees } from '../utils/money';

const GDRIVE_LINK_KEY = (businessId: string) => `@khata_gdrive_link_${businessId}`;

export interface FullBackupPayload {
  version: number;
  exportedAt: string;
  businessId: string;
  businessName: string;
  data: {
    customers: any[];
    transactions: any[];
    products: any[];
    suppliers: any[];
    purchases: any[];
    supplierPayments: any[];
    stockAdjustments: any[];
    dailyExpenses: any[];
    dailyClosings: any[];
  };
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

  async exportFullBusinessBackup(
    businessId: string,
    businessName: string
  ): Promise<{ json: string; filename: string; counts: Record<string, number> }> {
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
      StorageService.getCustomers(businessId),
      StorageService.getTransactions(businessId),
      StorageService.getProducts(businessId),
      StorageService.getSuppliers(businessId),
      StorageService.getPurchases(businessId),
      StorageService.getSupplierPayments(businessId),
      StorageService.getStockAdjustments(businessId),
      StorageService.getDailyExpenses(businessId),
      StorageService.getDailyCashClosings(businessId),
    ]);

    const payload: FullBackupPayload = {
      version: 1,
      exportedAt: new Date().toISOString(),
      businessId,
      businessName,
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
    };

    const safeName = (businessName || 'KhataBook').replace(/[^a-zA-Z0-9\u0900-\u097F_-]/g, '_');
    const dateStr = new Date().toISOString().split('T')[0];
    const filename = `KhataBook_Backup_${safeName}_${dateStr}.json`;

    return {
      json: JSON.stringify(payload, null, 2),
      filename,
      counts: {
        customers: customers.length,
        transactions: transactions.length,
        products: products.length,
        suppliers: suppliers.length,
        purchases: purchases.length,
        dailyClosings: dailyClosings.length,
      },
    };
  },

  async restoreFullBusinessBackup(
    jsonString: string,
    targetBusinessId: string
  ): Promise<{ success: boolean; error?: string; counts?: Record<string, number> }> {
    try {
      const parsed = JSON.parse(jsonString) as FullBackupPayload;
      if (!parsed || typeof parsed !== 'object' || !parsed.data) {
        return { success: false, error: 'अमान्य बैकअप फ़ाइल। कृपया सही Khata-Book JSON बैकअप चुनें।' };
      }

      const d = parsed.data;
      const customers = Array.isArray(d.customers) ? d.customers : [];
      const transactions = Array.isArray(d.transactions) ? d.transactions : [];
      const products = Array.isArray(d.products) ? d.products : [];
      const suppliers = Array.isArray(d.suppliers) ? d.suppliers : [];
      const purchases = Array.isArray(d.purchases) ? d.purchases : [];
      const supplierPayments = Array.isArray(d.supplierPayments) ? d.supplierPayments : [];
      const stockAdjustments = Array.isArray(d.stockAdjustments) ? d.stockAdjustments : [];
      const dailyExpenses = Array.isArray(d.dailyExpenses) ? d.dailyExpenses : [];
      const dailyClosings = Array.isArray(d.dailyClosings) ? d.dailyClosings : [];

      await Promise.all([
        StorageService.saveCustomers(targetBusinessId, customers),
        StorageService.saveTransactions(targetBusinessId, transactions),
        StorageService.saveProducts(targetBusinessId, products),
        StorageService.saveSuppliers(targetBusinessId, suppliers),
        StorageService.savePurchases(targetBusinessId, purchases),
        StorageService.saveSupplierPayments(targetBusinessId, supplierPayments),
        StorageService.saveStockAdjustments(targetBusinessId, stockAdjustments),
        StorageService.saveDailyExpenses(targetBusinessId, dailyExpenses),
        StorageService.saveDailyCashClosings(targetBusinessId, dailyClosings),
      ]);

      DataRepository.syncLocalDataToFirestore(targetBusinessId).catch(() => {});

      return {
        success: true,
        counts: {
          customers: customers.length,
          transactions: transactions.length,
          products: products.length,
          dailyClosings: dailyClosings.length,
        },
      };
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
