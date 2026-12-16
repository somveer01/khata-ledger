import React, { createContext, useContext, useState, useEffect, useRef, ReactNode } from 'react';
import { AppState, AppStateStatus, Platform } from 'react-native';
import { Business, SupportedLanguage, AppUser } from '../types';
import { StorageService } from '../services/storage';
import { DataRepository } from '../services/db';
import { isFirebaseConfigured, auth } from '../services/firebase';
import { onAuthStateChanged } from 'firebase/auth';
import { AuthService } from '../services/auth';
import { AuthModal } from '../components/AuthModal';
import { isSuperAdmin as checkIsSuperAdmin, getBusinessIdFromEmail } from '../utils/tenant';
import { GoogleDriveBackupService } from '../services/googleDriveBackup';

interface AppContextType {
  business: Business | null;
  language: SupportedLanguage;
  isFirebaseActive: boolean;
  hasFirebaseAuth: boolean;
  isSyncing: boolean;
  pendingSyncCount: number;
  syncStatus: { lastSyncAt?: string; lastAttemptAt?: string; lastError?: string } | null;

  // Authentication & Guest Mode
  user: AppUser | null;
  isGuest: boolean;
  isAuthenticated: boolean;
  login: (email: string, pass: string) => Promise<{ success: boolean; error?: string }>;
  register: (email: string, pass: string, name?: string) => Promise<{ success: boolean; error?: string }>;
  resetPassword: (email: string) => Promise<{ success: boolean; message?: string; error?: string }>;
  logout: () => Promise<void>;
  loginAsGuest: () => void;
  showAuthModal: (message?: string, onSuccess?: () => void) => void;
  hideAuthModal: () => void;
  guardAction: (action: () => void, promptMessage?: string) => void;

  // Super Admin Multi-Store Controls
  isSuperAdmin: boolean;
  availableBusinesses: Business[];
  switchBusiness: (business: Business) => Promise<void>;
  refreshAvailableBusinesses: () => Promise<void>;

  dataVersion: number;
  setLanguage: (lang: SupportedLanguage) => Promise<void>;
  updateBusiness: (business: Business) => Promise<void>;
  refreshAllData: () => Promise<void>;
  seedDemoData: () => Promise<void>;
  clearData: () => Promise<void>;

  // Left Navigation Drawer
  isDrawerOpen: boolean;
  openDrawer: () => void;
  closeDrawer: () => void;
}

const AppContext = createContext<AppContextType | undefined>(undefined);

export const AppProvider = ({ children }: { children: ReactNode }) => {
  const [dataVersion, setDataVersion] = useState<number>(0);
  const [business, setBusiness] = useState<Business | null>(null);
  const [language, setLang] = useState<SupportedLanguage>('hi'); // Default to Hindi as per rural retailer requirements
  const [isFirebaseActive] = useState<boolean>(isFirebaseConfigured());
  const [hasFirebaseAuth, setHasFirebaseAuth] = useState<boolean>(Boolean(auth?.currentUser?.email));
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [pendingSyncCount, setPendingSyncCount] = useState<number>(0);
  const [syncStatus, setSyncStatus] = useState<{ lastSyncAt?: string; lastAttemptAt?: string; lastError?: string } | null>(null);

  // Authentication States
  const [user, setUser] = useState<AppUser | null>(null);
  const [isGuest, setIsGuestState] = useState<boolean>(true);
  const [authModalVisible, setAuthModalVisible] = useState<boolean>(false);
  const [authPromptMessage, setAuthPromptMessage] = useState<string | undefined>(undefined);
  const [onAuthSuccessCallback, setOnAuthSuccessCallback] = useState<(() => void) | undefined>(undefined);

  // Left Navigation Drawer State
  const [isDrawerOpen, setIsDrawerOpen] = useState<boolean>(false);
  const openDrawer = () => setIsDrawerOpen(true);
  const closeDrawer = () => setIsDrawerOpen(false);

  // Super Admin Multi-Store States
  const [availableBusinesses, setAvailableBusinesses] = useState<Business[]>([]);
  const isSuperAdmin = checkIsSuperAdmin(user?.email);

  // Super Admin 24h Auto-Backup (runs after 12:30 AM IST, retries every 15 mins if failed)
  useEffect(() => {
    if (!isSuperAdmin) return;
    const bizId = business?.id;
    const initialTimer = setTimeout(() => {
      GoogleDriveBackupService.checkAndRunScheduledAutoBackup(bizId).catch(() => {});
    }, 5000);
    const interval = setInterval(() => {
      GoogleDriveBackupService.checkAndRunScheduledAutoBackup(bizId).catch(() => {});
    }, 15 * 60 * 1000);

    const sub = AppState.addEventListener('change', (nextState: AppStateStatus) => {
      if (nextState === 'active') {
        GoogleDriveBackupService.checkAndRunScheduledAutoBackup(bizId).catch(() => {});
      }
    });

    return () => {
      clearTimeout(initialTimer);
      clearInterval(interval);
      sub.remove();
    };
  }, [isSuperAdmin, business?.id]);

  // Silent Auto-Sync Watcher (on online event, AppState active, and every 5 minutes)
  const isSilentSyncRunningRef = useRef(false);
  useEffect(() => {
    const bizId = business?.id;
    if (!bizId || !user || isGuest || !isFirebaseConfigured()) return;

    const runSilentSync = async () => {
      if (isSilentSyncRunningRef.current) return;
      if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.onLine === false) {
        return;
      }
      // Pause background auto-sync for 10 minutes if Firestore quota is exhausted
      const existingStatus = await StorageService.getSyncStatus(bizId).catch(() => null);
      if (
        existingStatus?.lastError?.includes('Quota') &&
        existingStatus.lastAttemptAt &&
        Date.now() - new Date(existingStatus.lastAttemptAt).getTime() < 10 * 60 * 1000
      ) {
        return;
      }
      isSilentSyncRunningRef.current = true;
      try {
        const report = await DataRepository.syncLocalDataToFirestore(bizId);
        const latestStatus = await StorageService.getSyncStatus(bizId);
        setSyncStatus(latestStatus);
        if (report.syncedTxCount > 0) {
          setDataVersion((v) => v + 1);
        }
      } catch {
        // Silent background sync — retry on next trigger
      } finally {
        isSilentSyncRunningRef.current = false;
      }
    };

    // Run an initial silent sync shortly after startup/login so missed entries sync immediately
    const startupSyncTimer = setTimeout(runSilentSync, 3000);
    if (typeof (startupSyncTimer as any)?.unref === 'function') {
      (startupSyncTimer as any).unref();
    }

    const interval = setInterval(runSilentSync, 15 * 60 * 1000);
    if (typeof (interval as any)?.unref === 'function') {
      (interval as any).unref();
    }

    const appStateSub = AppState.addEventListener('change', (nextState: AppStateStatus) => {
      if (nextState === 'active') {
        runSilentSync();
      }
    });

    let hasWindowListener = false;
    const handleVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        runSilentSync();
      }
    };
    if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('online', runSilentSync);
      if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        document.addEventListener('visibilitychange', handleVisibility);
      }
      hasWindowListener = true;
    }

    return () => {
      clearTimeout(startupSyncTimer);
      clearInterval(interval);
      appStateSub.remove();
      if (hasWindowListener && typeof window !== 'undefined') {
        window.removeEventListener('online', runSilentSync);
        if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
          document.removeEventListener('visibilitychange', handleVisibility);
        }
      }
    };
  }, [business?.id, user, isGuest]);

  const refreshAvailableBusinesses = async () => {
    if (checkIsSuperAdmin(user?.email)) {
      const all = await DataRepository.getAllBusinesses();
      setAvailableBusinesses(all);
    } else {
      setAvailableBusinesses([]);
    }
  };

  const switchBusiness = async (targetBiz: Business) => {
    StorageService.clearMemoryCache();
    DataRepository.invalidateSyncCache(targetBiz.id);
    await StorageService.setCurrentBusiness(targetBiz);
    setBusiness(targetBiz);
    DataRepository.syncLocalDataToFirestore(targetBiz.id).catch(() => {});
    await refreshAllData();
  };

  const init = async () => {
    try {
      // 1. FAST PATH: Restore cached business and language instantly (0ms)
      const [savedLang, cachedCurBiz] = await Promise.all([
        StorageService.getLanguage(),
        StorageService.getCurrentBusiness(),
      ]);
      setLang(savedLang);
      if (cachedCurBiz) {
        setBusiness(cachedCurBiz);
      }

      // 2. Initialize auth state
      const authState = await AuthService.initAuth();
      setUser(authState.user);
      setIsGuestState(authState.isGuest);

      let currentBiz: Business | null = cachedCurBiz;
      if (authState.user && !authState.isGuest && authState.user.email) {
        currentBiz = await DataRepository.getOrCreateBusinessForUser(authState.user);
        if (checkIsSuperAdmin(authState.user.email)) {
          DataRepository.getAllBusinesses().then(setAvailableBusinesses).catch(() => {});
        }
      } else if (!cachedCurBiz) {
        // Guest mode fallback
        currentBiz = await StorageService.getBusiness('biz_guest');
        if (!currentBiz) {
          currentBiz = {
            id: 'biz_guest',
            name: 'खाता बुक (Guest Store)',
            ownerName: 'दुकानदार',
            phone: '',
            currency: 'INR',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          };
          await StorageService.saveBusiness(currentBiz);
        }
      }

      if (currentBiz) {
        setBusiness(currentBiz);
        await StorageService.setCurrentBusiness(currentBiz);
        DataRepository.syncLocalDataToFirestore(currentBiz.id).catch(() => {});
        StorageService.getPendingSyncCount(currentBiz.id).then(setPendingSyncCount).catch(() => {});
      }
    } catch (err) {
      console.error('AppProvider init error:', err);
    }
  };

  useEffect(() => {
    init();
  }, []);

  const changeLanguage = async (newLang: SupportedLanguage) => {
    setLang(newLang);
    await StorageService.setLanguage(newLang);
  };

  const updateBusiness = async (newBiz: Business) => {
    setBusiness(newBiz);
    await DataRepository.saveBusiness(newBiz);
  };

  const refreshAllData = async () => {
    setDataVersion((v) => v + 1);
    if (business) {
      const [count, latestStatus] = await Promise.all([
        StorageService.getPendingSyncCount(business.id),
        StorageService.getSyncStatus(business.id),
      ]);
      setPendingSyncCount(count);
      setSyncStatus(latestStatus);
    }
  };

  useEffect(() => {
    if (!isFirebaseConfigured() || !auth) return;
    const unsub = onAuthStateChanged(auth, (fbUser) => {
      setHasFirebaseAuth(Boolean(fbUser?.email));
    });
    return () => unsub();
  }, []);

  useEffect(() => {
    if (!business?.id) {
      setSyncStatus(null);
      setPendingSyncCount(0);
      return;
    }
    StorageService.getSyncStatus(business.id).then(setSyncStatus).catch(() => {});
    StorageService.getPendingSyncCount(business.id).then(setPendingSyncCount).catch(() => {});
  }, [business?.id, dataVersion]);

  const seedDemoData = async () => {
    if (business) {
      setIsSyncing(true);
      await DataRepository.seedDemoData(business.id);
      await refreshAllData();
      setIsSyncing(false);
    }
  };

  const clearData = async () => {
    if (!business) return;
    if (!user?.email) {
      throw new Error(language === 'hi' ? 'कृपया पहले लॉगिन करें।' : 'Please log in first.');
    }
    const ownBizId = getBusinessIdFromEmail(user.email);
    if (business.id !== ownBizId) {
      throw new Error(
        language === 'hi'
          ? 'सुरक्षा प्रतिबंध: आप केवल अपने ही स्टोर का डेटा मिटा सकते हैं! अन्य यूज़र का डेटा सुरक्षित है।'
          : 'Security restriction: You can only clear data for your own store!'
      );
    }
    setIsSyncing(true);
    await DataRepository.clearAllData(business.id, user.email);
    await refreshAllData();
    setIsSyncing(false);
  };

  // Auth Operations with Tenant Scoping
  const login = async (email: string, pass: string) => {
    const res = await AuthService.login(email, pass);
    if (res.success && res.user) {
      StorageService.clearMemoryCache();
      setUser(res.user);
      setIsGuestState(false);
      const userBiz = await DataRepository.getOrCreateBusinessForUser(res.user);
      setBusiness(userBiz);
      await StorageService.setCurrentBusiness(userBiz);
      if (checkIsSuperAdmin(res.user.email)) {
        DataRepository.getAllBusinesses().then(setAvailableBusinesses).catch(() => {});
      } else {
        setAvailableBusinesses([]);
      }
      DataRepository.syncLocalDataToFirestore(userBiz.id).catch(() => {});
      await refreshAllData();
    }
    return res;
  };

  const register = async (email: string, pass: string, name?: string) => {
    const res = await AuthService.register(email, pass, name);
    if (res.success && res.user) {
      StorageService.clearMemoryCache();
      setUser(res.user);
      setIsGuestState(false);
      const userBiz = await DataRepository.getOrCreateBusinessForUser(res.user);
      setBusiness(userBiz);
      await StorageService.setCurrentBusiness(userBiz);
      if (checkIsSuperAdmin(res.user.email)) {
        DataRepository.getAllBusinesses().then(setAvailableBusinesses).catch(() => {});
      } else {
        setAvailableBusinesses([]);
      }
      DataRepository.syncLocalDataToFirestore(userBiz.id).catch(() => {});
      await refreshAllData();
    }
    return res;
  };

  const resetPassword = async (email: string) => {
    return await AuthService.resetPassword(email);
  };

  const logout = async () => {
    await AuthService.logout();
    StorageService.clearMemoryCache();
    setUser(null);
    setIsGuestState(true);
    setAvailableBusinesses([]);
    let guestBiz = await StorageService.getBusiness('biz_guest');
    if (!guestBiz) {
      guestBiz = {
        id: 'biz_guest',
        name: 'खाता बुक (Guest Store)',
        ownerName: 'दुकानदार',
        phone: '',
        currency: 'INR',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await StorageService.saveBusiness(guestBiz);
    } else {
      await StorageService.setCurrentBusiness(guestBiz);
    }
    setBusiness(guestBiz);
    await refreshAllData();
  };

  const loginAsGuest = async () => {
    await AuthService.loginAsGuest();
    StorageService.clearMemoryCache();
    setUser(null);
    setIsGuestState(true);
    setAvailableBusinesses([]);
    let guestBiz = await StorageService.getBusiness('biz_guest');
    if (!guestBiz) {
      guestBiz = {
        id: 'biz_guest',
        name: 'खाता बुक (Guest Store)',
        ownerName: 'दुकानदार',
        phone: '',
        currency: 'INR',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      await StorageService.saveBusiness(guestBiz);
    } else {
      await StorageService.setCurrentBusiness(guestBiz);
    }
    setBusiness(guestBiz);
    await refreshAllData();
  };

  const showAuthModal = (message?: string, onSuccess?: () => void) => {
    setAuthPromptMessage(message);
    setOnAuthSuccessCallback(() => onSuccess);
    setAuthModalVisible(true);
  };

  const hideAuthModal = () => {
    setAuthModalVisible(false);
    setAuthPromptMessage(undefined);
    setOnAuthSuccessCallback(undefined);
  };

  const hasVerifiedEmail = !!(user?.email && user.email.trim()) && !isGuest;
  const canPerformWrites = hasVerifiedEmail && hasFirebaseAuth;

  const guardAction = (action: () => void, promptMessage?: string) => {
    if (canPerformWrites) {
      action();
    } else {
      const defaultMsg = !hasVerifiedEmail
        ? (language === 'hi'
            ? 'बिना ईमेल आईडी लॉगिन के कोई भी एंट्री नहीं होगी। कृपया ईमेल से लॉगिन करें।'
            : 'Email login is required to add or edit entries. Please login with your email.')
        : (language === 'hi'
            ? 'Firebase लॉगिन सेशन सक्रिय नहीं है (Auth Null)। एंट्री करने के लिए कृपया दोबारा ईमेल-पासवर्ड से लॉगिन करें।'
            : 'Firebase login session expired. Please login again with email & password.');
      showAuthModal(promptMessage || defaultMsg, action);
    }
  };

  return (
    <AppContext.Provider
      value={{
        business,
        language,
        isFirebaseActive,
        hasFirebaseAuth,
        isSyncing,
        pendingSyncCount,
        syncStatus,
        user,
        isGuest,
        isAuthenticated: canPerformWrites,
        login,
        register,
        resetPassword,
        logout,
        loginAsGuest,
        showAuthModal,
        hideAuthModal,
        guardAction,
        isSuperAdmin,
        availableBusinesses,
        switchBusiness,
        refreshAvailableBusinesses,
        dataVersion,
        setLanguage: changeLanguage,
        updateBusiness,
        refreshAllData,
        seedDemoData,
        clearData,
        isDrawerOpen,
        openDrawer,
        closeDrawer,
      }}
    >
      {children}
      <AuthModal
        visible={authModalVisible}
        onClose={hideAuthModal}
        onSuccess={onAuthSuccessCallback}
        customMessage={authPromptMessage}
      />
    </AppContext.Provider>
  );
};

export const useApp = (): AppContextType => {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used within an AppProvider');
  }
  return context;
};

