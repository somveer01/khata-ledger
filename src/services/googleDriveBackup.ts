import AsyncStorage from '@react-native-async-storage/async-storage';
import { doc, getDoc, setDoc, serverTimestamp } from 'firebase/firestore';
import { db, isFirebaseConfigured } from './firebase';
import { BackupService } from './backup';
import { DataRepository } from './db';
import { Business } from '../types';
import { getISTNowInfo } from '../utils/date';

const APPS_SCRIPT_URL_KEY = '@khata_gas_backup_url';
const LAST_BACKUP_AT_KEY = '@khata_gas_last_backup_at';
const AUTO_BACKUP_DONE_DATE_KEY = '@khata_gas_auto_backup_done_date';

let isAutoBackupRunning = false;

export interface DriveBackupFile {
  id: string;
  name: string;
  createdTime: string;
  size?: string;
}

export const GoogleDriveBackupService = {
  async getScriptUrl(businessId?: string): Promise<string> {
    try {
      const local = await AsyncStorage.getItem(APPS_SCRIPT_URL_KEY);
      if (local) return local;

      if (isFirebaseConfigured() && db) {
        if (businessId) {
          const bizSnap = await getDoc(doc(db, 'businesses', businessId));
          if (bizSnap.exists() && bizSnap.data()?.appsScriptBackupUrl) {
            const url = String(bizSnap.data().appsScriptBackupUrl);
            await AsyncStorage.setItem(APPS_SCRIPT_URL_KEY, url);
            return url;
          }
        }
        const snap = await getDoc(doc(db, 'app_settings', 'super_admin_backup'));
        if (snap.exists() && snap.data()?.appsScriptUrl) {
          const url = String(snap.data().appsScriptUrl);
          await AsyncStorage.setItem(APPS_SCRIPT_URL_KEY, url);
          return url;
        }
      }
      return '';
    } catch {
      return '';
    }
  },

  async saveScriptUrl(url: string, businessId?: string): Promise<void> {
    const clean = url.trim();
    await AsyncStorage.setItem(APPS_SCRIPT_URL_KEY, clean);
    if (isFirebaseConfigured() && db) {
      if (businessId) {
        await setDoc(
          doc(db, 'businesses', businessId),
          { appsScriptBackupUrl: clean, updatedAt: serverTimestamp() },
          { merge: true }
        ).catch((err) => console.warn('Firestore saveScriptUrl (business) error:', err));
      }
      setDoc(
        doc(db, 'app_settings', 'super_admin_backup'),
        { appsScriptUrl: clean, updatedAt: serverTimestamp() },
        { merge: true }
      ).catch((err) => console.warn('Firestore saveScriptUrl error:', err));
    }
  },

  async getLastBackupTime(): Promise<string | null> {
    return AsyncStorage.getItem(LAST_BACKUP_AT_KEY);
  },

  async getAutoBackupDoneDate(): Promise<string | null> {
    return AsyncStorage.getItem(AUTO_BACKUP_DONE_DATE_KEY);
  },

  /**
   * Runs once per 24 hours after 12:30 AM IST.
   * If any shop fails to upload (network/offline), it does NOT mark the day done
   * so the next retry (15-min interval or app resume) will try again until all shops succeed.
   */
  async checkAndRunScheduledAutoBackup(businessId?: string): Promise<void> {
    if (isAutoBackupRunning) return;
    try {
      const url = (await this.getScriptUrl(businessId)).trim();
      if (!url || !url.startsWith('https://script.google.com/')) return;

      const ist = getISTNowInfo();
      if (!ist.isPast1230AM) return;

      const doneDate = await AsyncStorage.getItem(AUTO_BACKUP_DONE_DATE_KEY);
      if (doneDate === ist.dateStr) return;

      isAutoBackupRunning = true;
      const res = await this.uploadAllShopsIndividuallyToDrive(businessId);
      if (res.totalShops > 0 && res.failCount === 0) {
        await AsyncStorage.setItem(AUTO_BACKUP_DONE_DATE_KEY, ist.dateStr);
      }
    } catch (err) {
      console.warn('Scheduled auto backup error (will retry):', err);
    } finally {
      isAutoBackupRunning = false;
    }
  },

  async testConnection(urlOverride?: string): Promise<{ success: boolean; message: string }> {
    try {
      const url = (urlOverride ?? (await this.getScriptUrl())).trim();
      if (!url || !url.startsWith('https://script.google.com/')) {
        return { success: false, message: 'कृपया सही Google Apps Script URL (https://script.google.com/macros/...) डालें।' };
      }

      const sep = url.includes('?') ? '&' : '?';
      const res = await fetch(`${url}${sep}action=list`, {
        method: 'GET',
        redirect: 'follow',
      });
      if (!res.ok) {
        return { success: false, message: `कनेक्शन विफल (HTTP ${res.status})` };
      }
      const data = await res.json().catch(() => null);
      if (data && (data.status === 'ok' || data.success || Array.isArray(data.files))) {
        return { success: true, message: 'Google Drive Apps Script सफलतापूर्वक कनेक्टेड है!' };
      }
      return { success: true, message: 'Google Drive स्क्रिप्ट से संपर्क हो गया है।' };
    } catch (err: any) {
      const msg = err?.message || '';
      if (msg.toLowerCase().includes('failed to fetch')) {
        return {
          success: false,
          message:
            'कनेक्शन ब्लॉक हुआ (Failed to fetch)। कृपया Google Apps Script में Deploy → Manage deployments → "Who has access" को "Anyone" सेट करके नया वर्ज़न Deploy करें।',
        };
      }
      return { success: false, message: msg || 'कनेक्शन टेस्ट विफल रहा।' };
    }
  },

  async uploadSingleShopBackupToDrive(
    biz: Business,
    urlOverride?: string
  ): Promise<{
    success: boolean;
    fileName?: string;
    counts?: { shops: number; customers: number; transactions: number; dailyClosings: number };
    error?: string;
  }> {
    try {
      const url = (urlOverride ?? (await this.getScriptUrl(biz.id))).trim();
      if (!url || !url.startsWith('https://script.google.com/')) {
        return { success: false, error: 'कृपया पहले Google Apps Script URL डालकर सेव करें।' };
      }

      const { json, counts } = await BackupService.exportSingleShopBackup(biz);
      const now = new Date();
      const stamp = `${now.toISOString().split('T')[0]}_${String(now.getHours()).padStart(2, '0')}-${String(
        now.getMinutes()
      ).padStart(2, '0')}`;
      const safeName = (biz.name || 'Shop').replace(/[^a-zA-Z0-9\u0900-\u097F_-]/g, '_');
      const parsedPayload = JSON.parse(json);
      const loginEmail = parsedPayload.ownerEmail || (biz as any).ownerEmail || biz.id;
      const emailTag = String(loginEmail).replace(/[^a-zA-Z0-9._-]/g, '_');
      const fileName = `KhataBook_${safeName}_${emailTag}_${stamp}.json`;

      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'text/plain;charset=utf-8',
        },
        body: JSON.stringify({
          action: 'backup',
          fileName,
          content: json,
          data: JSON.parse(json),
        }),
      });

      if (!res.ok) {
        return { success: false, error: `अपलोड विफल (HTTP ${res.status})` };
      }

      await AsyncStorage.setItem(LAST_BACKUP_AT_KEY, now.toISOString());
      return { success: true, fileName, counts };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Google Drive बैकअप विफल रहा।' };
    }
  },

  async uploadAllShopsIndividuallyToDrive(currentBusinessId?: string): Promise<{
    success: boolean;
    totalShops: number;
    successCount: number;
    failCount: number;
    results: Array<{
      shopId: string;
      shopName: string;
      email?: string;
      success: boolean;
      fileName?: string;
      customers: number;
      transactions: number;
      error?: string;
    }>;
    error?: string;
  }> {
    try {
      const url = (await this.getScriptUrl(currentBusinessId)).trim();
      if (!url || !url.startsWith('https://script.google.com/')) {
        return {
          success: false,
          totalShops: 0,
          successCount: 0,
          failCount: 0,
          results: [],
          error: 'कृपया पहले Google Apps Script URL डालकर सेव करें।',
        };
      }

      const allBusinesses = await DataRepository.getAllBusinesses();
      const results: Array<{
        shopId: string;
        shopName: string;
        email?: string;
        success: boolean;
        fileName?: string;
        customers: number;
        transactions: number;
        error?: string;
      }> = [];

      let successCount = 0;
      let failCount = 0;

      for (const biz of allBusinesses) {
        const res = await this.uploadSingleShopBackupToDrive(biz, url);
        if (res.success && res.counts) {
          successCount++;
          results.push({
            shopId: biz.id,
            shopName: biz.name,
            email: (biz as any).ownerEmail || biz.id,
            success: true,
            fileName: res.fileName,
            customers: res.counts.customers,
            transactions: res.counts.transactions,
          });
        } else {
          failCount++;
          results.push({
            shopId: biz.id,
            shopName: biz.name,
            email: (biz as any).ownerEmail || biz.id,
            success: false,
            customers: 0,
            transactions: 0,
            error: res.error || 'अपलोड विफल',
          });
        }
      }

      if (allBusinesses.length > 0 && failCount === 0) {
        const ist = getISTNowInfo();
        if (ist.isPast1230AM) {
          await AsyncStorage.setItem(AUTO_BACKUP_DONE_DATE_KEY, ist.dateStr);
        }
      }

      return {
        success: successCount > 0,
        totalShops: allBusinesses.length,
        successCount,
        failCount,
        results,
      };
    } catch (err: any) {
      return {
        success: false,
        totalShops: 0,
        successCount: 0,
        failCount: 0,
        results: [],
        error: err?.message || 'सभी शॉप का बैकअप विफल रहा।',
      };
    }
  },

  async fetchDriveBackupContent(fileId: string, businessId?: string): Promise<{
    success: boolean;
    jsonText?: string;
    shopsInFile?: Array<{ id: string; name: string; email?: string; customers: number; transactions: number }>;
    isMaster?: boolean;
    error?: string;
  }> {
    try {
      const url = (await this.getScriptUrl(businessId)).trim();
      if (!url || !url.startsWith('https://script.google.com/')) {
        return { success: false, error: 'Google Apps Script URL नहीं मिला।' };
      }

      const sep = url.includes('?') ? '&' : '?';
      const res = await fetch(`${url}${sep}action=restore&fileId=${encodeURIComponent(fileId)}`);
      if (!res.ok) {
        return { success: false, error: `फ़ाइल डाउनलोड विफल (HTTP ${res.status})` };
      }

      const rawText = await res.text();
      let jsonText = rawText;
      try {
        const parsed = JSON.parse(rawText);
        if (parsed && parsed.content && typeof parsed.content === 'string') {
          jsonText = parsed.content;
        } else if (parsed && parsed.data && (parsed.data.version || parsed.data.shops)) {
          jsonText = JSON.stringify(parsed.data);
        }
      } catch {
        // rawText itself is JSON
      }

      const parsedBackup = JSON.parse(jsonText);
      const shopsInFile: Array<{ id: string; name: string; email?: string; customers: number; transactions: number }> = [];
      let isMaster = false;

      if (parsedBackup.version === 2 && Array.isArray(parsedBackup.shops)) {
        isMaster = true;
        for (const s of parsedBackup.shops) {
          if (s?.business?.id) {
            shopsInFile.push({
              id: s.business.id,
              name: s.business.name || s.business.id,
              email: s.business.ownerEmail || s.business.id,
              customers: Array.isArray(s.data?.customers) ? s.data.customers.length : 0,
              transactions: Array.isArray(s.data?.transactions) ? s.data.transactions.length : 0,
            });
          }
        }
      } else if (parsedBackup.businessId && parsedBackup.data) {
        shopsInFile.push({
          id: parsedBackup.businessId,
          name: parsedBackup.businessName || parsedBackup.businessId,
          email: parsedBackup.ownerEmail || parsedBackup.businessId,
          customers: Array.isArray(parsedBackup.data.customers) ? parsedBackup.data.customers.length : 0,
          transactions: Array.isArray(parsedBackup.data.transactions) ? parsedBackup.data.transactions.length : 0,
        });
      }

      return { success: true, jsonText, shopsInFile, isMaster };
    } catch (err: any) {
      return { success: false, error: err?.message || 'फ़ाइल पढ़ने में त्रुटि हुई।' };
    }
  },

  async uploadMasterBackupToDrive(): Promise<{
    success: boolean;
    fileName?: string;
    counts?: { shops: number; customers: number; transactions: number; dailyClosings: number };
    error?: string;
  }> {
    try {
      const url = (await this.getScriptUrl()).trim();
      if (!url || !url.startsWith('https://script.google.com/')) {
        return { success: false, error: 'कृपया पहले Google Apps Script URL डालकर सेव करें।' };
      }

      const { json, counts } = await BackupService.exportAllShopsMasterBackup();
      const now = new Date();
      const stamp = `${now.toISOString().split('T')[0]}_${String(now.getHours()).padStart(2, '0')}-${String(
        now.getMinutes()
      ).padStart(2, '0')}`;
      const fileName = `KhataBook_MASTER_BACKUP_${stamp}.json`;

      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'text/plain;charset=utf-8',
        },
        body: JSON.stringify({
          action: 'backup',
          fileName,
          content: json,
          data: JSON.parse(json),
        }),
      });

      if (!res.ok) {
        return { success: false, error: `अपलोड विफल (HTTP ${res.status})` };
      }

      await AsyncStorage.setItem(LAST_BACKUP_AT_KEY, now.toISOString());
      return { success: true, fileName, counts };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Google Drive बैकअप विफल रहा।' };
    }
  },

  async listDriveBackups(businessId?: string): Promise<{ success: boolean; files?: DriveBackupFile[]; error?: string }> {
    try {
      const url = (await this.getScriptUrl(businessId)).trim();
      if (!url || !url.startsWith('https://script.google.com/')) {
        return { success: false, error: 'कृपया पहले Google Apps Script URL डालकर सेव करें।' };
      }

      const sep = url.includes('?') ? '&' : '?';
      const res = await fetch(`${url}${sep}action=list`, {
        method: 'GET',
        redirect: 'follow',
      });
      if (!res.ok) {
        return { success: false, error: `बैकअप सूची लाने में त्रुटि (HTTP ${res.status})` };
      }

      const data = await res.json();
      const files: DriveBackupFile[] = Array.isArray(data)
        ? data
        : Array.isArray(data.files)
        ? data.files
        : [];
      return { success: true, files };
    } catch (err: any) {
      return { success: false, error: err?.message || 'बैकअप सूची लोड नहीं हो सकी।' };
    }
  },

  async restoreFromDriveFile(fileId: string): Promise<{
    success: boolean;
    counts?: { shops: number; customers: number; transactions: number; dailyClosings: number };
    error?: string;
  }> {
    try {
      const url = (await this.getScriptUrl()).trim();
      if (!url || !url.startsWith('https://script.google.com/')) {
        return { success: false, error: 'Google Apps Script URL नहीं मिला।' };
      }

      const sep = url.includes('?') ? '&' : '?';
      const res = await fetch(`${url}${sep}action=restore&fileId=${encodeURIComponent(fileId)}`);
      if (!res.ok) {
        return { success: false, error: `फ़ाइल डाउनलोड विफल (HTTP ${res.status})` };
      }

      const rawText = await res.text();
      let jsonToRestore = rawText;
      try {
        const parsed = JSON.parse(rawText);
        if (parsed && parsed.content && typeof parsed.content === 'string') {
          jsonToRestore = parsed.content;
        } else if (parsed && parsed.data && (parsed.data.version || parsed.data.shops)) {
          jsonToRestore = JSON.stringify(parsed.data);
        }
      } catch {
        // rawText itself is JSON
      }

      return await BackupService.restoreAllShopsMasterBackup(jsonToRestore);
    } catch (err: any) {
      return { success: false, error: err?.message || 'रिस्टोर करने में त्रुटि हुई।' };
    }
  },
};
