import AsyncStorage from '@react-native-async-storage/async-storage';
import { GoogleAuthProvider, signInWithPopup } from 'firebase/auth';
import { auth } from './firebase';
import { BackupService } from './backup';

const DRIVE_TOKEN_KEY = '@khata_gdrive_access_token';
const DRIVE_TOKEN_EXPIRY_KEY = '@khata_gdrive_token_expiry';
const DRIVE_AUTO_BACKUP_KEY = '@khata_gdrive_auto_backup';
const DRIVE_LAST_BACKUP_KEY = '@khata_gdrive_last_backup_at';
const DRIVE_FOLDER_NAME = 'KhataBook_Backups';

export interface DriveBackupFile {
  id: string;
  name: string;
  createdTime: string;
  size?: string;
}

export const GoogleDriveBackupService = {
  async getStoredToken(): Promise<string | null> {
    try {
      const token = await AsyncStorage.getItem(DRIVE_TOKEN_KEY);
      const expiryStr = await AsyncStorage.getItem(DRIVE_TOKEN_EXPIRY_KEY);
      if (!token || !expiryStr) return null;
      if (Date.now() > Number(expiryStr)) {
        return null;
      }
      return token;
    } catch {
      return null;
    }
  },

  async connectGoogleDrive(): Promise<{ success: boolean; token?: string; error?: string }> {
    try {
      if (!auth) {
        return { success: false, error: 'Firebase Auth कॉन्फ़िगर नहीं है।' };
      }
      const provider = new GoogleAuthProvider();
      provider.addScope('https://www.googleapis.com/auth/drive.file');
      provider.setCustomParameters({ prompt: 'consent' });

      const result = await signInWithPopup(auth, provider);
      const credential = GoogleAuthProvider.credentialFromResult(result);
      const accessToken = credential?.accessToken;

      if (!accessToken) {
        return { success: false, error: 'Google Drive एक्सेस टोकन प्राप्त नहीं हो सका।' };
      }

      const expiry = Date.now() + 55 * 60 * 1000; // ~55 mins
      await AsyncStorage.setItem(DRIVE_TOKEN_KEY, accessToken);
      await AsyncStorage.setItem(DRIVE_TOKEN_EXPIRY_KEY, String(expiry));

      return { success: true, token: accessToken };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Google Drive से कनेक्ट करने में त्रुटि हुई।' };
    }
  },

  async disconnectGoogleDrive(): Promise<void> {
    await AsyncStorage.removeItem(DRIVE_TOKEN_KEY);
    await AsyncStorage.removeItem(DRIVE_TOKEN_EXPIRY_KEY);
  },

  async isAutoBackupEnabled(): Promise<boolean> {
    const val = await AsyncStorage.getItem(DRIVE_AUTO_BACKUP_KEY);
    return val === 'true';
  },

  async setAutoBackupEnabled(enabled: boolean): Promise<void> {
    await AsyncStorage.setItem(DRIVE_AUTO_BACKUP_KEY, enabled ? 'true' : 'false');
  },

  async getLastBackupTime(): Promise<string | null> {
    return AsyncStorage.getItem(DRIVE_LAST_BACKUP_KEY);
  },

  async getOrCreateBackupFolder(token: string): Promise<string> {
    const q = encodeURIComponent(
      `name='${DRIVE_FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`
    );
    const searchRes = await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!searchRes.ok) {
      throw new Error('Google Drive फ़ोल्डर खोजने में त्रुटि हुई। कृपया दोबारा कनेक्ट करें।');
    }
    const searchData = await searchRes.json();
    if (searchData.files && searchData.files.length > 0) {
      return searchData.files[0].id;
    }

    const createRes = await fetch('https://www.googleapis.com/drive/v3/files', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: DRIVE_FOLDER_NAME,
        mimeType: 'application/vnd.google-apps.folder',
      }),
    });
    if (!createRes.ok) {
      throw new Error('Google Drive में बैकअप फ़ोल्डर बनाने में त्रुटि हुई।');
    }
    const created = await createRes.json();
    return created.id;
  },

  async uploadMasterBackupToDrive(): Promise<{
    success: boolean;
    fileName?: string;
    counts?: { shops: number; customers: number; transactions: number; dailyClosings: number };
    error?: string;
  }> {
    try {
      let token = await this.getStoredToken();
      if (!token) {
        const conn = await this.connectGoogleDrive();
        if (!conn.success || !conn.token) {
          return { success: false, error: conn.error || 'Google Drive कनेक्ट नहीं है।' };
        }
        token = conn.token;
      }

      const folderId = await this.getOrCreateBackupFolder(token);
      const { json, counts } = await BackupService.exportAllShopsMasterBackup();

      const now = new Date();
      const stamp = `${now.toISOString().split('T')[0]}_${String(now.getHours()).padStart(2, '0')}-${String(
        now.getMinutes()
      ).padStart(2, '0')}`;
      const fileName = `KhataBook_MASTER_BACKUP_${stamp}.json`;

      const metadata = {
        name: fileName,
        parents: [folderId],
        mimeType: 'application/json',
      };

      const boundary = '-------314159265358979323846';
      const delimiter = `\r\n--${boundary}\r\n`;
      const closeDelim = `\r\n--${boundary}--`;

      const multipartBody =
        delimiter +
        'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
        JSON.stringify(metadata) +
        delimiter +
        'Content-Type: application/json\r\n\r\n' +
        json +
        closeDelim;

      const uploadRes = await fetch(
        'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': `multipart/related; boundary="${boundary}"`,
          },
          body: multipartBody,
        }
      );

      if (!uploadRes.ok) {
        const errText = await uploadRes.text();
        return { success: false, error: `Google Drive अपलोड विफल: ${errText}` };
      }

      await AsyncStorage.setItem(DRIVE_LAST_BACKUP_KEY, now.toISOString());
      return { success: true, fileName, counts };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Google Drive बैकअप विफल रहा।' };
    }
  },

  async listDriveBackups(): Promise<{ success: boolean; files?: DriveBackupFile[]; error?: string }> {
    try {
      let token = await this.getStoredToken();
      if (!token) {
        const conn = await this.connectGoogleDrive();
        if (!conn.success || !conn.token) {
          return { success: false, error: conn.error || 'Google Drive कनेक्ट नहीं है।' };
        }
        token = conn.token;
      }

      const folderId = await this.getOrCreateBackupFolder(token);
      const q = encodeURIComponent(`'${folderId}' in parents and trashed=false and mimeType='application/json'`);
      const res = await fetch(
        `https://www.googleapis.com/drive/v3/files?q=${q}&orderBy=createdTime desc&fields=files(id,name,createdTime,size)`,
        {
          headers: { Authorization: `Bearer ${token}` },
        }
      );

      if (!res.ok) {
        return { success: false, error: 'Google Drive से बैकअप सूची लाने में त्रुटि हुई।' };
      }
      const data = await res.json();
      return { success: true, files: data.files || [] };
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
      let token = await this.getStoredToken();
      if (!token) {
        const conn = await this.connectGoogleDrive();
        if (!conn.success || !conn.token) {
          return { success: false, error: conn.error || 'Google Drive कनेक्ट नहीं है।' };
        }
        token = conn.token;
      }

      const res = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`, {
        headers: { Authorization: `Bearer ${token}` },
      });

      if (!res.ok) {
        return { success: false, error: 'Google Drive से फ़ाइल डाउनलोड करने में त्रुटि हुई।' };
      }

      const jsonText = await res.text();
      return await BackupService.restoreAllShopsMasterBackup(jsonText);
    } catch (err: any) {
      return { success: false, error: err?.message || 'रिस्टोर करने में त्रुटि हुई।' };
    }
  },
};
