import AsyncStorage from '@react-native-async-storage/async-storage';
import { doc, getDoc, setDoc, serverTimestamp } from 'firebase/firestore';
import { db, isFirebaseConfigured } from './firebase';
import { BackupService } from './backup';

const APPS_SCRIPT_URL_KEY = '@khata_gas_backup_url';
const LAST_BACKUP_AT_KEY = '@khata_gas_last_backup_at';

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

  async listDriveBackups(): Promise<{ success: boolean; files?: DriveBackupFile[]; error?: string }> {
    try {
      const url = (await this.getScriptUrl()).trim();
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
