import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Modal,
  Alert,
  TextInput,
  Platform,
  Share,
} from 'react-native';
import { useNavigation, useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { Header } from '../../components/Header';
import { Card } from '../../components/Card';
import { Input } from '../../components/Input';
import { Button } from '../../components/Button';
import { DatePickerField } from '../../components/DatePickerField';
import { Colors, Spacing, Typography, BorderRadius } from '../../constants/theme';
import { useApp } from '../../context/AppContext';
import { DataRepository } from '../../services/db';
import {
  DailyCashClosing,
  DailyExpenseItem,
  DailyExpenseCategory,
  CashDenomination,
  DayTransactionItem,
} from '../../types';
import { formatCurrency, toPaise, toRupees } from '../../utils/money';
import { getTodayIST, formatUpperDate } from '../../utils/date';
import { showAlert, confirmAction } from '../../utils/dialog';

const EXPENSE_CATEGORIES: {
  key: DailyExpenseCategory;
  labelHi: string;
  labelEn: string;
  icon: keyof typeof Ionicons.glyphMap;
  color: string;
}[] = [
  { key: 'TEA_SNACKS', labelHi: 'चाय / नाश्ता', labelEn: 'Tea & Snacks', icon: 'cafe', color: '#D97706' },
  { key: 'LABOUR_LOADING', labelHi: 'पल्लेदारी / मजदूरी', labelEn: 'Labour & Loading', icon: 'people', color: '#2563EB' },
  { key: 'FREIGHT_TRANSPORT', labelHi: 'भाड़ा / ढुलाई', labelEn: 'Freight / Transport', icon: 'car', color: '#7C3AED' },
  { key: 'ELECTRICITY_FUEL', labelHi: 'बिजली / डीज़ल', labelEn: 'Fuel / Electricity', icon: 'flash', color: '#DC2626' },
  { key: 'PERSONAL_DRAWING', labelHi: 'मालिक खर्च (निजी)', labelEn: 'Owner Drawing', icon: 'wallet', color: '#059669' },
  { key: 'OTHER', labelHi: 'अन्य दुकान खर्च', labelEn: 'Other Expense', icon: 'receipt', color: '#4B5563' },
];

export const DayEndClosingScreen: React.FC = () => {
  const navigation = useNavigation<any>();
  const { business, language, isAuthenticated, guardAction } = useApp();

  const [targetDate, setTargetDate] = useState<string>(getTodayIST());
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  // Live Summary from Database
  const [summary, setSummary] = useState<{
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
  }>({
    openingCashPaise: 0,
    cashSalesPaise: 0,
    cashRecoveriesPaise: 0,
    cashSupplierPaidPaise: 0,
    cashExpensesPaise: 0,
    expectedCashPaise: 0,
    upiSalesPaise: 0,
    upiRecoveriesPaise: 0,
    upiExpensesPaise: 0,
    creditSalesPaise: 0,
    totalDaySalesPaise: 0,
    totalDayCollectionsPaise: 0,
    totalDiscountPaise: 0,
    netCreditAddedTodayPaise: 0,
    existingClosing: null,
    isAutoLocked: false,
    dayTransactions: [],
  });

  // Locked Status: Auto-locked at 9:00 PM or explicitly closed by retailer
  const isLocked = Boolean(summary.existingClosing?.isLocked || summary.isAutoLocked);
  const [showDenomCounter, setShowDenomCounter] = useState(false);

  // Manual Overrides / Inputs
  const [customOpeningCash, setCustomOpeningCash] = useState<string>('0');
  const [isEditingOpening, setIsEditingOpening] = useState(false);

  // Day Transactions Filter & Search
  const [txFilter, setTxFilter] = useState<'ALL' | 'CASH' | 'UPI' | 'CREDIT' | 'EXPENSE' | 'SUPPLIER'>('ALL');
  const [txSearch, setTxSearch] = useState('');

  // Denominations State
  const [n500, setN500] = useState('');
  const [n200, setN200] = useState('');
  const [n100, setN100] = useState('');
  const [n50, setN50] = useState('');
  const [n20, setN20] = useState('');
  const [n10, setN10] = useState('');
  const [coinsRupees, setCoinsRupees] = useState('');
  const [varianceReason, setVarianceReason] = useState('');

  // Daily Expenses
  const [expenses, setExpenses] = useState<DailyExpenseItem[]>([]);
  const [expenseModalVisible, setExpenseModalVisible] = useState(false);
  const [expCategory, setExpCategory] = useState<DailyExpenseCategory>('TEA_SNACKS');
  const [expTitle, setExpTitle] = useState('');
  const [expAmount, setExpAmount] = useState('');
  const [expMethod, setExpMethod] = useState<'CASH' | 'UPI'>('CASH');
  const [expPaidTo, setExpPaidTo] = useState('');
  const [savingExpense, setSavingExpense] = useState(false);

  // History & Day Transactions Modals
  const [historyModalVisible, setHistoryModalVisible] = useState(false);
  const [closingHistory, setClosingHistory] = useState<DailyCashClosing[]>([]);
  const [dayTxModalVisible, setDayTxModalVisible] = useState(false);

  const loadData = useCallback(async () => {
    if (!business) return;
    setLoading(true);
    try {
      const [resSummary, expList] = await Promise.all([
        DataRepository.calculateDailyCashSummary(business.id, targetDate),
        DataRepository.getDailyExpenses(business.id, targetDate),
      ]);

      setSummary(resSummary);
      setExpenses(expList);

      if (resSummary.existingClosing) {
        const c = resSummary.existingClosing;
        setCustomOpeningCash(toRupees(c.openingCashPaise).toString());
        setN500(c.denominations.note500 ? c.denominations.note500.toString() : '');
        setN200(c.denominations.note200 ? c.denominations.note200.toString() : '');
        setN100(c.denominations.note100 ? c.denominations.note100.toString() : '');
        setN50(c.denominations.note50 ? c.denominations.note50.toString() : '');
        setN20(c.denominations.note20 ? c.denominations.note20.toString() : '');
        setN10(c.denominations.note10 ? c.denominations.note10.toString() : '');
        setCoinsRupees(c.denominations.coins ? c.denominations.coins.toString() : '');
        setVarianceReason(c.varianceReason || '');
      } else {
        setCustomOpeningCash(toRupees(resSummary.openingCashPaise).toString());
        // Reset denominations for fresh date
        setN500('');
        setN200('');
        setN100('');
        setN50('');
        setN20('');
        setN10('');
        setCoinsRupees('');
        setVarianceReason('');
      }
    } catch (err) {
      console.warn('Error loading daily cash summary:', err);
    } finally {
      setLoading(false);
    }
  }, [business?.id, targetDate]);

  useFocusEffect(
    useCallback(() => {
      loadData();
    }, [loadData])
  );

  // Calculate Physical Counted Cash
  const physicalTotalPaise = useMemo(() => {
    const c500 = (parseInt(n500, 10) || 0) * 500;
    const c200 = (parseInt(n200, 10) || 0) * 200;
    const c100 = (parseInt(n100, 10) || 0) * 100;
    const c50 = (parseInt(n50, 10) || 0) * 50;
    const c20 = (parseInt(n20, 10) || 0) * 20;
    const c10 = (parseInt(n10, 10) || 0) * 10;
    const cCoins = parseFloat(coinsRupees) || 0;
    return toPaise(c500 + c200 + c100 + c50 + c20 + c10 + cCoins);
  }, [n500, n200, n100, n50, n20, n10, coinsRupees]);

  // Dynamic Expected Cash (uses custom opening cash if edited)
  const effectiveOpeningPaise = useMemo(() => {
    const parsed = parseFloat(customOpeningCash);
    return isNaN(parsed) ? 0 : toPaise(parsed);
  }, [customOpeningCash]);

  const effectiveExpectedCashPaise = useMemo(() => {
    return Math.max(
      0,
      effectiveOpeningPaise +
        summary.cashSalesPaise +
        summary.cashRecoveriesPaise -
        summary.cashSupplierPaidPaise -
        summary.cashExpensesPaise
    );
  }, [effectiveOpeningPaise, summary]);

  // Variance = Physical - Expected
  const variancePaise = physicalTotalPaise - effectiveExpectedCashPaise;
  const isMatch = variancePaise === 0 && physicalTotalPaise > 0;
  const isShortage = variancePaise < 0 && physicalTotalPaise > 0;
  const isSurplus = variancePaise > 0;

  // Filtered Day Transactions List
  const filteredTransactions = useMemo(() => {
    let list = summary.dayTransactions || [];
    if (txFilter !== 'ALL') {
      if (txFilter === 'CASH') {
        list = list.filter((t) => t.paymentMethod === 'CASH');
      } else if (txFilter === 'UPI') {
        list = list.filter((t) => t.paymentMethod === 'UPI');
      } else if (txFilter === 'CREDIT') {
        list = list.filter((t) => t.type === 'CREDIT_SALE');
      } else if (txFilter === 'EXPENSE') {
        list = list.filter((t) => t.type === 'EXPENSE');
      } else if (txFilter === 'SUPPLIER') {
        list = list.filter((t) => t.type === 'SUPPLIER_PAYMENT');
      }
    }
    if (txSearch.trim()) {
      const q = txSearch.toLowerCase().trim();
      list = list.filter(
        (t) =>
          t.partyName.toLowerCase().includes(q) ||
          t.typeLabelHi.toLowerCase().includes(q) ||
          (t.description && t.description.toLowerCase().includes(q))
      );
    }
    return list;
  }, [summary.dayTransactions, txFilter, txSearch]);

  const txCounts = useMemo(() => {
    const list = summary.dayTransactions || [];
    return {
      all: list.length,
      cash: list.filter((t) => t.paymentMethod === 'CASH').length,
      upi: list.filter((t) => t.paymentMethod === 'UPI').length,
      credit: list.filter((t) => t.type === 'CREDIT_SALE').length,
      expense: list.filter((t) => t.type === 'EXPENSE').length,
      supplier: list.filter((t) => t.type === 'SUPPLIER_PAYMENT').length,
    };
  }, [summary.dayTransactions]);

  const handleShareDayTransactions = async () => {
    const storeName = business?.name || 'खता बही स्टोर';
    const dateStr = formatUpperDate(targetDate);
    const list = summary.dayTransactions || [];

    if (list.length === 0) {
      showAlert(
        language === 'hi' ? 'कोई लेन-देन नहीं' : 'No Transactions',
        language === 'hi' ? 'इस तारीख में कोई लेन-देन दर्ज नहीं है।' : 'No transactions recorded for this date.',
        undefined,
        'info'
      );
      return;
    }

    const txLines = list
      .map((t, idx) => {
        const sign = t.isDebitOrCredit === 'IN' ? '+' : '-';
        return `${idx + 1}. ${t.partyName} (${t.typeLabelHi}) [${t.paymentMethod === 'CASH' ? 'नकद' : t.paymentMethod === 'UPI' ? 'UPI' : 'उधारी'}]\n   └ ${sign}${formatCurrency(t.amountPaise)}${t.timeStr ? ` | ⏰ ${t.timeStr}` : ''}${t.description ? ` (${t.description})` : ''}`;
      })
      .join('\n');

    const message =
`*🌾 ${storeName} 🌾*
*📋 दैनिक लेन-देन सूची (Day Transactions)*
📅 तारीख: ${dateStr}
━━━━━━━━━━━━━━━━━━
${txLines}
━━━━━━━━━━━━━━━━━━
*दैनिक सारांश:*
• कुल बिक्री: ${formatCurrency(summary.totalDaySalesPaise)}
• कुल वसूली: ${formatCurrency(summary.totalDayCollectionsPaise)}
• दुकान खर्चे: ${formatCurrency(summary.cashExpensesPaise + summary.upiExpensesPaise)}
• सप्लायर भुगतान: ${formatCurrency(summary.cashSupplierPaidPaise)}
• गल्ले में नकद बैलेंस: ${formatCurrency(summary.expectedCashPaise)}
━━━━━━━━━━━━━━━━━━
_Khata-Book ऐप द्वारा प्रमाणित_`;

    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      const url = `https://api.whatsapp.com/send?text=${encodeURIComponent(message)}`;
      window.open(url, '_blank');
    } else {
      try {
        await Share.share({ message });
      } catch (e) {
        console.warn('Share error:', e);
      }
    }
  };

  // Add / Save Expense
  const handleSaveExpense = async () => {
    if (!isAuthenticated) { guardAction(() => handleSaveExpense()); return; }
    if (!business) return;
    if (isLocked) {
      showAlert(
        language === 'hi' ? 'प्रतिबंधित' : 'Locked',
        language === 'hi' ? 'यह तारीख रात 9:00 बजे लॉक हो चुकी है। अब इसमें नया खर्च नहीं जोड़ा जा सकता।' : 'Closing is locked for this date.',
        undefined,
        'danger'
      );
      return;
    }
    const amountVal = parseFloat(expAmount);
    if (!amountVal || amountVal <= 0) {
      showAlert(language === 'hi' ? 'त्रुटि' : 'Error', language === 'hi' ? 'कृपया मान्य खर्च राशि दर्ज करें।' : 'Please enter valid amount.', undefined, 'danger');
      return;
    }

    setSavingExpense(true);
    try {
      const expenseItem: DailyExpenseItem = {
        id: `exp_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        businessId: business.id,
        date: targetDate,
        category: expCategory,
        title: expTitle.trim() || EXPENSE_CATEGORIES.find((c) => c.key === expCategory)?.labelHi || 'दुकान खर्च',
        amountPaise: toPaise(amountVal),
        paymentMethod: expMethod,
        paidTo: expPaidTo.trim() || undefined,
        createdAt: new Date().toISOString(),
      };

      const res = await DataRepository.saveDailyExpense(expenseItem);
      if (res.success) {
        setExpenseModalVisible(false);
        setExpAmount('');
        setExpTitle('');
        setExpPaidTo('');
        loadData();
      } else {
        showAlert(language === 'hi' ? 'त्रुटि' : 'Error', res.error || 'Failed to save expense', undefined, 'danger');
      }
    } catch (err: any) {
      showAlert(language === 'hi' ? 'त्रुटि' : 'Error', err.message, undefined, 'danger');
    } finally {
      setSavingExpense(false);
    }
  };

  const handleDeleteExpense = (id: string) => {
    if (!isAuthenticated) { guardAction(() => handleDeleteExpense(id)); return; }
    if (!business) return;
    if (isLocked) {
      showAlert(
        language === 'hi' ? 'प्रतिबंधित' : 'Locked',
        language === 'hi' ? 'यह तारीख रात 9:00 बजे लॉक हो चुकी है। खर्च हटाया नहीं जा सकता।' : 'Closing is locked.',
        undefined,
        'danger'
      );
      return;
    }
    confirmAction(
      language === 'hi' ? 'खर्चा हटाएं?' : 'Delete Expense?',
      language === 'hi' ? 'क्या आप इस खर्चे को हटाना चाहते हैं?' : 'Remove this expense?',
      async () => {
        await DataRepository.deleteDailyExpense(business.id, id);
        loadData();
      }
    );
  };

  // Save Opening Cash as Draft when clicking "हो गया"
  const handleToggleEditOpening = async () => {
    if (!isAuthenticated) { guardAction(() => handleToggleEditOpening()); return; }
    if (!isEditingOpening) {
      setIsEditingOpening(true);
      return;
    }

    setIsEditingOpening(false);
    if (!business || isLocked) return;

    try {
      const existing = summary.existingClosing;
      const draftPayload: DailyCashClosing = {
        id: existing?.id || `close_${targetDate}`,
        businessId: business.id,
        date: targetDate,
        closedAt: existing?.closedAt || new Date().toISOString(),
        closedBy: existing?.closedBy || business.ownerName || 'Owner',

        openingCashPaise: effectiveOpeningPaise,
        cashSalesPaise: summary.cashSalesPaise,
        cashRecoveriesPaise: summary.cashRecoveriesPaise,
        cashSupplierPaidPaise: summary.cashSupplierPaidPaise,
        cashExpensesPaise: summary.cashExpensesPaise,
        expectedCashPaise: effectiveExpectedCashPaise,

        denominations: existing?.denominations || {
          note500: parseInt(n500, 10) || 0,
          note200: parseInt(n200, 10) || 0,
          note100: parseInt(n100, 10) || 0,
          note50: parseInt(n50, 10) || 0,
          note20: parseInt(n20, 10) || 0,
          note10: parseInt(n10, 10) || 0,
          coins: parseFloat(coinsRupees) || 0,
        },
        physicalCashPaise: existing?.physicalCashPaise ?? physicalTotalPaise,
        variancePaise: (existing?.physicalCashPaise ?? physicalTotalPaise) - effectiveExpectedCashPaise,
        varianceReason: existing?.varianceReason || varianceReason.trim() || undefined,

        upiSalesPaise: summary.upiSalesPaise,
        upiRecoveriesPaise: summary.upiRecoveriesPaise,
        upiExpensesPaise: summary.upiExpensesPaise,
        creditSalesPaise: summary.creditSalesPaise,
        totalDaySalesPaise: summary.totalDaySalesPaise,
        totalDayCollectionsPaise: summary.totalDayCollectionsPaise,

        isLocked: false,
        createdAt: existing ? existing.createdAt : new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      const res = await DataRepository.saveDailyCashClosing(draftPayload);
      if (res.success && res.closing) {
        setSummary((prev) => ({
          ...prev,
          openingCashPaise: effectiveOpeningPaise,
          expectedCashPaise: effectiveExpectedCashPaise,
          existingClosing: res.closing ?? null,
        }));
      }
    } catch (err) {
      console.warn('Error saving opening cash draft:', err);
    }
  };

  // Lock & Save Closing
  const handleLockClosing = async () => {
    if (!isAuthenticated) { guardAction(() => handleLockClosing()); return; }
    if (!business) return;
    if (isLocked) {
      showAlert(
        language === 'hi' ? 'प्रतिबंधित' : 'Locked',
        language === 'hi' ? 'यह तारीख रात 9:00 बजे लॉक हो चुकी है। अब इसमें बदलाव नहीं किया जा सकता।' : 'Closing is locked for this date.',
        undefined,
        'danger'
      );
      return;
    }

    if (physicalTotalPaise === 0) {
      confirmAction(
        language === 'hi' ? 'नोट गिनती शून्य है' : 'Zero Cash Count',
        language === 'hi'
          ? 'आपने कोई भी नोट/कैश नहीं गिना है। क्या आप ₹0 के साथ दिन बंद करना चाहते हैं?'
          : 'Total counted cash is ₹0. Do you want to close the day with ₹0?',
        () => executeSaveClosing()
      );
      return;
    }

    executeSaveClosing();
  };

  const executeSaveClosing = async () => {
    if (!business) return;
    if (isLocked) {
      showAlert(
        language === 'hi' ? 'प्रतिबंधित' : 'Locked',
        language === 'hi' ? 'यह तारीख रात 9:00 बजे लॉक हो चुकी है। अब इसमें बदलाव नहीं किया जा सकता।' : 'Closing is locked for this date.',
        undefined,
        'danger'
      );
      return;
    }
    setSaving(true);
    try {
      const closingPayload: DailyCashClosing = {
        id: `close_${targetDate}`,
        businessId: business.id,
        date: targetDate,
        closedAt: new Date().toISOString(),
        closedBy: business.ownerName || 'Owner',

        openingCashPaise: effectiveOpeningPaise,
        cashSalesPaise: summary.cashSalesPaise,
        cashRecoveriesPaise: summary.cashRecoveriesPaise,
        cashSupplierPaidPaise: summary.cashSupplierPaidPaise,
        cashExpensesPaise: summary.cashExpensesPaise,
        expectedCashPaise: effectiveExpectedCashPaise,

        denominations: {
          note500: parseInt(n500, 10) || 0,
          note200: parseInt(n200, 10) || 0,
          note100: parseInt(n100, 10) || 0,
          note50: parseInt(n50, 10) || 0,
          note20: parseInt(n20, 10) || 0,
          note10: parseInt(n10, 10) || 0,
          coins: parseFloat(coinsRupees) || 0,
        },
        physicalCashPaise: physicalTotalPaise,
        variancePaise: physicalTotalPaise - effectiveExpectedCashPaise,
        varianceReason: varianceReason.trim() || undefined,

        upiSalesPaise: summary.upiSalesPaise,
        upiRecoveriesPaise: summary.upiRecoveriesPaise,
        upiExpensesPaise: summary.upiExpensesPaise,
        creditSalesPaise: summary.creditSalesPaise,
        totalDaySalesPaise: summary.totalDaySalesPaise,
        totalDayCollectionsPaise: summary.totalDayCollectionsPaise,

        isLocked: true,
        createdAt: summary.existingClosing ? summary.existingClosing.createdAt : new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      const res = await DataRepository.saveDailyCashClosing(closingPayload);
      if (res.success) {
        showAlert(
          language === 'hi' ? 'सफल' : 'Success',
          language === 'hi'
            ? `तारीख ${formatUpperDate(targetDate)} का गल्ला हिसाब सुरक्षित एवं लॉक हो गया!`
            : 'Day-end cash closing saved successfully!',
          () => loadData(),
          'success'
        );
      } else {
        showAlert(language === 'hi' ? 'त्रुटि' : 'Error', res.error || 'Failed to save closing', undefined, 'danger');
      }
    } catch (err: any) {
      showAlert(language === 'hi' ? 'त्रुटि' : 'Error', err.message, undefined, 'danger');
    } finally {
      setSaving(false);
    }
  };

  // Generate WhatsApp Closing Digest
  const handleShareWhatsApp = async () => {
    const storeName = business?.name || 'खता बही स्टोर';
    const dateStr = formatUpperDate(targetDate);
    const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    let diffText = 'पूर्ण मिलान (Exact Match) ✓';
    if (isShortage) {
      diffText = `⚠️ कमी (Shortage): -${formatCurrency(Math.abs(variancePaise))}`;
    } else if (isSurplus) {
      diffText = `⚠️ अधिक (Surplus): +${formatCurrency(variancePaise)}`;
    }

    const message =
`*🌾 ${storeName} 🌾*
*📊 दैनिक गल्ला एवं व्यापार क्लोज़िंग रिपोर्ट*
📅 तारीख: ${dateStr} | ⏰ समय: ${timeStr}
━━━━━━━━━━━━━━━━━━
*💵 गल्ला मिलान (Cash In Hand):*
• सुबह का गल्ला: ${formatCurrency(effectiveOpeningPaise)}
• नकद बिक्री (+): ${formatCurrency(summary.cashSalesPaise)}
• पुरानी उधारी वसूली (+): ${formatCurrency(summary.cashRecoveriesPaise)}
• सप्लायर को नकद दिया (-): ${formatCurrency(summary.cashSupplierPaidPaise)}
• आज के दुकान खर्चे (-): ${formatCurrency(summary.cashExpensesPaise)}
----------------------------------
*• गल्ले में होना चाहिए:* ${formatCurrency(effectiveExpectedCashPaise)}
*• भौतिक गिने गए नोट:* ${formatCurrency(physicalTotalPaise)}
*• स्थिति:* ${diffText}
${varianceReason ? `• अंतर कारण: ${varianceReason}\n` : ''}━━━━━━━━━━━━━━━━━━
*💳 ऑनलाइन व अन्य व्यापार:*
• UPI / ऑनलाइन आवक: ${formatCurrency(summary.upiSalesPaise + summary.upiRecoveriesPaise)}
• आज की नई उधारी: ${formatCurrency(summary.creditSalesPaise)}
• कुल आज की बिक्री: ${formatCurrency(summary.totalDaySalesPaise)}
━━━━━━━━━━━━━━━━━━
*नोटों का विवरण:*
${parseInt(n500, 10) > 0 ? `₹500x${n500} ` : ''}${parseInt(n200, 10) > 0 ? `₹200x${n200} ` : ''}${parseInt(n100, 10) > 0 ? `₹100x${n100} ` : ''}${parseInt(n50, 10) > 0 ? `₹50x${n50} ` : ''}${parseInt(n20, 10) > 0 ? `₹20x${n20} ` : ''}${parseInt(n10, 10) > 0 ? `₹10x${n10} ` : ''}${parseFloat(coinsRupees) > 0 ? `सिक्के: ₹${coinsRupees}` : ''}
━━━━━━━━━━━━━━━━━━
_दैनिक क्लोज़िंग Khata-Book ऐप द्वारा प्रमाणित_`;

    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      const url = `https://api.whatsapp.com/send?text=${encodeURIComponent(message)}`;
      window.open(url, '_blank');
    } else {
      try {
        await Share.share({ message });
      } catch (e) {
        console.warn('Share error:', e);
      }
    }
  };

  const handleOpenHistory = async () => {
    if (!business) return;
    const list = await DataRepository.getDailyCashClosings(business.id);
    setClosingHistory(list.sort((a, b) => b.date.localeCompare(a.date)));
    setHistoryModalVisible(true);
  };

  return (
    <View style={styles.screen}>
      <Header
        title={language === 'hi' ? 'दैनिक गल्ला व क्लोज़िंग' : 'Daily Cash Closing'}
        subtitle={language === 'hi' ? 'गल्ला मिलान, खर्चा व दैनिक बैलेंस' : 'Cash Drawer Reconciliation'}
        showBack={true}
        onBack={() => navigation.goBack()}
        rightAction={
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <TouchableOpacity style={styles.historyBtn} onPress={() => setDayTxModalVisible(true)}>
              <Ionicons name="receipt-outline" size={15} color="#FFFFFF" />
              <Text style={styles.historyBtnText}>
                {language === 'hi' ? 'लेन-देन' : 'Transactions'} ({summary.dayTransactions?.length || 0})
              </Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.historyBtn} onPress={handleOpenHistory}>
              <Ionicons name="time" size={15} color="#FFFFFF" />
              <Text style={styles.historyBtnText}>{language === 'hi' ? 'इतिहास' : 'History'}</Text>
            </TouchableOpacity>
          </View>
        }
      />

      <ScrollView style={styles.scrollArea} contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
        {/* Lock Notice Banner */}
        {isLocked && (
          <View style={styles.lockNoticeBanner}>
            <Ionicons name="lock-closed" size={20} color="#166534" />
            <View style={{ flex: 1 }}>
              <Text style={styles.lockNoticeTitle}>
                {language === 'hi' ? '🔒 दिन समाप्त व गल्ला लॉक है' : '🔒 Day Ended & Cash Drawer Locked'}
              </Text>
              <Text style={styles.lockNoticeSub}>
                {language === 'hi'
                  ? (summary.isAutoLocked
                      ? 'रात 9:00 बजे नियमानुसार इस दिन का हिसाब अपने आप लॉक हो चुका है। अब इसमें कोई बदलाव नहीं किया जा सकता।'
                      : 'इस दिन का गल्ला हिसाब लॉक हो चुका है। रिकॉर्ड पूर्णतः सुरक्षित है।')
                  : 'Cash drawer closing is locked for this date. No edits allowed.'}
              </Text>
            </View>
          </View>
        )}

        {/* Date Selector Row */}
        <Card style={styles.dateSelectorCard}>
          <View style={styles.dateHeaderRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.dateLabel}>{language === 'hi' ? 'क्लोज़िंग तारीख' : 'Reconciliation Date'}</Text>
              <Text style={styles.dateSub}>
                {targetDate === getTodayIST()
                  ? (language === 'hi' ? 'आज का हिसाब' : "Today's Account")
                  : (language === 'hi' ? 'पिछली तारीख का हिसाब' : 'Past Date Account')}
              </Text>
            </View>
            {isLocked && (
              <View style={styles.lockedBadge}>
                <Ionicons name="lock-closed" size={12} color="#166534" />
                <Text style={styles.lockedBadgeText}>{language === 'hi' ? 'क्लोज़िंग लॉक' : 'Locked'}</Text>
              </View>
            )}
          </View>

          <DatePickerField
            value={targetDate}
            onChange={(d) => setTargetDate(d)}
            containerStyle={{ marginBottom: Spacing.xs }}
          />

          {/* Dedicated View Transactions Button */}
          <TouchableOpacity
            style={styles.openDayTxBtn}
            onPress={() => setDayTxModalVisible(true)}
            activeOpacity={0.8}
          >
            <View style={styles.openDayTxBtnLeft}>
              <Ionicons name="receipt" size={16} color={Colors.primary} />
              <Text style={styles.openDayTxBtnTitle}>
                {language === 'hi' ? 'उस दिन के सभी लेन-देन देखें' : 'View All Day Transactions'}
              </Text>
            </View>
            <View style={styles.openDayTxBadge}>
              <Text style={styles.openDayTxBadgeText}>
                {summary.dayTransactions?.length || 0} {language === 'hi' ? 'एंट्री' : 'Entries'}
              </Text>
              <Ionicons name="chevron-forward" size={14} color={Colors.primary} />
            </View>
          </TouchableOpacity>
        </Card>

        {/* 1. Cash Reconciliation Overview Card */}
        <Card style={styles.card}>
          <View style={styles.cardHeaderRow}>
            <Text style={styles.cardTitle}>
              💵 {language === 'hi' ? 'गल्ला लाइव हिसाब (Expected Cash)' : 'Cash Drawer Calculation'}
            </Text>
            {!isLocked && (
              <TouchableOpacity
                onPress={handleToggleEditOpening}
                style={styles.editOpeningBtn}
              >
                <Ionicons name={isEditingOpening ? 'checkmark-circle' : 'create-outline'} size={14} color={Colors.primary} />
                <Text style={styles.editOpeningText}>
                  {isEditingOpening
                    ? (language === 'hi' ? 'हो गया' : 'Done')
                    : (language === 'hi' ? 'ओपनिंग बदलें' : 'Edit Opening')}
                </Text>
              </TouchableOpacity>
            )}
          </View>

          {/* Opening Cash Input / View */}
          <View style={styles.cashFlowLine}>
            <View style={styles.flowIconCol}>
              <Ionicons name="sunny-outline" size={18} color="#D97706" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.flowLabel}>{language === 'hi' ? 'सुबह का ओपनिंग गल्ला:' : 'Morning Opening Cash:'}</Text>
              {!isLocked && isEditingOpening ? (
                <View style={styles.openingInputWrap}>
                  <Text style={styles.currencyPrefix}>₹</Text>
                  <TextInput
                    style={styles.openingInput}
                    keyboardType="numeric"
                    value={customOpeningCash}
                    onChangeText={setCustomOpeningCash}
                    placeholder="0"
                  />
                </View>
              ) : (
                <Text style={styles.flowValBold}>{formatCurrency(effectiveOpeningPaise)}</Text>
              )}
            </View>
          </View>

          {/* Inflows */}
          <View style={styles.cashFlowLine}>
            <View style={styles.flowIconCol}>
              <Ionicons name="arrow-down-circle" size={18} color="#16A34A" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.flowLabel}>{language === 'hi' ? 'नकद आवक (बिक्री + वसूली):' : 'Cash In (Sales + Udhaar):'}</Text>
              <Text style={[styles.flowValBold, { color: '#16A34A' }]}>
                +{formatCurrency(summary.cashSalesPaise + summary.cashRecoveriesPaise)}
              </Text>
              <Text style={styles.flowDetailSub}>
                नकद बिक्री: {formatCurrency(summary.cashSalesPaise)} • उधारी वसूली: {formatCurrency(summary.cashRecoveriesPaise)}
              </Text>
            </View>
          </View>

          {/* Outflows */}
          <View style={styles.cashFlowLine}>
            <View style={styles.flowIconCol}>
              <Ionicons name="arrow-up-circle" size={18} color="#DC2626" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.flowLabel}>{language === 'hi' ? 'नकद जावक (सप्लायर + खर्चे):' : 'Cash Out (Supplier + Expenses):'}</Text>
              <Text style={[styles.flowValBold, { color: '#DC2626' }]}>
                -{formatCurrency(summary.cashSupplierPaidPaise + summary.cashExpensesPaise)}
              </Text>
              <Text style={styles.flowDetailSub}>
                सप्लायर को दिया: {formatCurrency(summary.cashSupplierPaidPaise)} • दुकान खर्चे: {formatCurrency(summary.cashExpensesPaise)}
              </Text>
            </View>
          </View>

          <View style={styles.divider} />

          {/* Expected Cash Box */}
          <View style={styles.expectedCashBox}>
            <View style={{ flex: 1 }}>
              <Text style={styles.expectedCashTitle}>
                {language === 'hi' ? 'गल्ले में होना चाहिए (Expected Cash):' : 'Expected in Drawer:'}
              </Text>
              <Text style={styles.expectedCashSub}>
                {language === 'hi' ? 'ओपनिंग + आवक - जावक' : 'Opening + Inflow - Outflow'}
              </Text>
            </View>
            <Text style={styles.expectedCashVal}>{formatCurrency(effectiveExpectedCashPaise)}</Text>
          </View>
        </Card>

        {/* 2. Indian Currency Denominations Counter */}
        <Card style={styles.card}>
          <View style={styles.cardHeaderRow}>
            <TouchableOpacity
              onPress={() => setShowDenomCounter((prev) => !prev)}
              activeOpacity={0.7}
              style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 }}
            >
              <Ionicons
                name={showDenomCounter ? 'remove-circle' : 'add-circle'}
                size={22}
                color={Colors.primary}
              />
              <Text style={[styles.cardTitle, { marginBottom: 0 }]}>
                🔢 {language === 'hi' ? 'गल्ला नोट कैलकुलेटर' : 'Cash Counter'}
              </Text>
            </TouchableOpacity>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              {showDenomCounter && !isLocked && (
                <TouchableOpacity
                  onPress={() => {
                    setN500('');
                    setN200('');
                    setN100('');
                    setN50('');
                    setN20('');
                    setN10('');
                    setCoinsRupees('');
                  }}
                  style={styles.clearBtn}
                >
                  <Text style={styles.clearBtnText}>{language === 'hi' ? 'रीसेट' : 'Clear'}</Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity
                onPress={() => setShowDenomCounter((prev) => !prev)}
                style={[styles.clearBtn, { backgroundColor: '#EFF6FF', borderColor: '#BFDBFE', borderWidth: 1 }]}
              >
                <Text style={[styles.clearBtnText, { color: Colors.primary, fontWeight: '800' }]}>
                  {showDenomCounter ? '−' : '+'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>

          {!showDenomCounter ? (
            physicalTotalPaise > 0 ? (
              <Text style={{ fontSize: 12, color: '#475569', marginTop: 6, fontWeight: '600' }}>
                {language === 'hi'
                  ? `गिने गए नोट: ${formatCurrency(physicalTotalPaise)} (बदलने के लिए + दबाएं)`
                  : `Counted Cash: ${formatCurrency(physicalTotalPaise)} (Tap + to edit)`}
              </Text>
            ) : null
          ) : (
          <>
          {/* Denomination Grid */}
          <View style={styles.denomTable}>
            {[
              { label: '₹500', noteVal: 500, val: n500, setVal: setN500, color: '#3B82F6', bg: '#EFF6FF' },
              { label: '₹200', noteVal: 200, val: n200, setVal: setN200, color: '#D97706', bg: '#FFFBEB' },
              { label: '₹100', noteVal: 100, val: n100, setVal: setN100, color: '#7C3AED', bg: '#F5F3FF' },
              { label: '₹50',  noteVal: 50,  val: n50,  setVal: setN50,  color: '#059669', bg: '#ECFDF5' },
              { label: '₹20',  noteVal: 20,  val: n20,  setVal: setN20,  color: '#EA580C', bg: '#FFF7ED' },
              { label: '₹10',  noteVal: 10,  val: n10,  setVal: setN10,  color: '#6B7280', bg: '#F3F4F6' },
            ].map((d) => {
              const count = parseInt(d.val, 10) || 0;
              const subtotal = count * d.noteVal;
              return (
                <View key={d.label} style={styles.denomRow}>
                  <View style={[styles.noteBadge, { backgroundColor: d.bg, borderColor: d.color }]}>
                    <Text style={[styles.noteBadgeText, { color: d.color }]}>{d.label}</Text>
                  </View>
                  <Text style={styles.multSymbol}>×</Text>
                  <TextInput
                    style={[styles.denomInput, isLocked && { backgroundColor: '#F8FAFC', color: '#64748B' }]}
                    keyboardType="numeric"
                    placeholder="0"
                    placeholderTextColor="#94A3B8"
                    value={d.val}
                    onChangeText={d.setVal}
                    selectTextOnFocus
                    editable={!isLocked}
                  />
                  <Text style={styles.equalSymbol}>=</Text>
                  <Text style={styles.denomSubtotalText}>₹{subtotal.toLocaleString('en-IN')}</Text>
                </View>
              );
            })}

            {/* Coins Row */}
            <View style={styles.denomRow}>
              <View style={[styles.noteBadge, { backgroundColor: '#F1F5F9', borderColor: '#94A3B8' }]}>
                <Text style={[styles.noteBadgeText, { color: '#475569' }]}>सिक्के</Text>
              </View>
              <Text style={styles.multSymbol}>₹</Text>
              <TextInput
                style={[styles.denomInput, { flex: 2 }, isLocked && { backgroundColor: '#F8FAFC', color: '#64748B' }]}
                keyboardType="numeric"
                placeholder="कुल सिक्के राशि (0)"
                placeholderTextColor="#94A3B8"
                value={coinsRupees}
                onChangeText={setCoinsRupees}
                selectTextOnFocus
                editable={!isLocked}
              />
              <Text style={styles.equalSymbol}>=</Text>
              <Text style={styles.denomSubtotalText}>
                ₹{(parseFloat(coinsRupees) || 0).toLocaleString('en-IN')}
              </Text>
            </View>
          </View>

          {/* Counted Cash vs Expected Variance Banner */}
          <View style={styles.countSummaryBox}>
            <View style={styles.countLine}>
              <Text style={styles.countLineLabel}>{language === 'hi' ? 'गिने गए कुल नोट/कैश:' : 'Total Physical Cash:'}</Text>
              <Text style={styles.countLineVal}>{formatCurrency(physicalTotalPaise)}</Text>
            </View>

            {physicalTotalPaise > 0 && (
              <View
                style={[
                  styles.varianceAlertBox,
                  isMatch && styles.varianceMatch,
                  isShortage && styles.varianceShort,
                  isSurplus && styles.varianceSurplus,
                ]}
              >
                <Ionicons
                  name={isMatch ? 'checkmark-circle' : isShortage ? 'alert-circle' : 'trending-up'}
                  size={20}
                  color={isMatch ? '#15803D' : isShortage ? '#DC2626' : '#D97706'}
                />
                <View style={{ flex: 1 }}>
                  <Text
                    style={[
                      styles.varianceAlertTitle,
                      { color: isMatch ? '#15803D' : isShortage ? '#DC2626' : '#D97706' },
                    ]}
                  >
                    {isMatch
                      ? (language === 'hi' ? '✓ गल्ला शत-प्रतिशत मिल गया (Matched)' : 'Cash Drawer Matched!')
                      : isShortage
                      ? (language === 'hi'
                          ? `⚠️ गल्ले में ${formatCurrency(Math.abs(variancePaise))} की कमी है (Shortage)`
                          : `Cash Shortage of ${formatCurrency(Math.abs(variancePaise))}`)
                      : (language === 'hi'
                          ? `⚠️ गल्ले में ${formatCurrency(variancePaise)} अधिक है (Surplus)`
                          : `Cash Surplus of ${formatCurrency(variancePaise)}`)}
                  </Text>
                </View>
              </View>
            )}

            {(isShortage || isSurplus) && (
              <View style={{ marginTop: 8 }}>
                <Input
                  label={language === 'hi' ? 'अंतर का कारण (Optional):' : 'Variance Reason:'}
                  placeholder="उदा. छुट्टे ₹20 नहीं मिले / राउंड ऑफ अंतर..."
                  value={varianceReason}
                  onChangeText={setVarianceReason}
                  containerStyle={{ marginBottom: 0 }}
                  editable={!isLocked}
                />
              </View>
            )}
          </View>
          </>
          )}
        </Card>

        {/* 3. Daily Petty Expenses Section */}
        <Card style={styles.card}>
          <View style={styles.cardHeaderRow}>
            <View>
              <Text style={styles.cardTitle}>
                ☕ {language === 'hi' ? 'दुकान के दैनिक खर्चे (Expenses)' : 'Daily Expenses'}
              </Text>
              <Text style={styles.cardSub}>
                कुल आज का खर्च: <Text style={{ fontWeight: '800', color: '#DC2626' }}>{formatCurrency(summary.cashExpensesPaise + summary.upiExpensesPaise)}</Text>
              </Text>
            </View>
            {!isLocked && (
              <TouchableOpacity
                style={styles.addExpenseBtn}
                onPress={() => {
                  setExpAmount('');
                  setExpTitle('');
                  setExpPaidTo('');
                  setExpMethod('CASH');
                  setExpenseModalVisible(true);
                }}
              >
                <Ionicons name="add" size={16} color="#FFFFFF" />
                <Text style={styles.addExpenseBtnText}>{language === 'hi' ? '+ खर्चा जोड़ें' : '+ Add Expense'}</Text>
              </TouchableOpacity>
            )}
          </View>

          {expenses.length === 0 ? (
            <View style={styles.emptyExpenseBox}>
              <Ionicons name="receipt-outline" size={28} color="#94A3B8" />
              <Text style={styles.emptyExpenseText}>
                {language === 'hi'
                  ? 'आज का कोई दुकान खर्चा दर्ज नहीं है।'
                  : 'No shop expenses recorded today.'}
              </Text>
            </View>
          ) : (
            expenses.map((e) => {
              const cat = EXPENSE_CATEGORIES.find((c) => c.key === e.category) || EXPENSE_CATEGORIES[5];
              return (
                <View key={e.id} style={styles.expenseItemRow}>
                  <View style={[styles.expIconBadge, { backgroundColor: cat.color + '15' }]}>
                    <Ionicons name={cat.icon} size={18} color={cat.color} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.expItemTitle}>{e.title}</Text>
                    <Text style={styles.expItemSub}>
                      {cat.labelHi} • {e.paymentMethod === 'CASH' ? '💵 नकद' : '💳 UPI'}
                      {e.paidTo ? ` • किसको: ${e.paidTo}` : ''}
                    </Text>
                  </View>
                  <Text style={styles.expItemAmount}>{formatCurrency(e.amountPaise)}</Text>
                  {!isLocked && (
                    <TouchableOpacity
                      onPress={() => handleDeleteExpense(e.id)}
                      style={styles.delExpBtn}
                      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    >
                      <Ionicons name="trash-outline" size={16} color="#DC2626" />
                    </TouchableOpacity>
                  )}
                </View>
              );
            })
          )}
        </Card>

        {/* 4. Non-Cash & Total Turnover Summary */}
        <Card style={styles.card}>
          <Text style={styles.cardTitle}>
            📊 {language === 'hi' ? 'आज का सम्पूर्ण व्यापार (Day Totals)' : 'Total Day Turnover'}
          </Text>

          <View style={styles.metricsGrid}>
            <View style={styles.metricCell}>
              <Text style={styles.metricCellLabel}>{language === 'hi' ? 'कुल बिक्री (Turnover):' : 'Total Sales:'}</Text>
              <Text style={[styles.metricCellVal, { color: Colors.primary }]}>
                {formatCurrency(summary.totalDaySalesPaise)}
              </Text>
              <Text style={styles.metricCellSub}>
                नकद: {formatCurrency(summary.cashSalesPaise)} • UPI: {formatCurrency(summary.upiSalesPaise)} • उधारी: {formatCurrency(summary.creditSalesPaise)}
              </Text>
            </View>

            <View style={styles.metricCell}>
              <Text style={styles.metricCellLabel}>{language === 'hi' ? 'आज की उधार बिक्री:' : 'Credit Sales:'}</Text>
              <Text style={[styles.metricCellVal, { color: '#B45309' }]}>
                {formatCurrency(summary.creditSalesPaise)}
              </Text>
              <Text style={styles.metricCellSub}>{language === 'hi' ? 'आज का उधार में बिका माल' : 'Goods sold on credit today'}</Text>
            </View>

            <View style={styles.metricCell}>
              <Text style={styles.metricCellLabel}>{language === 'hi' ? 'ऑनलाइन / UPI आवक:' : 'Total UPI/Online:'}</Text>
              <Text style={[styles.metricCellVal, { color: '#7C3AED' }]}>
                {formatCurrency(summary.upiSalesPaise + summary.upiRecoveriesPaise)}
              </Text>
              <Text style={styles.metricCellSub}>
                {language === 'hi'
                  ? `बिक्री: ${formatCurrency(summary.upiSalesPaise)} • वसूली: ${formatCurrency(summary.upiRecoveriesPaise)}`
                  : `Sale: ${formatCurrency(summary.upiSalesPaise)} • Recovery: ${formatCurrency(summary.upiRecoveriesPaise)}`}
              </Text>
            </View>

            <View style={styles.metricCell}>
              <Text style={styles.metricCellLabel}>{language === 'hi' ? 'कुल दिन की वसूली:' : 'Total Collections:'}</Text>
              <Text style={[styles.metricCellVal, { color: '#166534' }]}>
                {formatCurrency(summary.totalDayCollectionsPaise)}
              </Text>
              <Text style={styles.metricCellSub}>
                {language === 'hi'
                  ? `नकद: ${formatCurrency(summary.cashSalesPaise + summary.cashRecoveriesPaise)} • UPI: ${formatCurrency(summary.upiSalesPaise + summary.upiRecoveriesPaise)}`
                  : `Cash: ${formatCurrency(summary.cashSalesPaise + summary.cashRecoveriesPaise)} • UPI: ${formatCurrency(summary.upiSalesPaise + summary.upiRecoveriesPaise)}`}
              </Text>
            </View>

            <View style={styles.metricCell}>
              <Text style={styles.metricCellLabel}>
                {language === 'hi' ? '🏷️ आज की कुल छूट:' : '🏷️ Total Discount:'}
              </Text>
              <Text style={[styles.metricCellVal, { color: '#B45309' }]}>
                {formatCurrency(summary.totalDiscountPaise)}
              </Text>
              <Text style={styles.metricCellSub}>
                {language === 'hi' ? 'गैर-नकद छूट (गल्ले में नहीं)' : 'Non-cash concession'}
              </Text>
            </View>

            <View style={styles.metricCell}>
              <Text style={styles.metricCellLabel}>
                {language === 'hi' ? '📊 आज की शुद्ध उधारी:' : '📊 Net Udhaar Today:'}
              </Text>
              <Text style={[styles.metricCellVal, { color: '#DC2626' }]}>
                {formatCurrency(summary.netCreditAddedTodayPaise)}
              </Text>
              <Text style={styles.metricCellSub}>
                {language === 'hi' ? 'उधार के बाद जमा व छूट घटाकर' : 'Credit after subsequent payments'}
              </Text>
            </View>
          </View>
        </Card>

        {/* 6. Closing Actions */}
        <View style={styles.actionSection}>
          <TouchableOpacity
            style={styles.whatsappShareBtn}
            onPress={handleShareWhatsApp}
            activeOpacity={0.8}
          >
            <Ionicons name="logo-whatsapp" size={20} color="#FFFFFF" />
            <Text style={styles.whatsappShareBtnText}>
              {language === 'hi' ? 'WhatsApp पर क्लोज़िंग रिपोर्ट भेजें' : 'Share Closing via WhatsApp'}
            </Text>
          </TouchableOpacity>

          {isLocked ? (
            <View style={styles.lockedBottomBar}>
              <Ionicons name="shield-checkmark" size={22} color="#15803D" />
              <View style={{ flex: 1 }}>
                <Text style={styles.lockedBottomBarTitle}>
                  {language === 'hi' ? '🔒 दिन समाप्त व गल्ला लॉक है' : '🔒 Day Ended & Locked'}
                </Text>
                <Text style={styles.lockedBottomBarSub}>
                  {language === 'hi'
                    ? (summary.isAutoLocked
                        ? 'रात 9:00 बजे सिस्टम द्वारा ऑटो-लॉक किया गया। डेटा सुरक्षित है।'
                        : 'क्लोज़िंग सुरक्षित व लॉक है।')
                    : 'Day closing is locked and protected.'}
                </Text>
              </View>
            </View>
          ) : (
            <Button
              title={
                saving
                  ? (language === 'hi' ? 'क्लोज़िंग लॉक हो रही है...' : 'Locking Closing...')
                  : (language === 'hi' ? '🔒 दिन समाप्त करें व गल्ला लॉक करें' : 'Lock & Save Day Closing')
              }
              onPress={handleLockClosing}
              loading={saving}
              style={{ backgroundColor: Colors.primary }}
            />
          )}
        </View>
      </ScrollView>

      {/* Add Expense Modal */}
      <Modal visible={expenseModalVisible} transparent animationType="slide" onRequestClose={() => setExpenseModalVisible(false)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>{language === 'hi' ? 'दुकान खर्चा जोड़ें' : 'Add Shop Expense'}</Text>
              <TouchableOpacity onPress={() => setExpenseModalVisible(false)}>
                <Ionicons name="close" size={24} color={Colors.textPrimary} />
              </TouchableOpacity>
            </View>

            {/* Category Chips */}
            <Text style={styles.fieldSubLabel}>{language === 'hi' ? 'खर्च की श्रेणी (Category):' : 'Category:'}</Text>
            <View style={styles.categoryChipsGrid}>
              {EXPENSE_CATEGORIES.map((c) => {
                const isSel = expCategory === c.key;
                return (
                  <TouchableOpacity
                    key={c.key}
                    style={[styles.categoryChip, isSel && { backgroundColor: c.color, borderColor: c.color }]}
                    onPress={() => setExpCategory(c.key)}
                  >
                    <Ionicons name={c.icon} size={14} color={isSel ? '#FFFFFF' : c.color} />
                    <Text style={[styles.categoryChipText, isSel && { color: '#FFFFFF' }]}>
                      {c.labelHi}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <Input
              label={language === 'hi' ? 'खर्च राशि (₹) *' : 'Amount (₹) *'}
              placeholder="0.00"
              keyboardType="numeric"
              value={expAmount}
              onChangeText={setExpAmount}
              autoFocus
            />

            <Input
              label={language === 'hi' ? 'खर्च विवरण / नाम (Optional)' : 'Description (Optional)'}
              placeholder="उदा. नाश्ता, मजदूर रमेश, बिजली बिल..."
              value={expTitle}
              onChangeText={setExpTitle}
            />

            {/* Payment Method Toggle */}
            <Text style={styles.fieldSubLabel}>{language === 'hi' ? 'भुगतान का माध्यम:' : 'Paid Via:'}</Text>
            <View style={styles.payMethodToggleRow}>
              <TouchableOpacity
                style={[styles.payMethodBtn, expMethod === 'CASH' && styles.payMethodBtnActive]}
                onPress={() => setExpMethod('CASH')}
              >
                <Ionicons name="cash" size={16} color={expMethod === 'CASH' ? '#FFFFFF' : Colors.textPrimary} />
                <Text style={[styles.payMethodText, expMethod === 'CASH' && styles.payMethodTextActive]}>
                  {language === 'hi' ? '💵 गल्ले से नकद' : 'Cash'}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.payMethodBtn, expMethod === 'UPI' && styles.payMethodBtnActive]}
                onPress={() => setExpMethod('UPI')}
              >
                <Ionicons name="phone-portrait" size={16} color={expMethod === 'UPI' ? '#FFFFFF' : Colors.textPrimary} />
                <Text style={[styles.payMethodText, expMethod === 'UPI' && styles.payMethodTextActive]}>
                  {language === 'hi' ? '💳 ऑनलाइन / UPI' : 'UPI / Online'}
                </Text>
              </TouchableOpacity>
            </View>

            <Input
              label={language === 'hi' ? 'किसको दिया (Paid To / Person):' : 'Paid To:'}
              placeholder="उदा. चाय की दुकान, ड्राइवर..."
              value={expPaidTo}
              onChangeText={setExpPaidTo}
            />

            <View style={styles.modalActionsRow}>
              <Button
                title={language === 'hi' ? 'रद्द करें' : 'Cancel'}
                variant="outline"
                onPress={() => setExpenseModalVisible(false)}
                style={{ flex: 1, marginRight: 8 }}
              />
              <Button
                title={savingExpense ? '...' : (language === 'hi' ? 'खर्चा सुरक्षित करें' : 'Save Expense')}
                onPress={handleSaveExpense}
                loading={savingExpense}
                style={{ flex: 1 }}
              />
            </View>
          </View>
        </View>
      </Modal>

      {/* Closing History Modal */}
      <Modal visible={historyModalVisible} transparent animationType="slide" onRequestClose={() => setHistoryModalVisible(false)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalCard, { maxHeight: '85%' }]}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>{language === 'hi' ? 'गल्ला क्लोज़िंग इतिहास' : 'Closing History'}</Text>
              <TouchableOpacity onPress={() => setHistoryModalVisible(false)}>
                <Ionicons name="close" size={24} color={Colors.textPrimary} />
              </TouchableOpacity>
            </View>

            <ScrollView showsVerticalScrollIndicator={false}>
              {closingHistory.length === 0 ? (
                <View style={{ padding: Spacing.xl, alignItems: 'center' }}>
                  <Text style={{ color: Colors.textSecondary }}>
                    {language === 'hi' ? 'कोई पुराना क्लोज़िंग रिकॉर्ड नहीं मिला।' : 'No closing records found.'}
                  </Text>
                </View>
              ) : (
                closingHistory.map((c) => {
                  const isDiff = c.variancePaise !== 0;
                  return (
                    <TouchableOpacity
                      key={c.id}
                      style={styles.historyItemCard}
                      onPress={() => {
                        setTargetDate(c.date);
                        setHistoryModalVisible(false);
                      }}
                    >
                      <View style={{ flex: 1 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                          <Text style={styles.historyDateTitle}>📅 {formatUpperDate(c.date)}</Text>
                          {c.isLocked && (
                            <View style={styles.lockedBadge}>
                              <Ionicons name="lock-closed" size={10} color="#166534" />
                              <Text style={[styles.lockedBadgeText, { fontSize: 10 }]}>
                                {language === 'hi' ? 'लॉक' : 'Locked'}
                              </Text>
                            </View>
                          )}
                        </View>
                        <Text style={styles.historyDateSub}>
                          गल्ला नकद: {formatCurrency(c.physicalCashPaise || c.expectedCashPaise)} • कुल बिक्री: {formatCurrency(c.totalDaySalesPaise || 0)}
                        </Text>
                        {isDiff ? (
                          <Text style={[styles.historyVarianceText, { color: c.variancePaise < 0 ? '#DC2626' : '#D97706' }]}>
                            {c.variancePaise < 0 ? '⚠️ कमी: ' : '⚠️ अधिक: '}
                            {formatCurrency(Math.abs(c.variancePaise))}
                            {c.varianceReason ? ` (${c.varianceReason})` : ''}
                          </Text>
                        ) : (
                          <Text style={styles.historyMatchText}>✓ शत-प्रतिशत मिलान</Text>
                        )}
                        <TouchableOpacity
                          style={styles.viewDayTxBtn}
                          onPress={() => {
                            setTargetDate(c.date);
                            setHistoryModalVisible(false);
                            setDayTxModalVisible(true);
                          }}
                        >
                          <Ionicons name="receipt-outline" size={12} color={Colors.primary} />
                          <Text style={styles.viewDayTxBtnText}>
                            {language === 'hi' ? 'उस दिन की सभी ट्रांजैक्शन देखें →' : 'View Day Transactions →'}
                          </Text>
                        </TouchableOpacity>
                      </View>
                      <Ionicons name="chevron-forward" size={18} color={Colors.textSecondary} />
                    </TouchableOpacity>
                  );
                })
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Day Transactions Modal */}
      <Modal visible={dayTxModalVisible} transparent animationType="slide" onRequestClose={() => setDayTxModalVisible(false)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalCard, { maxHeight: '90%', paddingBottom: Spacing.sm }]}>
            <View style={styles.modalHeader}>
              <View style={{ flex: 1, paddingRight: 8 }}>
                <Text style={styles.modalTitle}>
                  📋 {language === 'hi' ? 'दैनिक लेन-देन विवरण' : 'Day Transactions'}
                </Text>
                <Text style={styles.modalSubtitle}>
                  📅 {formatUpperDate(targetDate)} • कुल {summary.dayTransactions?.length || 0} लेन-देन
                </Text>
              </View>
              <TouchableOpacity
                style={styles.txShareHeaderBtn}
                onPress={handleShareDayTransactions}
              >
                <Ionicons name="logo-whatsapp" size={14} color="#16A34A" />
                <Text style={styles.txShareHeaderBtnText}>
                  {language === 'hi' ? 'शेयर' : 'Share'}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={() => setDayTxModalVisible(false)} style={{ marginLeft: 10, padding: 4 }}>
                <Ionicons name="close" size={24} color={Colors.textPrimary} />
              </TouchableOpacity>
            </View>

            {/* Search Box */}
            <View style={styles.txSearchWrap}>
              <Ionicons name="search" size={16} color="#94A3B8" />
              <TextInput
                style={styles.txSearchInput}
                placeholder={language === 'hi' ? 'नाम या विवरण खोजें...' : 'Search transactions...'}
                placeholderTextColor="#94A3B8"
                value={txSearch}
                onChangeText={setTxSearch}
              />
              {txSearch.length > 0 && (
                <TouchableOpacity onPress={() => setTxSearch('')}>
                  <Ionicons name="close-circle" size={16} color="#94A3B8" />
                </TouchableOpacity>
              )}
            </View>

            {/* Filter Pills */}
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.txFilterScroll} contentContainerStyle={styles.txFilterContainer}>
              <TouchableOpacity
                style={[styles.txFilterPill, txFilter === 'ALL' && styles.txFilterPillActive]}
                onPress={() => setTxFilter('ALL')}
              >
                <Text style={[styles.txFilterPillText, txFilter === 'ALL' && styles.txFilterPillTextActive]}>
                  {language === 'hi' ? 'सभी' : 'All'} ({txCounts.all})
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.txFilterPill, txFilter === 'CASH' && styles.txFilterPillActive]}
                onPress={() => setTxFilter('CASH')}
              >
                <Text style={[styles.txFilterPillText, txFilter === 'CASH' && styles.txFilterPillTextActive]}>
                  💵 {language === 'hi' ? 'नकद' : 'Cash'} ({txCounts.cash})
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.txFilterPill, txFilter === 'UPI' && styles.txFilterPillActive]}
                onPress={() => setTxFilter('UPI')}
              >
                <Text style={[styles.txFilterPillText, txFilter === 'UPI' && styles.txFilterPillTextActive]}>
                  💳 UPI ({txCounts.upi})
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.txFilterPill, txFilter === 'CREDIT' && styles.txFilterPillActive]}
                onPress={() => setTxFilter('CREDIT')}
              >
                <Text style={[styles.txFilterPillText, txFilter === 'CREDIT' && styles.txFilterPillTextActive]}>
                  📝 {language === 'hi' ? 'नई उधारी' : 'Credit'} ({txCounts.credit})
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.txFilterPill, txFilter === 'EXPENSE' && styles.txFilterPillActive]}
                onPress={() => setTxFilter('EXPENSE')}
              >
                <Text style={[styles.txFilterPillText, txFilter === 'EXPENSE' && styles.txFilterPillTextActive]}>
                  ☕ {language === 'hi' ? 'खर्चे' : 'Expenses'} ({txCounts.expense})
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.txFilterPill, txFilter === 'SUPPLIER' && styles.txFilterPillActive]}
                onPress={() => setTxFilter('SUPPLIER')}
              >
                <Text style={[styles.txFilterPillText, txFilter === 'SUPPLIER' && styles.txFilterPillTextActive]}>
                  🚚 {language === 'hi' ? 'सप्लायर' : 'Supplier'} ({txCounts.supplier})
                </Text>
              </TouchableOpacity>
            </ScrollView>

            {/* Transactions List */}
            <ScrollView showsVerticalScrollIndicator={false} style={{ maxHeight: 420 }}>
              {filteredTransactions.length === 0 ? (
                <View style={styles.emptyExpenseBox}>
                  <Ionicons name="receipt-outline" size={28} color="#94A3B8" />
                  <Text style={styles.emptyExpenseText}>
                    {language === 'hi' ? 'कोई लेन-देन नहीं मिला।' : 'No transactions found.'}
                  </Text>
                </View>
              ) : (
                <View style={styles.txListWrap}>
                  {filteredTransactions.map((t) => {
                    const isIn = t.isDebitOrCredit === 'IN';
                    return (
                      <View key={t.id} style={styles.txRow}>
                        <View style={[styles.txMethodBadge, { backgroundColor: t.paymentMethod === 'CASH' ? '#DCFCE7' : t.paymentMethod === 'UPI' ? '#F3E8FF' : '#FEF3C7' }]}>
                          <Text style={[styles.txMethodBadgeText, { color: t.paymentMethod === 'CASH' ? '#15803D' : t.paymentMethod === 'UPI' ? '#7C3AED' : '#B45309' }]}>
                            {t.paymentMethod === 'CASH' ? 'नकद' : t.paymentMethod === 'UPI' ? 'UPI' : 'उधारी'}
                          </Text>
                        </View>
                        <View style={{ flex: 1 }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                            <Text style={styles.txPartyName} numberOfLines={1}>
                              {t.partyName}
                            </Text>
                            <Text style={[styles.txAmount, { color: isIn ? '#16A34A' : '#DC2626' }]}>
                              {isIn ? '+' : '-'}{formatCurrency(t.amountPaise)}
                            </Text>
                          </View>
                          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 2 }}>
                            <Text style={styles.txTypeSub}>
                              {t.typeLabelHi}
                              {t.description ? ` • ${t.description}` : ''}
                            </Text>
                            {t.timeStr && (
                              <Text style={styles.txTimeText}>⏰ {t.timeStr}</Text>
                            )}
                          </View>
                        </View>
                      </View>
                    );
                  })}
                </View>
              )}
            </ScrollView>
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
  scrollArea: {
    flex: 1,
  },
  scrollContent: {
    padding: Spacing.md,
    paddingBottom: 40,
  },
  historyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(255, 255, 255, 0.2)',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: BorderRadius.full,
  },
  historyBtnText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  dateSelectorCard: {
    marginBottom: Spacing.md,
    padding: Spacing.md,
  },
  dateHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: Spacing.xs,
  },
  dateLabel: {
    fontSize: 13,
    fontWeight: '800',
    color: Colors.textPrimary,
  },
  dateSub: {
    fontSize: 11,
    color: Colors.textSecondary,
    marginTop: 1,
  },
  lockedBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#DCFCE7',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: BorderRadius.full,
  },
  lockedBadgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#166534',
  },
  openDayTxBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#EEF2FF',
    borderWidth: 1,
    borderColor: '#C7D2FE',
    borderRadius: BorderRadius.md,
    paddingVertical: 10,
    paddingHorizontal: 12,
    marginTop: Spacing.sm,
  },
  openDayTxBtnLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  openDayTxBtnTitle: {
    fontSize: 13,
    fontWeight: '800',
    color: Colors.primary,
  },
  openDayTxBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: BorderRadius.full,
    borderWidth: 1,
    borderColor: '#C7D2FE',
  },
  openDayTxBadgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: Colors.primary,
  },
  modalSubtitle: {
    fontSize: 11,
    color: Colors.textSecondary,
    marginTop: 2,
  },
  card: {
    marginBottom: Spacing.md,
    padding: Spacing.md,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: Spacing.sm,
  },
  cardTitle: {
    fontSize: 14,
    fontWeight: '800',
    color: Colors.textPrimary,
  },
  cardSub: {
    fontSize: 11,
    color: Colors.textSecondary,
    marginTop: 2,
  },
  editOpeningBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#EEF2FF',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: BorderRadius.sm,
  },
  editOpeningText: {
    fontSize: 11,
    fontWeight: '700',
    color: Colors.primary,
  },
  cashFlowLine: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  flowIconCol: {
    width: 28,
    alignItems: 'center',
    marginTop: 2,
  },
  flowLabel: {
    fontSize: 12,
    color: Colors.textSecondary,
    fontWeight: '600',
  },
  flowValBold: {
    fontSize: 15,
    fontWeight: '800',
    color: Colors.textPrimary,
    marginTop: 1,
  },
  flowDetailSub: {
    fontSize: 11,
    color: Colors.textMuted,
    marginTop: 2,
  },
  openingInputWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: Colors.primary,
    borderRadius: BorderRadius.sm,
    paddingHorizontal: 8,
    marginTop: 4,
    backgroundColor: '#FFFFFF',
    maxWidth: 160,
  },
  currencyPrefix: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.textSecondary,
    marginRight: 4,
  },
  openingInput: {
    flex: 1,
    fontSize: 14,
    fontWeight: '800',
    color: Colors.textPrimary,
    paddingVertical: 4,
  },
  divider: {
    height: 1,
    backgroundColor: '#E2E8F0',
    marginVertical: Spacing.sm,
  },
  expectedCashBox: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#EFF6FF',
    borderRadius: BorderRadius.md,
    padding: Spacing.md,
    borderWidth: 1,
    borderColor: '#BFDBFE',
  },
  expectedCashTitle: {
    fontSize: 13,
    fontWeight: '800',
    color: '#1E40AF',
  },
  expectedCashSub: {
    fontSize: 11,
    color: '#60A5FA',
    marginTop: 2,
  },
  expectedCashVal: {
    fontSize: 18,
    fontWeight: '900',
    color: '#1E3A8A',
  },
  clearBtn: {
    backgroundColor: '#F1F5F9',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: BorderRadius.sm,
  },
  clearBtnText: {
    fontSize: 11,
    color: Colors.textSecondary,
    fontWeight: '700',
  },
  denomTable: {
    gap: 6,
    marginVertical: Spacing.xs,
  },
  denomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  noteBadge: {
    width: 60,
    alignItems: 'center',
    paddingVertical: 5,
    borderRadius: BorderRadius.sm,
    borderWidth: 1,
  },
  noteBadgeText: {
    fontSize: 12,
    fontWeight: '800',
  },
  multSymbol: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.textMuted,
  },
  denomInput: {
    flex: 1,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: BorderRadius.sm,
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 10,
    paddingVertical: 6,
    fontSize: 14,
    fontWeight: '700',
    color: Colors.textPrimary,
    textAlign: 'center',
  },
  equalSymbol: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.textMuted,
  },
  denomSubtotalText: {
    width: 90,
    fontSize: 13,
    fontWeight: '800',
    color: Colors.textPrimary,
    textAlign: 'right',
  },
  countSummaryBox: {
    marginTop: Spacing.sm,
    paddingTop: Spacing.sm,
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
  },
  countLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 6,
  },
  countLineLabel: {
    fontSize: 13,
    fontWeight: '700',
    color: Colors.textPrimary,
  },
  countLineVal: {
    fontSize: 16,
    fontWeight: '900',
    color: Colors.primary,
  },
  varianceAlertBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: Spacing.sm,
    borderRadius: BorderRadius.md,
    marginTop: 4,
  },
  varianceMatch: {
    backgroundColor: '#DCFCE7',
    borderWidth: 1,
    borderColor: '#86EFAC',
  },
  varianceShort: {
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FECACA',
  },
  varianceSurplus: {
    backgroundColor: '#FFFBEB',
    borderWidth: 1,
    borderColor: '#FDE68A',
  },
  varianceAlertTitle: {
    fontSize: 12,
    fontWeight: '800',
  },
  addExpenseBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#DC2626',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: BorderRadius.full,
  },
  addExpenseBtnText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '700',
  },
  emptyExpenseBox: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: Spacing.lg,
    gap: 6,
  },
  emptyExpenseText: {
    fontSize: 12,
    color: '#94A3B8',
  },
  expenseItemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#F8FAFC',
  },
  expIconBadge: {
    width: 32,
    height: 32,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  expItemTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: Colors.textPrimary,
  },
  expItemSub: {
    fontSize: 11,
    color: Colors.textSecondary,
    marginTop: 2,
  },
  expItemAmount: {
    fontSize: 13,
    fontWeight: '800',
    color: '#DC2626',
  },
  delExpBtn: {
    padding: 6,
  },
  metricsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: Spacing.xs,
  },
  metricCell: {
    width: '48%',
    backgroundColor: '#F8FAFC',
    borderRadius: BorderRadius.md,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    padding: Spacing.sm,
  },
  metricCellLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: Colors.textSecondary,
  },
  metricCellVal: {
    fontSize: 14,
    fontWeight: '800',
    marginVertical: 2,
  },
  metricCellSub: {
    fontSize: 10,
    color: Colors.textMuted,
  },
  actionSection: {
    gap: 10,
    marginTop: Spacing.xs,
  },
  whatsappShareBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#16A34A',
    borderRadius: BorderRadius.md,
    paddingVertical: 12,
  },
  whatsappShareBtnText: {
    color: '#FFFFFF',
    fontWeight: '800',
    fontSize: 14,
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
    marginBottom: Spacing.md,
  },
  modalTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: Colors.textPrimary,
  },
  fieldSubLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: Colors.textSecondary,
    marginBottom: 4,
  },
  categoryChipsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginBottom: Spacing.sm,
  },
  categoryChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: BorderRadius.sm,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    backgroundColor: '#F8FAFC',
  },
  categoryChipText: {
    fontSize: 11,
    fontWeight: '700',
    color: Colors.textPrimary,
  },
  payMethodToggleRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: Spacing.sm,
  },
  payMethodBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 9,
    borderRadius: BorderRadius.md,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    backgroundColor: '#F8FAFC',
  },
  payMethodBtnActive: {
    backgroundColor: Colors.primary,
    borderColor: Colors.primary,
  },
  payMethodText: {
    fontSize: 12,
    fontWeight: '700',
    color: Colors.textPrimary,
  },
  payMethodTextActive: {
    color: '#FFFFFF',
  },
  modalActionsRow: {
    flexDirection: 'row',
    marginTop: Spacing.sm,
  },
  historyItemCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  historyDateTitle: {
    fontSize: 14,
    fontWeight: '800',
    color: Colors.textPrimary,
  },
  historyDateSub: {
    fontSize: 12,
    color: Colors.textSecondary,
    marginTop: 2,
  },
  historyVarianceText: {
    fontSize: 11,
    fontWeight: '700',
    marginTop: 2,
  },
  historyMatchText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#15803D',
    marginTop: 2,
  },
  viewDayTxBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 6,
    alignSelf: 'flex-start',
    backgroundColor: '#EEF2FF',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: BorderRadius.sm,
  },
  viewDayTxBtnText: {
    fontSize: 11,
    fontWeight: '700',
    color: Colors.primary,
  },
  lockNoticeBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#DCFCE7',
    borderWidth: 1,
    borderColor: '#86EFAC',
    borderRadius: BorderRadius.md,
    padding: Spacing.md,
    marginBottom: Spacing.md,
  },
  lockNoticeTitle: {
    fontSize: 14,
    fontWeight: '800',
    color: '#166534',
  },
  lockNoticeSub: {
    fontSize: 11,
    color: '#15803D',
    marginTop: 2,
    lineHeight: 16,
  },
  txShareHeaderBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#DCFCE7',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: BorderRadius.full,
  },
  txShareHeaderBtnText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#166534',
  },
  txSearchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: BorderRadius.md,
    paddingHorizontal: 10,
    paddingVertical: 6,
    marginVertical: Spacing.xs,
    gap: 6,
  },
  txSearchInput: {
    flex: 1,
    fontSize: 13,
    color: Colors.textPrimary,
    padding: 0,
  },
  txFilterScroll: {
    marginVertical: 4,
  },
  txFilterContainer: {
    gap: 6,
    paddingVertical: 2,
  },
  txFilterPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: BorderRadius.full,
    backgroundColor: '#F1F5F9',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  txFilterPillActive: {
    backgroundColor: Colors.primary,
    borderColor: Colors.primary,
  },
  txFilterPillText: {
    fontSize: 11,
    fontWeight: '700',
    color: Colors.textSecondary,
  },
  txFilterPillTextActive: {
    color: '#FFFFFF',
  },
  txListWrap: {
    marginTop: Spacing.xs,
    gap: 4,
  },
  txRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#F8FAFC',
  },
  txMethodBadge: {
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 6,
    minWidth: 42,
    alignItems: 'center',
  },
  txMethodBadgeText: {
    fontSize: 10,
    fontWeight: '800',
  },
  txPartyName: {
    fontSize: 13,
    fontWeight: '700',
    color: Colors.textPrimary,
    flex: 1,
    marginRight: 8,
  },
  txAmount: {
    fontSize: 14,
    fontWeight: '800',
  },
  txTypeSub: {
    fontSize: 11,
    color: Colors.textSecondary,
    flex: 1,
  },
  txTimeText: {
    fontSize: 10,
    color: Colors.textMuted,
  },
  lockedBottomBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#DCFCE7',
    borderWidth: 1,
    borderColor: '#86EFAC',
    borderRadius: BorderRadius.md,
    padding: Spacing.md,
  },
  lockedBottomBarTitle: {
    fontSize: 14,
    fontWeight: '800',
    color: '#166534',
  },
  lockedBottomBarSub: {
    fontSize: 11,
    color: '#15803D',
    marginTop: 2,
  },
});
