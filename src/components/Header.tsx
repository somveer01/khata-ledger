import React, { useState, useEffect } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, Alert, Image } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import { Colors, Spacing, Typography, BorderRadius } from '../constants/theme';
import { useApp } from '../context/AppContext';
import { t } from '../i18n';
import { Ionicons } from '@expo/vector-icons';
import { confirmAction, showAlert } from '../utils/dialog';
import { StoreSwitcherModal } from './StoreSwitcherModal';
import { LeftDrawer } from './LeftDrawer';

interface HeaderProps {
  title?: string;
  subtitle?: string;
  showBack?: boolean;
  onBack?: () => void;
  rightAction?: React.ReactNode;
}

export const Header: React.FC<HeaderProps> = ({
  title,
  subtitle,
  showBack = false,
  onBack,
  rightAction,
}) => {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<any>();
  const [storeModalVisible, setStoreModalVisible] = useState(false);
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  useEffect(() => {
    if (typeof window === 'undefined' || !window.addEventListener) return;
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const {
    business,
    language,
    isFirebaseActive,
    hasFirebaseAuth,
    syncStatus,
    pendingSyncCount,
    user,
    isAuthenticated,
    showAuthModal,
    logout,
    isSuperAdmin,
    availableBusinesses,
    openDrawer,
  } = useApp();

  const isLive = isFirebaseActive && hasFirebaseAuth && isOnline;
  const isAuthBroken = Boolean(user?.email && !hasFirebaseAuth);
  const hasSyncError = Boolean(syncStatus?.lastError) || isAuthBroken;

  const formatSyncDateTime = (iso?: string) => {
    if (!iso) return language === 'hi' ? 'अभी तक नहीं' : 'Never';
    try {
      const d = new Date(iso);
      return d.toLocaleString('en-IN', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
      });
    } catch {
      return iso;
    }
  };

  const formatShortTime = (iso?: string) => {
    if (!iso) return '';
    try {
      return new Date(iso).toLocaleTimeString('en-IN', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
      });
    } catch {
      return '';
    }
  };

  const handleSyncPillPress = () => {
    const lastTimeText = formatSyncDateTime(syncStatus?.lastSyncAt);
    const reasonText =
      (isAuthBroken
        ? (language === 'hi'
            ? 'Firebase लॉगिन सेशन सक्रिय नहीं है (Auth Null)। कृपया लॉगआउट करके दोबारा ईमेल-पासवर्ड से लॉगिन करें।'
            : 'Firebase session expired (Auth Null). Please logout and login again.')
        : syncStatus?.lastError) ||
      (!isOnline
        ? (language === 'hi' ? 'इंटरनेट बंद है (Offline)' : 'No internet connection')
        : '');
    const queueText =
      pendingSyncCount > 0
        ? (language === 'hi'
            ? `सिंक कतार (Queue): ${pendingSyncCount} रिकॉर्ड अपलोड बाकी`
            : `Pending Outbox Queue: ${pendingSyncCount} item(s)`)
        : '';
    const msg =
      language === 'hi'
        ? [
            `आखिरी सफल सिंक: ${lastTimeText}`,
            queueText,
            reasonText ? `⚠️ कारण: ${reasonText}` : (pendingSyncCount === 0 ? '✅ सभी डेटा क्लाउड से सिंक है।' : ''),
          ].filter(Boolean).join('\n\n')
        : [
            `Last Successful Sync: ${lastTimeText}`,
            queueText,
            reasonText ? `⚠️ Reason: ${reasonText}` : (pendingSyncCount === 0 ? '✅ All entries are synced to cloud.' : ''),
          ].filter(Boolean).join('\n\n');

    showAlert(
      hasSyncError || !isOnline
        ? (language === 'hi' ? 'सिंक स्थिति (समस्या)' : 'Sync Status (Issue)')
        : (language === 'hi' ? 'सिंक स्थिति' : 'Sync Status'),
      msg,
      undefined,
      hasSyncError || !isOnline ? 'warning' : 'success'
    );
  };

  const handleUserPress = () => {
    const isSomveer = isSuperAdmin;
    const accountName = isSomveer
      ? 'Somveer Kushwaha'
      : (user?.displayName && !user.displayName.toLowerCase().includes('shiv')
          ? user.displayName
          : user?.email?.split('@')[0] || t('account', language));
    const userEmail = user?.email || (isSomveer ? 'somveerkushwaha@gmail.com' : '');

    confirmAction(
      t('logoutConfirmTitle', language),
      `${t('account', language)}: ${accountName}\n${t('loggedInAs', language)}: ${userEmail}\n\n${t('logoutConfirmDesc', language)}`,
      () => logout(),
      t('logout', language),
      t('cancel', language),
      'logout'
    );
  };

  const getHeaderAccountText = () => {
    if (!user) return t('account', language);
    if (isSuperAdmin) return 'Somveer';
    if (user.displayName && !user.displayName.toLowerCase().includes('shiv')) {
      return user.displayName;
    }
    return user.email ? user.email.split('@')[0] : t('account', language);
  };

  const handleBack = () => {
    if (onBack) {
      onBack();
      return;
    }
    if (navigation && typeof navigation.canGoBack === 'function' && navigation.canGoBack()) {
      navigation.goBack();
      return;
    }
    if (navigation && typeof navigation.navigate === 'function') {
      navigation.navigate('MainTabs', { screen: 'DashboardTab' });
    }
  };

  return (
    <View style={[styles.headerContainer, { paddingTop: Math.max(insets.top, 12) }]}>
      <View style={styles.topRow}>
        {showBack ? (
          <TouchableOpacity
            onPress={handleBack}
            style={styles.iconButton}
            hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel="Back"
          >
            <Ionicons name="arrow-back" size={24} color={Colors.textInverse} />
          </TouchableOpacity>
        ) : (
          <TouchableOpacity
            onPress={openDrawer}
            style={styles.iconButton}
            hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel="Menu"
          >
            <Ionicons name="menu" size={24} color={Colors.textInverse} />
          </TouchableOpacity>
        )}

        <View style={styles.titlesContainer}>
          <Text numberOfLines={1} style={styles.mainTitle}>
            {title || business?.name || t('appName', language)}
          </Text>
          <Text numberOfLines={1} style={styles.subTitle}>
            {subtitle || (business ? `${business.ownerName} • ${business.phone}` : t('tagline', language))}
          </Text>
        </View>

        {rightAction ? <View style={styles.rightActions}>{rightAction}</View> : null}
      </View>

      {/* Sync / Offline Status Bar */}
      <View style={styles.syncBar}>
        <TouchableOpacity
          activeOpacity={0.75}
          onPress={handleSyncPillPress}
          style={[
            styles.syncIndicator,
            hasSyncError ? styles.syncPillError : isLive ? styles.syncPillLive : styles.syncPillOffline,
          ]}
        >
          <View style={[styles.dot, hasSyncError ? styles.dotRed : isLive ? styles.dotGreen : styles.dotAmber]} />
          <Text numberOfLines={1} style={styles.syncText}>
            {hasSyncError
              ? (pendingSyncCount > 0
                  ? (language === 'hi' ? `⚠️ ${pendingSyncCount} बाकी (देखें)` : `⚠️ ${pendingSyncCount} Pending`)
                  : (language === 'hi' ? '⚠️ सिंक रुका (देखें)' : '⚠️ Sync Issue'))
              : pendingSyncCount > 0
              ? (language === 'hi' ? `🟡 ${pendingSyncCount} बाकी` : `🟡 ${pendingSyncCount} Queued`)
              : isLive
              ? (syncStatus?.lastSyncAt
                  ? `${language === 'hi' ? 'सिंक' : 'Live'} • ${formatShortTime(syncStatus.lastSyncAt)}`
                  : (language === 'hi' ? 'लाइव सिंक' : 'Live'))
              : (language === 'hi' ? 'ऑफ़लाइन' : 'Offline')}
          </Text>
        </TouchableOpacity>

        <View style={styles.syncRightRow}>
          {isSuperAdmin && availableBusinesses.length > 0 && (
            <TouchableOpacity
              style={styles.storeSwitcherPill}
              onPress={() => setStoreModalVisible(true)}
              activeOpacity={0.7}
            >
              <Ionicons name="storefront" size={12} color="#FEF08A" />
              <Text numberOfLines={1} style={styles.storeSwitcherText}>
                {language === 'hi' ? 'दुकान बदलें ▾' : 'Switch ▾'}
              </Text>
            </TouchableOpacity>
          )}

          {isAuthenticated ? (
            <TouchableOpacity
              style={styles.authPill}
              onPress={handleUserPress}
              activeOpacity={0.7}
            >
              <Ionicons name="person-circle" size={13} color="#DCFCE7" />
              <Text numberOfLines={1} style={styles.authPillText}>
                {getHeaderAccountText()}
              </Text>
            </TouchableOpacity>
          ) : (
            <TouchableOpacity
              style={[styles.authPill, styles.authPillGuest]}
              onPress={() => showAuthModal()}
              activeOpacity={0.7}
            >
              <Ionicons name="log-in-outline" size={13} color="#FEF3C7" />
              <Text style={[styles.authPillText, styles.authPillGuestText]}>
                {t('guestUser', language)} ({t('login', language)})
              </Text>
            </TouchableOpacity>
          )}
        </View>
      </View>

      <LeftDrawer />

      {isSuperAdmin && (
        <StoreSwitcherModal
          visible={storeModalVisible}
          onClose={() => setStoreModalVisible(false)}
        />
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  headerContainer: {
    backgroundColor: Colors.primary,
    paddingHorizontal: Spacing.lg,
    paddingBottom: Spacing.sm,
    borderBottomLeftRadius: BorderRadius.lg,
    borderBottomRightRadius: BorderRadius.lg,
    elevation: 4,
    shadowColor: Colors.shadow,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 4,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: Spacing.sm,
  },
  iconButton: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: 'rgba(255, 255, 255, 0.15)',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: Spacing.sm,
  },
  logoImage: {
    width: 36,
    height: 36,
    borderRadius: BorderRadius.md,
  },
  logoContainer: {
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.25)',
    width: 36,
    height: 36,
    borderRadius: BorderRadius.md,
    backgroundColor: 'rgba(255,255,255,0.15)',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: Spacing.sm,
  },
  titlesContainer: {
    flex: 1,
  },
  mainTitle: {
    ...Typography.h3,
    color: Colors.textInverse,
  },
  subTitle: {
    ...Typography.small,
    color: 'rgba(255,255,255,0.8)',
    marginTop: 2,
  },
  rightActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  syncBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 4,
    paddingTop: 4,
    borderTopWidth: 1,
    borderTopColor: 'rgba(255,255,255,0.1)',
  },
  syncIndicator: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: BorderRadius.full,
  },
  syncPillLive: {
    backgroundColor: 'rgba(74, 222, 128, 0.16)',
  },
  syncPillOffline: {
    backgroundColor: 'rgba(251, 191, 36, 0.18)',
  },
  syncPillError: {
    backgroundColor: 'rgba(239, 68, 68, 0.28)',
    borderWidth: 1,
    borderColor: 'rgba(254, 202, 202, 0.5)',
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  dotGreen: {
    backgroundColor: '#4ADE80',
  },
  dotAmber: {
    backgroundColor: '#FBBF24',
  },
  dotRed: {
    backgroundColor: '#F87171',
  },
  syncText: {
    fontSize: 11,
    color: 'rgba(255,255,255,0.85)',
    fontWeight: '500',
  },
  syncRightRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  storeSwitcherPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(234, 179, 8, 0.25)',
    borderWidth: 1,
    borderColor: 'rgba(254, 240, 138, 0.5)',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: BorderRadius.full,
  },
  storeSwitcherText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#FEF08A',
  },
  authPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(255,255,255,0.15)',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: BorderRadius.full,
    maxWidth: 160,
  },
  authPillGuest: {
    backgroundColor: 'rgba(251, 191, 36, 0.2)',
    borderWidth: 1,
    borderColor: 'rgba(251, 191, 36, 0.4)',
  },
  authPillText: {
    fontSize: 11,
    fontWeight: '600',
    color: '#DCFCE7',
  },
  authPillGuestText: {
    color: '#FEF3C7',
    fontWeight: '700',
  },
});
