import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Alert,
  Platform,
  Switch,
  Linking,
  Modal,
  TextInput,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { Header } from '../../components/Header';
import { Card } from '../../components/Card';
import { Input } from '../../components/Input';
import { Button } from '../../components/Button';
import { Badge } from '../../components/Badge';
import { Colors, Spacing, Typography, BorderRadius } from '../../constants/theme';
import { useApp } from '../../context/AppContext';
import { useSecurity } from '../../context/SecurityContext';
import { t } from '../../i18n';
import { Business, SupportedLanguage } from '../../types';
import { Ionicons } from '@expo/vector-icons';
import { confirmAction, showAlert } from '../../utils/dialog';
import { StoreSwitcherModal } from '../../components/StoreSwitcherModal';
import { MpinSetupModal } from '../../components/MpinSetupModal';
import { getBusinessIdFromEmail } from '../../utils/tenant';
import { BackupService } from '../../services/backup';

let deferredInstallPrompt: any = null;

if (Platform.OS === 'web' && typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e: any) => {
    e.preventDefault();
    deferredInstallPrompt = e;
  });
}

export const SettingsScreen: React.FC = () => {
  const navigation = useNavigation<any>();
  const {
    business,
    language,
    setLanguage,
    updateBusiness,
    isFirebaseActive,
    seedDemoData,
    clearData,
    user,
    isGuest,
    isAuthenticated,
    showAuthModal,
    logout,
    resetPassword,
    isSuperAdmin,
    availableBusinesses,
  } = useApp();

  const {
    isMpinEnabled,
    autoLockTimeout,
    updateAutoLockTimeout,
    lockApp,
  } = useSecurity();

  const [storeModalVisible, setStoreModalVisible] = useState(false);
  const [mpinModalVisible, setMpinModalVisible] = useState(false);
  const [mpinModalMode, setMpinModalMode] = useState<'setup' | 'change' | 'disable'>('setup');
  const [name, setName] = useState(business?.name || '');
  const [ownerName, setOwnerName] = useState(business?.ownerName || '');
  const [phone, setPhone] = useState(business?.phone || '');
  const [address, setAddress] = useState(business?.address || '');
  const [upiId, setUpiId] = useState(business?.upiId || '');
  const [saving, setSaving] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [isInstalled, setIsInstalled] = useState(false);

  // Backup, Restore & Google Drive (Super Admin) + CSV Export
  const [gDriveLink, setGDriveLink] = useState('');
  const [savingGDrive, setSavingGDrive] = useState(false);
  const [backupLoading, setBackupLoading] = useState(false);
  const [restoreModalVisible, setRestoreModalVisible] = useState(false);
  const [restoreJsonText, setRestoreJsonText] = useState('');

  useEffect(() => {
    if (business?.id && isSuperAdmin) {
      BackupService.getGoogleDriveLink(business.id).then((link) => {
        if (link) setGDriveLink(link);
      });
    }
  }, [business?.id, isSuperAdmin]);

  useEffect(() => {
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      const isStandalone =
        window.matchMedia('(display-mode: standalone)').matches ||
        (window.navigator as any).standalone === true;
      setIsInstalled(isStandalone);
    }
  }, []);

  useEffect(() => {
    if (business) {
      setName(business.name || '');
      setOwnerName(business.ownerName || '');
      setPhone(business.phone || '');
      setAddress(business.address || '');
      setUpiId(business.upiId || '');
    }
  }, [business]);

  const handleLanguageChange = async (newLang: SupportedLanguage) => {
    await setLanguage(newLang);
  };

  const handleSaveGDriveLink = async () => {
    if (!business || !isSuperAdmin) return;
    setSavingGDrive(true);
    try {
      await BackupService.saveGoogleDriveLink(business.id, gDriveLink);
      showAlert('सफल', 'Google Drive बैकअप लिंक सुरक्षित हो गया!', undefined, 'success');
    } catch (err: any) {
      showAlert('त्रुटि', err?.message || 'लिंक सेव करने में त्रुटि', undefined, 'danger');
    } finally {
      setSavingGDrive(false);
    }
  };

  const handleOpenGDriveLink = async () => {
    const url = gDriveLink.trim();
    if (!url) {
      showAlert('लिंक खाली है', 'कृपया पहले Google Drive फ़ोल्डर का लिंक डालकर सेव करें।', undefined, 'info');
      return;
    }
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      window.open(url, '_blank');
    } else {
      await Linking.openURL(url);
    }
  };

  const handleExportJsonBackup = async () => {
    if (!business || !isSuperAdmin) return;
    setBackupLoading(true);
    try {
      const { json, filename, counts } = await BackupService.exportFullBusinessBackup(business.id, business.name);
      await BackupService.downloadOrShareFile(json, filename, 'application/json');
      showAlert(
        'बैकअप तैयार है',
        `फ़ाइल: ${filename}\nग्राहक: ${counts.customers} • लेन-देन: ${counts.transactions} • प्रोडक्ट: ${counts.products} • गल्ला क्लोज़िंग: ${counts.dailyClosings}`,
        undefined,
        'success'
      );
    } catch (err: any) {
      showAlert('त्रुटि', err?.message || 'बैकअप बनाने में समस्या आई।', undefined, 'danger');
    } finally {
      setBackupLoading(false);
    }
  };

  const handleRestoreFromJson = async (jsonStr: string) => {
    if (!business || !isSuperAdmin) return;
    if (!jsonStr.trim()) {
      showAlert('त्रुटि', 'कृपया बैकअप JSON डेटा पेस्ट करें या फ़ाइल चुनें।', undefined, 'danger');
      return;
    }
    setBackupLoading(true);
    try {
      const res = await BackupService.restoreFullBusinessBackup(jsonStr, business.id);
      if (res.success && res.counts) {
        setRestoreModalVisible(false);
        setRestoreJsonText('');
        showAlert(
          'रिस्टोर सफल!',
          `डेटा सफलतापूर्वक वापस आ गया:\nग्राहक: ${res.counts.customers} • लेन-देन: ${res.counts.transactions} • प्रोडक्ट: ${res.counts.products} • क्लोज़िंग: ${res.counts.dailyClosings}`,
          undefined,
          'success'
        );
      } else {
        showAlert('त्रुटि', res.error || 'रिस्टोर विफल रहा।', undefined, 'danger');
      }
    } catch (err: any) {
      showAlert('त्रुटि', err?.message || 'रिस्टोर करने में समस्या आई।', undefined, 'danger');
    } finally {
      setBackupLoading(false);
    }
  };

  const handlePickJsonFileWeb = () => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.onchange = (e: any) => {
      const file = e.target?.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (ev) => {
        const text = String(ev.target?.result || '');
        if (text) {
          confirmAction(
            'बैकअप रिस्टोर करें?',
            `क्या आप "${file.name}" से इस बिज़नेस का पूरा डेटा रिस्टोर करना चाहते हैं?`,
            () => handleRestoreFromJson(text)
          );
        }
      };
      reader.readAsText(file);
    };
    input.click();
  };

  const handleExportCustomersCsv = async () => {
    if (!business) return;
    setBackupLoading(true);
    try {
      const { csv, filename } = await BackupService.exportCustomersLedgerCSV(business.id, business.name);
      await BackupService.downloadOrShareFile(csv, filename, 'text/csv;charset=utf-8');
    } catch (err: any) {
      showAlert('त्रुटि', err?.message || 'Excel/CSV एक्सपोर्ट विफल।', undefined, 'danger');
    } finally {
      setBackupLoading(false);
    }
  };

  const handleExportClosingsCsv = async () => {
    if (!business) return;
    setBackupLoading(true);
    try {
      const { csv, filename } = await BackupService.exportDailyClosingsCSV(business.id, business.name);
      await BackupService.downloadOrShareFile(csv, filename, 'text/csv;charset=utf-8');
    } catch (err: any) {
      showAlert('त्रुटि', err?.message || 'Excel/CSV एक्सपोर्ट विफल।', undefined, 'danger');
    } finally {
      setBackupLoading(false);
    }
  };

  const handleSaveBusiness = async () => {
    if (!business) return;
    if (!name.trim()) {
      showAlert(t('error', language), t('enterShopNameError', language), undefined, 'danger');
      return;
    }

    setSaving(true);
    const updated: Business = {
      ...business,
      name: name.trim(),
      ownerName: ownerName.trim(),
      phone: phone.trim(),
      address: address.trim(),
      upiId: upiId.trim(),
      updatedAt: new Date().toISOString(),
    };
    await updateBusiness(updated);
    setSaving(false);
    showAlert(t('success', language), t('businessSavedSuccess', language), undefined, 'success');
  };

  const isViewingOtherStore = !!user?.email && !!business?.id && business.id !== getBusinessIdFromEmail(user.email);

  const handleSeedReferenceData = () => {
    if (isViewingOtherStore) {
      showAlert(
        t('error', language),
        language === 'hi'
          ? 'सुरक्षा प्रतिबंध: आप केवल अपने ही स्टोर में सैंपल डेटा लोड कर सकते हैं।'
          : 'Security restriction: You can only seed sample data in your own store.',
        undefined,
        'danger'
      );
      return;
    }
    confirmAction(
      t('seedSampleDataConfirmTitle', language),
      t('seedSampleDataConfirmDesc', language),
      async () => {
        try {
          await seedDemoData();
          showAlert(t('success', language), t('seedSampleDataSuccess', language), undefined, 'success');
        } catch (err: any) {
          showAlert(t('error', language), err.message || 'Error seeding demo data', undefined, 'danger');
        }
      },
      t('confirm', language),
      t('cancel', language),
      'warning'
    );
  };

  const handleClearAll = () => {
    if (isViewingOtherStore) {
      showAlert(
        t('error', language),
        language === 'hi'
          ? 'सुरक्षा प्रतिबंध: आप केवल अपने ही स्टोर का डेटा मिटा सकते हैं! अन्य यूज़र का डेटा सुरक्षित है।'
          : 'Security restriction: You can only clear data for your own store! Other stores are protected.',
        undefined,
        'danger'
      );
      return;
    }
    confirmAction(
      t('clearAllDataConfirmTitle', language),
      t('clearAllDataConfirmDesc', language),
      async () => {
        try {
          await clearData();
          showAlert(t('success', language), t('clearAllDataSuccess', language), undefined, 'success');
        } catch (err: any) {
          showAlert(t('error', language), err.message || 'Error clearing data', undefined, 'danger');
        }
      },
      t('delete', language),
      t('cancel', language),
      'danger'
    );
  };

  const handleInstallApp = async () => {
    if (Platform.OS === 'web') {
      const promptEvent = (typeof window !== 'undefined' && (window as any).__pwaInstallPrompt) || deferredInstallPrompt;
      if (promptEvent) {
        promptEvent.prompt();
        const choice = await promptEvent.userChoice;
        if (choice?.outcome === 'accepted') {
          setIsInstalled(true);
        }
        if (typeof window !== 'undefined') (window as any).__pwaInstallPrompt = null;
        deferredInstallPrompt = null;
        return;
      }

      if (isInstalled) {
        showAlert(t('installApp', language), t('installAppAlreadyInstalled', language), undefined, 'info');
        return;
      }

      const isIos = typeof navigator !== 'undefined' && /iPad|iPhone|iPod/.test(navigator.userAgent) && !(window as any).MSStream;
      if (isIos) {
        showAlert(t('installApp', language), t('installAppIosGuide', language), undefined, 'info');
      } else {
        showAlert(t('installApp', language), t('installAppAndroidGuide', language), undefined, 'info');
      }
    } else {
      showAlert(t('installApp', language), t('installAppAlreadyInstalled', language), undefined, 'info');
    }
  };

  const handleCheckUpdates = async () => {
    setCheckingUpdate(true);
    try {
      if (Platform.OS === 'web') {
        await fetch(`index.html?t=${Date.now()}`, { cache: 'no-store' }).catch(() => {});
        if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
          const reg = await navigator.serviceWorker.getRegistration();
          if (reg) {
            await reg.update().catch(() => {});
          }
        }
      }
    } catch {
      // ignore network errors
    }
    setTimeout(() => {
      setCheckingUpdate(false);
      if (Platform.OS === 'web') {
        confirmAction(
          t('appUpToDate', language),
          language === 'hi'
            ? 'क्या आप नए कैश के साथ ऐप रीलोड करना चाहते हैं?'
            : 'Would you like to reload the app with fresh cache?',
          () => {
            window.location.reload();
          },
          language === 'hi' ? 'रीलोड करें' : 'Reload',
          t('cancel', language),
          'info'
        );
      } else {
        showAlert(t('updateApp', language), t('appUpToDate', language), undefined, 'success');
      }
    }, 700);
  };

  return (
    <View style={styles.screen}>
      <Header
        title={t('navSettings', language)}
        subtitle={language === 'hi' ? 'दुकान विवरण, भाषा एवं डेटा प्रबंधन' : 'Shop profile, language, and data settings'}
        showBack
        onBack={() => navigation.navigate('DashboardTab')}
      />

      <ScrollView contentContainerStyle={styles.scrollContent}>
        {/* Account & Authentication Card */}
        <Card style={styles.accountCard}>
          <View style={styles.accountHeaderRow}>
            <View style={[styles.accountIconBox, isAuthenticated ? styles.accountIconActive : styles.accountIconGuest]}>
              <Ionicons
                name={isAuthenticated ? 'person-circle' : 'person-outline'}
                size={24}
                color={isAuthenticated ? Colors.primary : '#D97706'}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.sectionTitle}>{t('account', language)}</Text>
              <Text style={styles.accountSubText}>
                {isAuthenticated
                  ? `${isSuperAdmin ? 'Somveer Kushwaha • ' : (user?.displayName && !user.displayName.toLowerCase().includes('shiv') ? `${user.displayName} • ` : '')}${t('loggedInAs', language)}: ${user?.email}`
                  : t('guestModeNotice', language)}
              </Text>
            </View>
          </View>

          {isAuthenticated ? (
            <View style={{ flexDirection: 'row', gap: Spacing.sm, marginTop: Spacing.sm }}>
              <Button
                title={t('resetPassword', language)}
                variant="outline"
                size="sm"
                icon={<Ionicons name="key-outline" size={16} color={Colors.primary} />}
                onPress={() => {
                  if (!user?.email) return;
                  confirmAction(
                    t('sendResetLinkConfirmTitle', language),
                    `${t('sendResetLinkConfirmDesc', language)} ${user.email}?`,
                    async () => {
                      const res = await resetPassword(user.email!);
                      if (res.success) {
                        showAlert(
                          t('success', language),
                          t('passwordResetSentAlert', language),
                          undefined,
                          'success'
                        );
                      } else {
                        showAlert(
                          t('error', language),
                          res.error || 'Failed to send reset link',
                          undefined,
                          'danger'
                        );
                      }
                    },
                    t('sendResetLink', language),
                    t('cancel', language),
                    'info'
                  );
                }}
                style={{ flex: 1 }}
              />
              <Button
                title={t('logout', language)}
                variant="outline"
                size="sm"
                onPress={() => {
                  const isSomveer = isSuperAdmin;
                  const accountName = isSomveer
                    ? 'Somveer Kushwaha'
                    : (user?.displayName && !user.displayName.toLowerCase().includes('shiv')
                        ? user.displayName
                        : user?.email?.split('@')[0] || t('account', language));
                  confirmAction(
                    t('logoutConfirmTitle', language),
                    `${t('account', language)}: ${accountName}\n${t('loggedInAs', language)}: ${user?.email || ''}\n\n${t('logoutConfirmDesc', language)}`,
                    () => logout(),
                    t('logout', language),
                    t('cancel', language),
                    'logout'
                  );
                }}
                style={{ flex: 1 }}
              />
            </View>
          ) : (
            <Button
              title={`${t('login', language)} / ${t('register', language)}`}
              variant="primary"
              size="sm"
              onPress={() => showAuthModal()}
              style={{ marginTop: Spacing.sm }}
            />
          )}
        </Card>

        {/* Super Admin Multi-Store Switcher Card */}
        {isSuperAdmin && (
          <Card style={styles.superAdminCard}>
            <View style={styles.superAdminHeaderRow}>
              <View style={styles.superAdminIconBox}>
                <Ionicons name="shield-checkmark" size={24} color="#0D9488" />
              </View>
              <View style={{ flex: 1 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <Text style={styles.sectionTitle}>
                    {language === 'hi' ? '👑 सुपर एडमिन कंट्रोल' : '👑 Super Admin Control'}
                  </Text>
                  <View style={styles.superAdminBadge}>
                    <Text style={styles.superAdminBadgeText}>Master</Text>
                  </View>
                </View>
                <Text style={styles.superAdminSubText}>
                  {language === 'hi'
                    ? 'आप सभी पंजीकृत दुकानों का खाता देख व स्विच कर सकते हैं।'
                    : 'You can view and switch between all registered stores.'}
                </Text>
              </View>
            </View>

            <View style={styles.currentStoreRow}>
              <Text style={styles.currentStoreLabel}>
                {language === 'hi' ? 'वर्तमान चुनी हुई दुकान:' : 'Current Active Store:'}
              </Text>
              <Text style={styles.currentStoreValue}>
                {business?.name || 'Ledger'} {business?.ownerName ? `(${business.ownerName})` : ''}
              </Text>
            </View>

            <View style={{ flexDirection: 'row', gap: Spacing.sm, marginTop: Spacing.sm }}>
              <Button
                title={language === 'hi' ? 'दुकान बदलें' : 'Switch'}
                variant="outline"
                size="sm"
                icon={<Ionicons name="storefront-outline" size={16} color={Colors.primary} />}
                onPress={() => setStoreModalVisible(true)}
                style={{ flex: 1 }}
              />
              <Button
                title={language === 'hi' ? '📊 स्टोर मॉनिटर' : '📊 Store Monitor'}
                variant="primary"
                size="sm"
                icon={<Ionicons name="bar-chart-outline" size={16} color="#FFFFFF" />}
                onPress={() => navigation.navigate('StoreActivity')}
                style={{ flex: 1 }}
              />
            </View>
          </Card>
        )}

        {/* Product Master & Rate Card (Accessible to All Retailers) */}
        <Card style={styles.productMasterCard}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: Spacing.md }}>
            <View
              style={{
                width: 44,
                height: 44,
                borderRadius: 22,
                backgroundColor: '#DCFCE7',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Ionicons name="cube" size={24} color="#16A34A" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[styles.sectionTitle, { color: '#166534' }]}>
                {language === 'hi' ? '📦 उत्पाद एवं रेट मास्टर' : '📦 Product Rate Master'}
              </Text>
              <Text style={{ fontSize: 11, color: '#15803D', marginTop: 2 }}>
                {language === 'hi'
                  ? 'खरीद दर (बिना GST / GST सहित) और बिक्री दर प्रबंधित करें'
                  : 'Manage purchase & selling rates with live GST & margin'}
              </Text>
            </View>
          </View>
          <Button
            title={language === 'hi' ? 'उत्पाद सूची एवं दरें खोलें' : 'Open Rate Master'}
            variant="primary"
            size="sm"
            icon={<Ionicons name="list" size={16} color="#FFFFFF" />}
            onPress={() => navigation.navigate('ProductList')}
            style={{ marginTop: Spacing.md, backgroundColor: '#16A34A' }}
          />
        </Card>

        {/* App Security (MPIN App Lock) Card */}
        <Card style={styles.securityCard}>
          <View style={styles.securityHeaderRow}>
            <View style={[styles.securityIconBox, isMpinEnabled ? styles.securityIconBoxActive : styles.securityIconBoxInactive]}>
              <Ionicons
                name="lock-closed"
                size={22}
                color={isMpinEnabled ? Colors.primary : Colors.textSecondary}
              />
            </View>
            <View style={{ flex: 1 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                <Text style={styles.sectionTitle}>{t('securityTitle', language)}</Text>
                <Switch
                  value={isMpinEnabled}
                  onValueChange={(val) => {
                    if (val) {
                      setMpinModalMode('setup');
                      setMpinModalVisible(true);
                    } else {
                      setMpinModalMode('disable');
                      setMpinModalVisible(true);
                    }
                  }}
                  trackColor={{ false: '#CBD5E1', true: '#93C5FD' }}
                  thumbColor={isMpinEnabled ? Colors.primary : '#F1F5F9'}
                />
              </View>
              <Text style={styles.securitySubText}>{t('mpinLockDesc', language)}</Text>
            </View>
          </View>

          {isMpinEnabled && (
            <View style={styles.securityConfigArea}>
              <View style={styles.timeoutHeaderRow}>
                <Ionicons name="timer-outline" size={16} color={Colors.textSecondary} />
                <Text style={styles.timeoutLabel}>{t('autoLockTime', language)}</Text>
              </View>

              {/* Auto-Lock Timers: 30s (Default), 1 min, 5 min, Immediate */}
              <View style={styles.timeoutChipsRow}>
                {[
                  { label: language === 'hi' ? '30 सेकंड (डिफ़ॉल्ट)' : '30s (Default)', seconds: 30 },
                  { label: language === 'hi' ? '1 मिनट' : '1 min', seconds: 60 },
                  { label: language === 'hi' ? '5 मिनट' : '5 min', seconds: 300 },
                  { label: language === 'hi' ? 'तुरंत' : 'Immediate', seconds: 0 },
                ].map((opt) => {
                  const isSelected = autoLockTimeout === opt.seconds;
                  return (
                    <TouchableOpacity
                      key={opt.seconds}
                      style={[styles.timeoutChip, isSelected && styles.timeoutChipSelected]}
                      onPress={() => updateAutoLockTimeout(opt.seconds)}
                      activeOpacity={0.7}
                    >
                      <Text style={[styles.timeoutChipText, isSelected && styles.timeoutChipTextSelected]}>
                        {opt.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              <View style={{ flexDirection: 'row', gap: Spacing.sm, marginTop: Spacing.md }}>
                <Button
                  title={t('changeMpin', language)}
                  variant="outline"
                  size="sm"
                  icon={<Ionicons name="key-outline" size={16} color={Colors.primary} />}
                  onPress={() => {
                    setMpinModalMode('change');
                    setMpinModalVisible(true);
                  }}
                  style={{ flex: 1 }}
                />
                <Button
                  title={language === 'hi' ? 'अभी लॉक करें' : 'Lock Now'}
                  variant="outline"
                  size="sm"
                  icon={<Ionicons name="lock-closed-outline" size={16} color={Colors.textSecondary} />}
                  onPress={lockApp}
                  style={{ flex: 1 }}
                />
              </View>
            </View>
          )}
        </Card>

        {/* Language Selection Card (Exclusive location in settings screen) */}
        <Card style={styles.languageCard}>
          <View style={styles.langHeader}>
            <Ionicons name="language" size={22} color={Colors.primary} />
            <Text style={styles.sectionTitle}>{t('language', language)}</Text>
          </View>

          <View style={styles.langRow}>
            {/* Hindi Option */}
            <TouchableOpacity
              activeOpacity={0.8}
              style={[styles.langChoice, language === 'hi' && styles.activeLangChoice]}
              onPress={() => handleLanguageChange('hi')}
            >
              <View style={styles.langTextCol}>
                <Text style={[styles.langChoiceTitle, language === 'hi' && styles.activeLangChoiceText]}>
                  हिंदी (Hindi)
                </Text>
                <Text style={styles.langChoiceSub}>सम्पूर्ण ऐप हिंदी में</Text>
              </View>
              {language === 'hi' ? (
                <Ionicons name="checkmark-circle" size={24} color={Colors.primary} />
              ) : (
                <Ionicons name="ellipse-outline" size={24} color={Colors.textMuted} />
              )}
            </TouchableOpacity>

            {/* English Option */}
            <TouchableOpacity
              activeOpacity={0.8}
              style={[styles.langChoice, language === 'en' && styles.activeLangChoice]}
              onPress={() => handleLanguageChange('en')}
            >
              <View style={styles.langTextCol}>
                <Text style={[styles.langChoiceTitle, language === 'en' && styles.activeLangChoiceText]}>
                  English
                </Text>
                <Text style={styles.langChoiceSub}>All app in English</Text>
              </View>
              {language === 'en' ? (
                <Ionicons name="checkmark-circle" size={24} color={Colors.primary} />
              ) : (
                <Ionicons name="ellipse-outline" size={24} color={Colors.textMuted} />
              )}
            </TouchableOpacity>
          </View>
        </Card>

        {/* Sync / Firebase Status Card */}
        <Card style={styles.syncCard}>
          <View style={styles.syncHeader}>
            <View style={styles.syncIconBox}>
              <Ionicons
                name={isFirebaseActive ? 'cloud-done' : 'save-outline'}
                size={22}
                color={isFirebaseActive ? Colors.paymentReceived : Colors.warning}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.syncTitle}>
                {isFirebaseActive ? 'Firebase Cloud Firestore' : t('offline', language)}
              </Text>
              <Text style={styles.syncDesc}>
                {isFirebaseActive ? t('firebaseActiveNotice', language) : t('demoModeNotice', language)}
              </Text>
            </View>
          </View>
        </Card>

        {/* Business Profile Editor */}
        <Card>
          <Text style={styles.sectionTitle}>{t('businessProfile', language)}</Text>

          <Input
            label={t('businessName', language)}
            value={name}
            onChangeText={setName}
            placeholder={language === 'hi' ? 'दुकान का नाम' : 'Shop / Business Name'}
          />

          <Input
            label={t('ownerName', language)}
            value={ownerName}
            onChangeText={setOwnerName}
            placeholder={language === 'hi' ? 'मालिक का नाम' : 'Owner Name'}
          />

          <Input
            label={t('phone', language)}
            value={phone}
            onChangeText={setPhone}
            placeholder={language === 'hi' ? 'मोबाइल नंबर' : 'Phone Number'}
            keyboardType="phone-pad"
          />

          <Input
            label={t('address', language)}
            value={address}
            onChangeText={setAddress}
            placeholder={language === 'hi' ? 'दुकान का पता व शहर' : 'Shop Address & City'}
          />

          <Input
            label={t('upiId', language)}
            value={upiId}
            onChangeText={setUpiId}
            placeholder="e.g. shopname@upi"
            helperText={t('upiIdHelper', language)}
          />

          <Button
            title={t('saveBusinessBtn', language)}
            onPress={handleSaveBusiness}
            loading={saving}
            variant="primary"
            size="md"
            style={{ marginTop: Spacing.xs }}
          />
        </Card>

        {/* Sample Data & Reset */}
        <Card>
          <Text style={styles.sectionTitle}>{t('dataControls', language)}</Text>

          {isViewingOtherStore ? (
            <View style={styles.protectedStoreBox}>
              <Ionicons name="shield-checkmark" size={24} color={Colors.primary} />
              <View style={{ flex: 1, marginLeft: Spacing.sm }}>
                <Text style={styles.protectedStoreTitle}>
                  {language === 'hi' ? 'स्टोर सुरक्षा सक्रिय (अन्य स्टोर)' : 'Store Protection Active'}
                </Text>
                <Text style={styles.protectedStoreDesc}>
                  {language === 'hi'
                    ? `आप वर्तमान में "${business?.name || 'अन्य स्टोर'}" को देख रहे हैं। सुरक्षा कारणों से किसी अन्य स्टोर का डेटा मिटाना या सैंपल डेटा लोड करना पूरी तरह प्रतिबंधित है।`
                    : `You are viewing "${business?.name || 'another store'}". Resetting or seeding data for another store is strictly blocked.`}
                </Text>
              </View>
            </View>
          ) : (
            <>

          <Button
            title={t('seedSampleData', language)}
            onPress={handleSeedReferenceData}
            variant="outline"
            size="md"
            icon={<Ionicons name="book-outline" size={18} color={Colors.primary} />}
            style={{ marginBottom: Spacing.md }}
          />

          <Button
            title={t('clearAllData', language)}
            onPress={handleClearAll}
            variant="danger"
            size="md"
            icon={<Ionicons name="trash-outline" size={18} color={Colors.textInverse} />}
          />
          </>
        )}
        </Card>

        {/* App Installation & Updates Card */}
        <Card style={styles.appMgmtCard}>
          <View style={styles.appMgmtHeader}>
            <View style={styles.appMgmtIconBox}>
              <Ionicons name="phone-portrait-outline" size={22} color={Colors.primary} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.sectionTitle}>{t('appManagement', language)}</Text>
              <Text style={styles.appMgmtSub}>{t('installAppDesc', language)}</Text>
            </View>
          </View>

          {/* Version Info Row */}
          <View style={styles.appVersionRow}>
            <View>
              <Text style={styles.appVersionLabel}>{t('appVersion', language)}</Text>
              <Text style={styles.appVersionValue}>v1.0.0</Text>
            </View>
            <Badge
              label={t('appUpToDateStatus', language)}
              variant="success"
              size="sm"
            />
          </View>

          <View style={{ gap: Spacing.sm, marginTop: Spacing.md }}>
            <Button
              title={isInstalled ? t('installAppAlreadyInstalled', language) : t('installApp', language)}
              onPress={handleInstallApp}
              variant={isInstalled ? 'outline' : 'primary'}
              size="md"
              icon={
                <Ionicons
                  name={isInstalled ? 'checkmark-circle' : 'download-outline'}
                  size={18}
                  color={isInstalled ? Colors.paymentReceived : '#FFFFFF'}
                />
              }
            />

            <Button
              title={t('updateApp', language)}
              onPress={handleCheckUpdates}
              loading={checkingUpdate}
              variant="outline"
              size="md"
              icon={<Ionicons name="sync-outline" size={18} color={Colors.primary} />}
            />
          </View>
        </Card>

        {/* Excel / CSV Reports Export Card */}
        <Card>
          <Text style={styles.sectionTitle}>
            📊 {language === 'hi' ? 'Excel / CSV रिपोर्ट एक्सपोर्ट' : 'Excel / CSV Reports Export'}
          </Text>
          <Text style={styles.syncDesc}>
            {language === 'hi'
              ? 'ग्राहक खाता बही और दैनिक गल्ला क्लोज़िंग की Excel (CSV) शीट डाउनलोड करें।'
              : 'Download Customer Ledger and Daily Cash Closing reports as Excel-ready CSV.'}
          </Text>
          <View style={{ gap: Spacing.sm, marginTop: Spacing.sm }}>
            <Button
              title={language === 'hi' ? 'ग्राहक खाता बही (CSV / Excel)' : 'Customer Ledger (CSV)'}
              onPress={handleExportCustomersCsv}
              loading={backupLoading}
              variant="outline"
              size="md"
              icon={<Ionicons name="document-text-outline" size={18} color={Colors.primary} />}
            />
            <Button
              title={language === 'hi' ? 'दैनिक गल्ला क्लोज़िंग (CSV / Excel)' : 'Daily Cash Closing (CSV)'}
              onPress={handleExportClosingsCsv}
              loading={backupLoading}
              variant="outline"
              size="md"
              icon={<Ionicons name="cash-outline" size={18} color={Colors.primary} />}
            />
          </View>
        </Card>

        {/* Super Admin Only: Full Backup, Restore & Google Drive Link */}
        {isSuperAdmin && (
          <Card style={styles.superAdminCard}>
            <View style={styles.superAdminHeaderRow}>
              <View style={styles.superAdminIconBox}>
                <Ionicons name="cloud-upload" size={20} color="#7C3AED" />
              </View>
              <View style={{ flex: 1 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <Text style={styles.sectionTitle}>
                    {language === 'hi' ? '🔐 सुपर एडमिन बैकअप व रिस्टोर' : '🔐 Super Admin Backup & Restore'}
                  </Text>
                  <View style={styles.superAdminBadge}>
                    <Text style={styles.superAdminBadgeText}>Admin Only</Text>
                  </View>
                </View>
                <Text style={styles.superAdminSubText}>
                  {language === 'hi'
                    ? 'केवल सोमवीर (सुपर एडमिन) के लिए: पूरा JSON बैकअप, रिस्टोर व Google Drive लिंक।'
                    : 'Only for Super Admin: Full JSON Backup, Restore & Google Drive link.'}
                </Text>
              </View>
            </View>

            <View style={{ gap: Spacing.sm, marginTop: Spacing.md }}>
              <Button
                title={language === 'hi' ? '📥 फुल बैकअप डाउनलोड करें (JSON)' : '📥 Download Full Backup (JSON)'}
                onPress={handleExportJsonBackup}
                loading={backupLoading}
                variant="primary"
                size="md"
              />

              <Button
                title={language === 'hi' ? '📤 बैकअप से रिस्टोर करें (JSON)' : '📤 Restore from Backup (JSON)'}
                onPress={() => {
                  if (Platform.OS === 'web') {
                    handlePickJsonFileWeb();
                  } else {
                    setRestoreModalVisible(true);
                  }
                }}
                loading={backupLoading}
                variant="outline"
                size="md"
              />
            </View>

            {/* Google Drive Backup Folder Link */}
            <View style={{ marginTop: Spacing.md, paddingTop: Spacing.md, borderTopWidth: 1, borderTopColor: '#E2E8F0' }}>
              <Input
                label={language === 'hi' ? '☁️ Google Drive बैकअप फ़ोल्डर लिंक' : '☁️ Google Drive Backup Link'}
                value={gDriveLink}
                onChangeText={setGDriveLink}
                placeholder="https://drive.google.com/drive/folders/..."
                autoCapitalize="none"
              />
              <View style={{ flexDirection: 'row', gap: Spacing.sm }}>
                <View style={{ flex: 1 }}>
                  <Button
                    title={language === 'hi' ? 'लिंक सेव करें' : 'Save Link'}
                    onPress={handleSaveGDriveLink}
                    loading={savingGDrive}
                    variant="outline"
                    size="sm"
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <Button
                    title={language === 'hi' ? 'Google Drive खोलें' : 'Open Drive'}
                    onPress={handleOpenGDriveLink}
                    variant="primary"
                    size="sm"
                    icon={<Ionicons name="open-outline" size={16} color="#FFFFFF" />}
                  />
                </View>
              </View>
            </View>
          </Card>
        )}

        {/* App Info Footer */}
        <View style={styles.appFooter}>
          <Text style={styles.appNameText}>{t('versionFooter', language)}</Text>
        </View>

        <View style={{ height: 60 }} />
      </ScrollView>

      {isSuperAdmin && (
        <StoreSwitcherModal
          visible={storeModalVisible}
          onClose={() => setStoreModalVisible(false)}
        />
      )}

      <MpinSetupModal
        visible={mpinModalVisible}
        mode={mpinModalMode}
        onClose={() => setMpinModalVisible(false)}
      />

      {/* Restore JSON Modal (for Mobile / Manual Paste) */}
      <Modal
        visible={restoreModalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setRestoreModalVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Text style={styles.sectionTitle}>📤 बैकअप रिस्टोर करें (JSON)</Text>
              <TouchableOpacity onPress={() => setRestoreModalVisible(false)}>
                <Ionicons name="close" size={22} color={Colors.textPrimary} />
              </TouchableOpacity>
            </View>
            <Text style={styles.syncDesc}>
              अपनी KhataBook_Backup_*.json फ़ाइल का पूरा टेक्स्ट नीचे पेस्ट करें:
            </Text>
            <TextInput
              style={styles.jsonPasteInput}
              multiline
              numberOfLines={6}
              placeholder='{"version": 1, "data": ...}'
              value={restoreJsonText}
              onChangeText={setRestoreJsonText}
              textAlignVertical="top"
            />
            <View style={{ flexDirection: 'row', gap: Spacing.sm, marginTop: Spacing.md }}>
              <View style={{ flex: 1 }}>
                <Button
                  title="रद्द करें"
                  variant="outline"
                  onPress={() => setRestoreModalVisible(false)}
                />
              </View>
              <View style={{ flex: 1 }}>
                <Button
                  title="रिस्टोर करें"
                  loading={backupLoading}
                  onPress={() => handleRestoreFromJson(restoreJsonText)}
                />
              </View>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: Colors.background,
  },
  scrollContent: {
    padding: Spacing.lg,
  },
  accountCard: {
    borderWidth: 1.5,
    borderColor: '#E5E7EB',
    backgroundColor: '#FFFFFF',
    marginBottom: Spacing.md,
  },
  productMasterCard: {
    borderWidth: 1.5,
    borderColor: '#86EFAC',
    backgroundColor: '#F0FDF4',
    marginBottom: Spacing.md,
  },
  accountHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  accountIconBox: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  accountIconActive: {
    backgroundColor: '#DCFCE7',
  },
  accountIconGuest: {
    backgroundColor: '#FEF3C7',
  },
  accountSubText: {
    fontSize: 12,
    color: Colors.textSecondary,
    marginTop: 2,
  },
  languageCard: {
    borderWidth: 2,
    borderColor: '#BFDBFE',
    backgroundColor: '#FFFFFF',
  },
  langHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    marginBottom: Spacing.md,
  },
  sectionTitle: {
    ...Typography.h3,
    color: Colors.textPrimary,
  },
  langRow: {
    gap: Spacing.sm,
  },
  langChoice: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: Spacing.md,
    borderRadius: BorderRadius.md,
    borderWidth: 1.5,
    borderColor: Colors.border,
    backgroundColor: Colors.surfaceSubtle,
  },
  activeLangChoice: {
    backgroundColor: Colors.primaryLight,
    borderColor: Colors.primary,
  },
  langTextCol: {
    flex: 1,
  },
  langChoiceTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: Colors.textPrimary,
  },
  langChoiceSub: {
    fontSize: 11,
    color: Colors.textSecondary,
    marginTop: 2,
  },
  activeLangChoiceText: {
    color: Colors.primary,
  },
  syncCard: {
    backgroundColor: '#F0FDF4',
    borderColor: '#BBF7D0',
    padding: Spacing.md,
  },
  syncHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md,
  },
  syncIconBox: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: '#DCFCE7',
    alignItems: 'center',
    justifyContent: 'center',
  },
  syncTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: Colors.paymentReceivedText,
  },
  syncDesc: {
    fontSize: 11,
    color: '#15803D',
    marginTop: 2,
  },
  appFooter: {
    alignItems: 'center',
    marginTop: Spacing.md,
    marginBottom: Spacing.lg,
  },
  appNameText: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.textSecondary,
    textAlign: 'center',
    paddingHorizontal: Spacing.xl,
  },
  appMgmtCard: {
    borderWidth: 1.5,
    borderColor: '#E2E8F0',
    backgroundColor: '#FFFFFF',
    marginBottom: Spacing.md,
  },
  appMgmtHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md,
    marginBottom: Spacing.md,
  },
  appMgmtIconBox: {
    width: 44,
    height: 44,
    borderRadius: BorderRadius.md,
    backgroundColor: Colors.primaryLight,
    justifyContent: 'center',
    alignItems: 'center',
  },
  appMgmtSub: {
    fontSize: 12,
    color: Colors.textSecondary,
    marginTop: 2,
    lineHeight: 16,
  },
  appVersionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: Colors.background,
    padding: Spacing.sm,
    borderRadius: BorderRadius.md,
    borderWidth: 1,
    borderColor: Colors.border,
  },
  appVersionLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: Colors.textSecondary,
  },
  appVersionValue: {
    fontSize: 14,
    fontWeight: '800',
    color: Colors.textPrimary,
    marginTop: 2,
  },
  superAdminCard: {
    borderWidth: 1.5,
    borderColor: '#99F6E4',
    backgroundColor: '#F0FDFA',
    marginBottom: Spacing.md,
  },
  superAdminHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  superAdminIconBox: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: '#CCFBF1',
    alignItems: 'center',
    justifyContent: 'center',
  },
  superAdminBadge: {
    backgroundColor: '#0D9488',
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: BorderRadius.full,
  },
  superAdminBadgeText: {
    fontSize: 10,
    fontWeight: '800',
    color: '#FFFFFF',
    textTransform: 'uppercase',
  },
  superAdminSubText: {
    fontSize: 12,
    color: '#0F766E',
    marginTop: 2,
  },
  currentStoreRow: {
    backgroundColor: '#FFFFFF',
    padding: Spacing.sm,
    borderRadius: BorderRadius.md,
    borderWidth: 1,
    borderColor: '#CCFBF1',
    marginTop: Spacing.sm,
  },
  currentStoreLabel: {
    fontSize: 11,
    color: Colors.textSecondary,
    fontWeight: '600',
  },
  currentStoreValue: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.textPrimary,
    marginTop: 2,
  },
  securityCard: {
    borderWidth: 1.5,
    borderColor: '#E2E8F0',
    backgroundColor: '#FFFFFF',
    marginBottom: Spacing.md,
  },
  securityHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  securityIconBox: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  securityIconBoxActive: {
    backgroundColor: '#EEF2FF',
  },
  securityIconBoxInactive: {
    backgroundColor: '#F1F5F9',
  },
  securitySubText: {
    fontSize: 12,
    color: Colors.textSecondary,
    marginTop: 2,
  },
  securityConfigArea: {
    marginTop: Spacing.md,
    paddingTop: Spacing.md,
    borderTopWidth: 1,
    borderTopColor: '#F1F5F9',
  },
  timeoutHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: Spacing.sm,
  },
  timeoutLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.textSecondary,
  },
  timeoutChipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  timeoutChip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: BorderRadius.full,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    backgroundColor: '#F8FAFC',
  },
  timeoutChipSelected: {
    borderColor: Colors.primary,
    backgroundColor: '#EFF6FF',
  },
  timeoutChipText: {
    fontSize: 12,
    fontWeight: '500',
    color: Colors.textSecondary,
  },
  protectedStoreBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#EFF6FF',
    borderWidth: 1,
    borderColor: '#BFDBFE',
    borderRadius: BorderRadius.md,
    padding: Spacing.md,
  },
  protectedStoreTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: '#1E3A8A',
    marginBottom: 4,
  },
  protectedStoreDesc: {
    fontSize: 12,
    color: '#3B82F6',
    lineHeight: 18,
  },
  timeoutChipTextSelected: {
    color: Colors.primary,
    fontWeight: '700',
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: Spacing.md,
  },
  modalCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: BorderRadius.lg,
    padding: Spacing.md,
    width: '100%',
    maxWidth: 480,
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: Spacing.sm,
  },
  jsonPasteInput: {
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: BorderRadius.md,
    padding: Spacing.sm,
    fontSize: 12,
    minHeight: 120,
    backgroundColor: '#F8FAFC',
    color: Colors.textPrimary,
    marginTop: Spacing.xs,
  },
});
