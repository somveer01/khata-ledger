import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { ExpoSpeechRecognitionModule } from 'expo-speech-recognition';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Alert,
  Modal,
  FlatList,
  Platform,
} from 'react-native';
import { useNavigation, useRoute, useFocusEffect } from '@react-navigation/native';
import { Header } from '../../components/Header';
import { DatePickerField } from '../../components/DatePickerField';
import { Input } from '../../components/Input';
import { Button } from '../../components/Button';
import { Card } from '../../components/Card';
import { Badge } from '../../components/Badge';
import { Colors, Spacing, Typography, BorderRadius } from '../../constants/theme';
import { useApp } from '../../context/AppContext';
import { t } from '../../i18n';
import { toPaise, toRupees, formatCurrency } from '../../utils/money';
import { getTodayIST, formatDisplayDate, addDaysToDate } from '../../utils/date';
import { DataRepository } from '../../services/db';
import { Customer, Transaction, PaymentMethod, Product } from '../../types';
import { ProductPickerModal } from '../../components/ProductPickerModal';
import { BarcodeScannerModal } from '../../components/BarcodeScannerModal';
import { confirmAction, showAlert } from '../../utils/dialog';
import { Ionicons } from '@expo/vector-icons';

type EntryMode = 'CREDIT' | 'PAYMENT';

export const AddEntryScreen: React.FC = () => {
  const navigation = useNavigation<any>();
  const route = useRoute<any>();
  const { business, language, refreshAllData, isAuthenticated, guardAction, dataVersion } = useApp();

  const preselectedCustomer: Customer | undefined = route.params?.customer;
  const editingTransaction: Transaction | undefined = route.params?.editingTransaction;
  const isEditing = !!editingTransaction;
  const initialMode: EntryMode =
    editingTransaction
      ? (editingTransaction.type === 'CREDIT_SALE' ? 'CREDIT' : 'PAYMENT')
      : route.params?.initialMode ||
        (route.name === 'ReceivePayment' ? 'PAYMENT' : 'CREDIT');

  const [mode, setMode] = useState<EntryMode>(initialMode);
  const [isCounterSale, setIsCounterSale] = useState<boolean>(
    route.params?.isCounterSale || editingTransaction?.isCounterSale || false
  );
  const [counterCustomerName, setCounterCustomerName] = useState<string>(
    editingTransaction?.counterCustomerName || ''
  );
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(
    preselectedCustomer || null
  );
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [customerModalVisible, setCustomerModalVisible] = useState(false);
  const [searchCust, setSearchCust] = useState('');
  const [productPickerVisible, setProductPickerVisible] = useState(false);
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
  const [barcodeScannerVisible, setBarcodeScannerVisible] = useState(false);
  const [unregisteredModalVisible, setUnregisteredModalVisible] = useState(false);
  const [pendingBarcode, setPendingBarcode] = useState('');
  const [linkPickerVisible, setLinkPickerVisible] = useState(false);

  const formatCleanProductDescription = (prod: Product): string => {
    const brand = (prod.brandName || '').trim();
    let name = (prod.productName || '').trim();
    const pack = (prod.packSize || '').trim();

    const nameLower = name.toLowerCase();
    const brandLower = brand.toLowerCase();
    const packClean = pack.toLowerCase().replace(/\s+/g, '');
    const nameClean = nameLower.replace(/\s+/g, '');

    let result = name;

    // Prepend brand if not already in product name
    if (brand && !nameLower.includes(brandLower)) {
      result = `${brand} ${result}`;
    }

    // Append pack size if not already in product name
    if (pack && !nameClean.includes(packClean)) {
      result = `${result} ${pack}`;
    }

    return result.trim();
  };

  const handleSelectProduct = (prod: Product) => {
    setSelectedProduct(prod);
    const cleanDesc = formatCleanProductDescription(prod);
    setDescription(cleanDesc);
    if (prod.unit) {
      setUnit(prod.unit);
    }
    if (prod.sellingRatePaise) {
      setRate((prod.sellingRatePaise / 100).toString());
    }
    if (!quantity || quantity === '0') {
      setQuantity('1');
    }
  };

  const handleClearSelectedProduct = () => {
    setSelectedProduct(null);
  };

  const handleBarcodeScanned = async (scannedBarcode: string) => {
    if (!business) return;
    const clean = scannedBarcode.trim();
    if (!clean) return;

    const prod = await DataRepository.getProductByBarcode(business.id, clean);
    if (prod) {
      if (selectedProduct && selectedProduct.id === prod.id) {
        const currentQ = parseFloat(quantity) || 1;
        setQuantity(String(currentQ + 1));
      } else {
        handleSelectProduct(prod);
      }
    } else {
      setPendingBarcode(clean);
      setUnregisteredModalVisible(true);
    }
  };

  const handleLinkProduct = async (productToLink: Product) => {
    if (!business || !pendingBarcode) return;
    setLinkPickerVisible(false);
    const res = await DataRepository.linkProductBarcode(business.id, productToLink.id, pendingBarcode);
    if (res.success && res.product) {
      handleSelectProduct(res.product);
      showAlert(
        language === 'hi' ? 'बारकोड लिंक हुआ' : 'Barcode Linked',
        language === 'hi'
          ? `बारकोड ${pendingBarcode} अब "${res.product.productName}" से लिंक हो गया है।`
          : `Barcode ${pendingBarcode} is now linked to "${res.product.productName}".`,
        undefined,
        'success'
      );
    } else {
      showAlert(language === 'hi' ? 'त्रुटि' : 'Error', res.error || 'Failed to link barcode', undefined, 'danger');
    }
    setPendingBarcode('');
  };

  // Common fields
  const [date, setDate] = useState(
    editingTransaction?.date ? editingTransaction.date.substring(0, 10) : getTodayIST()
  );
  const [dueDate, setDueDate] = useState<string>(
    editingTransaction?.dueDate || addDaysToDate(getTodayIST(), 15)
  );
  const [refNumber, setRefNumber] = useState(editingTransaction?.referenceNumber || '');
  const [notes, setNotes] = useState(editingTransaction?.notes || '');
  const [loading, setLoading] = useState(false);

  // Credit (Udhaar / Sale) specific fields
  const [description, setDescription] = useState(
    editingTransaction?.type === 'CREDIT_SALE' ? editingTransaction.description : ''
  );
  const [quantity, setQuantity] = useState(
    editingTransaction?.quantity ? String(editingTransaction.quantity) : '1'
  );
  const [unit, setUnit] = useState(editingTransaction?.unit || 'kg');
  const [rate, setRate] = useState(
    editingTransaction?.ratePaise ? (editingTransaction.ratePaise / 100).toString() : ''
  );
  const [manualAmount, setManualAmount] = useState(
    editingTransaction?.type === 'CREDIT_SALE'
      ? (editingTransaction.amountPaise / 100).toString()
      : ''
  );
  const [receivedAmount, setReceivedAmount] = useState(
    editingTransaction?.receivedAmountPaise
      ? (editingTransaction.receivedAmountPaise / 100).toString()
      : ''
  );
  const [salePaymentMethod, setSalePaymentMethod] = useState<PaymentMethod>('CASH');

  // Payment specific fields
  const [paymentAmount, setPaymentAmount] = useState(
    editingTransaction?.type === 'PAYMENT'
      ? (editingTransaction.amountPaise / 100).toString()
      : ''
  );
  const [discountAmount, setDiscountAmount] = useState(
    editingTransaction?.discountPaise
      ? (editingTransaction.discountPaise / 100).toString()
      : ''
  );
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>(
    editingTransaction?.paymentMethod || 'CASH'
  );

  const [isListening, setIsListening] = useState(false);
  const webRecognitionRef = useRef<any>(null);

  useEffect(() => {
    if (Platform.OS !== 'web') {
      const startSub = ExpoSpeechRecognitionModule.addListener('start', () => setIsListening(true));
      const endSub = ExpoSpeechRecognitionModule.addListener('end', () => setIsListening(false));
      const errorSub = ExpoSpeechRecognitionModule.addListener('error', (event) => {
        setIsListening(false);
        console.log('error code:', event.error, 'error message:', event.message);
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          showAlert(
            t('error', language), 
            language === 'hi' 
              ? 'माइक की अनुमति नहीं मिली! कृपया मोबाइल सेटिंग्स (Settings -> Apps -> Ledger -> Permissions) में जाकर Microphone को Allow करें।' 
              : 'Microphone permission denied! Please allow mic in Settings -> Apps -> Ledger -> Permissions.', 
            undefined, 
            'danger'
          );
        } else if (event.error === 'network') {
          showAlert(
            t('error', language), 
            language === 'hi' ? 'इंटरनेट कनेक्शन नहीं है। बोलकर टाइप करने के लिए इंटरनेट ज़रूरी है।' : 'Network error. Speech recognition requires internet.', 
            undefined, 
            'danger'
          );
        } else if (event.error !== 'no-speech' && event.error !== 'aborted') {
          showAlert(t('error', language), event.message || event.error, undefined, 'warning');
        }
      });
      const resultSub = ExpoSpeechRecognitionModule.addListener('result', (event) => {
        const transcript = event.results[0]?.transcript || '';
        if (transcript) {
          setDescription((prev) => prev ? prev + ' ' + transcript : transcript);
        }
      });

      return () => {
        startSub.remove();
        endSub.remove();
        errorSub.remove();
        resultSub.remove();
      };
    }
  }, [language]);

  const handleMicPress = async () => {
    if (isListening) {
      if (Platform.OS === 'web') {
        if (webRecognitionRef.current) {
          try {
            webRecognitionRef.current.stop();
          } catch {}
          webRecognitionRef.current = null;
        }
      } else {
        ExpoSpeechRecognitionModule.stop();
      }
      setIsListening(false);
      return;
    }

    if (Platform.OS === 'web') {
      const SpeechRecognitionClass =
        (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;

      if (!SpeechRecognitionClass) {
        showAlert(
          t('error', language),
          language === 'hi'
            ? 'आपका ब्राउज़र बोलकर टाइप करने की सुविधा को सपोर्ट नहीं करता। कृपया Google Chrome ब्राउज़र में खोलें।'
            : 'Speech recognition not supported in this browser. Please open in Google Chrome.',
          undefined,
          'warning'
        );
        return;
      }

      // Detect if app is running in installed Android home-screen / PWA (WebAPK) mode
      const isStandalone =
        typeof window !== 'undefined' &&
        ((window.navigator as any).standalone === true ||
          (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches));

      if (isStandalone) {
        confirmAction(
          language === 'hi' ? 'Chrome में बोलकर लिखें' : 'Use Voice Typing in Chrome',
          language === 'hi'
            ? 'Android सुरक्षा नियमों के अनुसार Google होम-स्क्रीन ऐप में बोलकर लिखने की अनुमति नहीं देता (Google इसे ब्लॉक करता है)।\n\nलेकिन Google Chrome ब्राउज़र में माइक 100% चालू है!\n\nक्या आप अभी इसे Chrome में खोलना चाहते हैं?'
            : 'Due to Android security restrictions, Google blocks voice typing in installed home-screen apps.\n\nHowever, the microphone works 100% inside Google Chrome!\n\nWould you like to open it in Chrome now?',
          () => {
            if (typeof window !== 'undefined') {
              window.location.href =
                'intent://somveer01.github.io/khata-ledger/#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=https%3A%2F%2Fsomveer01.github.io%2Fkhata-ledger%2F;end';
            }
          },
          language === 'hi' ? 'Chrome में खोलें' : 'Open in Chrome',
          language === 'hi' ? 'रद्द करें' : 'Cancel',
          'info'
        );
        return;
      }

      // Check if permission has already been granted previously
      const MIC_PERM_KEY = '@khata_mic_perm_v1';
      let hasPermission = false;
      try {
        if (typeof window !== 'undefined' && window.localStorage) {
          hasPermission = window.localStorage.getItem(MIC_PERM_KEY) === 'granted';
        }
      } catch {}

      if (!hasPermission) {
        if (typeof navigator !== 'undefined' && navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
          try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            stream.getTracks().forEach((track) => track.stop());
            if (typeof window !== 'undefined' && window.localStorage) {
              window.localStorage.setItem(MIC_PERM_KEY, 'granted');
            }
            showAlert(
              language === 'hi' ? 'माइक अनुमति मिल गई!' : 'Permission Granted!',
              language === 'hi'
                ? 'माइक की अनुमति सफलतापूर्वक मिल गई है। अब बोलकर लिखने के लिए माइक बटन पर टैप करें।'
                : 'Microphone permission granted! Now tap the mic button to start speaking.',
              undefined,
              'success'
            );
            return;
          } catch (permErr: any) {
            console.warn('getUserMedia permission denied:', permErr);
            const isHindi = language === 'hi';
            const errMsg = isHindi
              ? 'माइक की अनुमति (Permission) बंद है!\n\nअनुमति चालू करने के आसान तरीके:\n\n1. Chrome ऐप खोलें ➔ ऊपर 3 डॉट्स (⋮) ➔ Settings (सेटिंग्स) ➔ Site settings (साइट सेटिंग्स) ➔ Microphone ➔ somveer01.github.io पर टैप करें और "Allow" (अनुमति दें) चुनें।\n\n2. या फोन Settings ➔ Apps ➔ Chrome ➔ Permissions ➔ Microphone को "Allow" करें।'
              : 'Microphone permission is blocked!\n\nEasy ways to allow it:\n\n1. Open Chrome app ➔ tap 3 dots (⋮) ➔ Settings ➔ Site settings ➔ Microphone ➔ tap "somveer01.github.io" and select "Allow".\n\n2. Or Phone Settings ➔ Apps ➔ Chrome ➔ Permissions ➔ Microphone ➔ select "Allow".';
            showAlert(t('error', language), errMsg, undefined, 'danger');
            return;
          }
        }
      }

      // Permission is already granted! Hardware is released and idle.
      if (webRecognitionRef.current) {
        try {
          webRecognitionRef.current.abort();
        } catch {}
        webRecognitionRef.current = null;
      }

      try {
        const recognition = new SpeechRecognitionClass();
        recognition.lang = language === 'hi' ? 'hi-IN' : 'en-IN';
        recognition.continuous = false;
        recognition.interimResults = true;
        recognition.maxAlternatives = 1;

        recognition.onstart = () => {
          setIsListening(true);
        };

        recognition.onend = () => {
          setIsListening(false);
          webRecognitionRef.current = null;
        };

        recognition.onerror = (event: any) => {
          setIsListening(false);
          webRecognitionRef.current = null;
          console.warn('Speech recognition error:', event.error);

          if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
            try {
              if (typeof window !== 'undefined' && window.localStorage) {
                window.localStorage.removeItem(MIC_PERM_KEY);
              }
            } catch {}
            const isHindi = language === 'hi';
            const errMsg = isHindi
              ? 'माइक की अनुमति (Permission) बंद है!\n\nअनुमति चालू करने के आसान तरीके:\n\n1. Chrome ऐप खोलें ➔ ऊपर 3 डॉट्स (⋮) ➔ Settings (सेटिंग्स) ➔ Site settings (साइट सेटिंग्स) ➔ Microphone ➔ somveer01.github.io पर टैप करें और "Allow" (अनुमति दें) चुनें।\n\n2. या फोन Settings ➔ Apps ➔ Chrome ➔ Permissions ➔ Microphone को "Allow" करें।'
              : 'Microphone permission is blocked!\n\nEasy ways to allow it:\n\n1. Open Chrome app ➔ tap 3 dots (⋮) ➔ Settings ➔ Site settings ➔ Microphone ➔ tap "somveer01.github.io" and select "Allow".\n\n2. Or Phone Settings ➔ Apps ➔ Chrome ➔ Permissions ➔ Microphone ➔ select "Allow".';
            showAlert(t('error', language), errMsg, undefined, 'danger');
          } else if (event.error === 'network') {
            showAlert(
              t('error', language),
              language === 'hi'
                ? 'इंटरनेट कनेक्शन नहीं है। बोलकर टाइप करने के लिए इंटरनेट ज़रूरी है।'
                : 'Network error. Speech recognition requires an internet connection.',
              undefined,
              'danger'
            );
          } else if (event.error === 'audio-capture') {
            showAlert(
              t('error', language),
              language === 'hi'
                ? 'माइक्रोफोन नहीं मिला या किसी अन्य ऐप द्वारा उपयोग में है।'
                : 'No microphone was found or it is currently in use by another app.',
              undefined,
              'warning'
            );
          } else if (event.error === 'no-speech') {
            showAlert(
              language === 'hi' ? 'आवाज़ नहीं मिली' : 'No speech detected',
              language === 'hi' ? 'माइक के पास आकर स्पष्ट बोलें।' : 'Please speak clearly closer to the microphone.',
              undefined,
              'info'
            );
          } else if (event.error !== 'aborted') {
            showAlert(
              t('error', language),
              language === 'hi' ? `माइक एरर: ${event.error}` : `Mic error: ${event.error}`,
              undefined,
              'warning'
            );
          }
        };

        recognition.onresult = (event: any) => {
          let transcript = '';
          for (let i = 0; i < event.results.length; i++) {
            transcript += event.results[i][0].transcript;
          }
          if (transcript) {
            setDescription(transcript);
          }
        };

        webRecognitionRef.current = recognition;
        // MUST be called synchronously within the user gesture without any preceding await/sleep
        recognition.start();
      } catch (err: any) {
        setIsListening(false);
        webRecognitionRef.current = null;
        console.error('Speech API init error:', err);
        showAlert(
          t('error', language),
          language === 'hi'
            ? `माइक शुरू करने में समस्या आई: ${err?.message || err}`
            : `Failed to start mic: ${err?.message || err}`,
          undefined,
          'danger'
        );
      }
      return;
    }

    // Native Android/iOS (APK build)
    (async () => {
      try {
        const hasPermissions = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
        if (!hasPermissions.granted) {
          showAlert(
            t('error', language), 
            language === 'hi' 
              ? 'माइक की अनुमति नहीं मिली! कृपया मोबाइल सेटिंग्स (Settings -> Apps -> Ledger -> Permissions) में जाकर Microphone को Allow करें।' 
              : 'Microphone permission denied! Please allow mic in Settings -> Apps -> Ledger -> Permissions.', 
              undefined, 
              'danger'
            );
          return;
        }

        ExpoSpeechRecognitionModule.start({
          lang: 'hi-IN',
          interimResults: false,
          maxAlternatives: 1,
          requiresOnDeviceRecognition: false,
          addsPunctuation: false,
        });
      } catch (error) {
        console.error('Mic error:', error);
        showAlert(t('error', language), language === 'hi' ? 'माइक शुरू करने में समस्या आई।' : 'Failed to start mic.', undefined, 'warning');
        setIsListening(false);
      }
    })();
  };

  const loadCustomers = useCallback(async () => {
    if (!business) return;
    if (isCounterSale) {
      const counterCust = await DataRepository.getOrCreateCounterCustomer(business.id);
      setSelectedCustomer(counterCust);
      return;
    }
    const list = await DataRepository.getCustomers(business.id);
    const active = list.filter((c) => c.status !== 'INACTIVE');
    setCustomers(active);

    setSelectedCustomer((prev) => {
      if (editingTransaction) {
        return active.find((c) => c.id === editingTransaction.customerId) || prev || (active.length > 0 ? active[0] : null);
      }
      if (prev && !prev.id.includes('_counter_cash')) {
        const updated = active.find((c) => c.id === prev.id);
        return updated || (active.length > 0 ? active[0] : null);
      }
      if (preselectedCustomer) {
        const found = active.find((c) => c.id === preselectedCustomer.id);
        if (found) return found;
      }
      if (mode === 'PAYMENT') {
        const dueCust = active.find((c) => (c.currentBalancePaise || 0) > 0);
        return dueCust || (active.length > 0 ? active[0] : null);
      }
      return active.length > 0 ? active[0] : null;
    });
  }, [business, mode, editingTransaction, preselectedCustomer, isCounterSale]);

  useEffect(() => {
    loadCustomers();
  }, [loadCustomers, dataVersion]);

  useFocusEffect(
    useCallback(() => {
      loadCustomers();
    }, [loadCustomers])
  );

  // Udhaar computed amount
  const computedCreditTotal = () => {
    const q = parseFloat(quantity);
    const r = parseFloat(rate);
    if (!isNaN(q) && !isNaN(r) && q > 0 && r > 0) {
      return (q * r).toFixed(2);
    }
    return manualAmount;
  };

  const finalCreditAmount = computedCreditTotal();

  // Payment calculations
  const currentDuePaise = selectedCustomer?.currentBalancePaise || 0;
  const paymentAmountPaise = toPaise(paymentAmount || 0);
  const discountAmountPaise = toPaise(discountAmount || 0);
  const totalSettledPaise = paymentAmountPaise + discountAmountPaise;
  const remainingBalancePaise = currentDuePaise - totalSettledPaise;

  const setFullDueAmount = () => {
    if (currentDuePaise > 0) {
      setPaymentAmount(toRupees(currentDuePaise).toString());
      setDiscountAmount('');
    }
  };

  // Submission handler
  const handleSaveEntry = async () => {
    if (!isAuthenticated) {
      guardAction(() => handleSaveEntry());
      return;
    }

    if (!business) {
      showAlert(t('error', language), language === 'hi' ? 'बिजनेस लोड नहीं हुआ' : 'Business not loaded', undefined, 'danger');
      return;
    }

    let targetCust = selectedCustomer;
    if (isCounterSale && (!targetCust || !targetCust.id.includes('_counter_cash'))) {
      targetCust = await DataRepository.getOrCreateCounterCustomer(business.id);
      setSelectedCustomer(targetCust);
    }

    if (!targetCust) {
      showAlert(
        t('error', language), 
        language === 'hi' ? 'कृपया ग्राहक चुनें!' : 'Please select a customer!', 
        undefined, 
        'warning'
      );
      return;
    }

    if (mode === 'CREDIT') {
      const amountNum = parseFloat(finalCreditAmount);
      if (isNaN(amountNum) || amountNum <= 0) {
        showAlert(
          t('error', language), 
          language === 'hi' ? 'कृपया कुल राशि (Total Amount) भरें!' : 'Please enter a valid total amount!', 
          undefined, 
          'warning'
        );
        return;
      }
      if (!description.trim()) {
        showAlert(
          t('error', language), 
          language === 'hi' ? 'कृपया सामान का नाम भरें! (जैसे: बीज, खाद)' : 'Please enter item description! (e.g. Seeds, Fertilizer)', 
          undefined, 
          'warning'
        );
        return;
      }

      const receivedNum = isCounterSale ? amountNum : parseFloat(receivedAmount);
      const hasReceived = isCounterSale ? true : (!isNaN(receivedNum) && receivedNum > 0);
      const receivedPaise = hasReceived ? toPaise(receivedNum) : 0;

      setLoading(true);
      try {
        const amountPaise = toPaise(amountNum);
        const ratePaise = rate ? toPaise(parseFloat(rate)) : undefined;
        const qtyNum = quantity ? parseFloat(quantity) : undefined;

        if (isEditing && editingTransaction) {
          const updatedTx: Transaction = {
            ...editingTransaction,
            customerId: targetCust.id,
            amountPaise,
            receivedAmountPaise: hasReceived ? receivedPaise : undefined,
            dueDate: isCounterSale ? undefined : (dueDate || undefined),
            description: description.trim(),
            quantity: qtyNum,
            unit: qtyNum ? unit : undefined,
            ratePaise,
            notes: notes.trim() || undefined,
            date,
            isCounterSale,
            counterCustomerName: isCounterSale ? (counterCustomerName.trim() || undefined) : undefined,
          };
          const result = await DataRepository.updateTransaction(updatedTx);
          await refreshAllData();
          setLoading(false);
          if (result.success) {
            showAlert(
              t('entryUpdatedSuccess', language),
              `${targetCust.name}: ${formatCurrency(amountPaise)}\n${t('currentOutstanding', language)}: ${formatCurrency(result.newBalancePaise)}`,
              () => navigation.goBack(),
              'success'
            );
          } else {
            showAlert(t('error', language), result.error || 'Error updating credit transaction', undefined, 'danger');
          }
          return;
        }

        const tx: Transaction = {
          id: `tx_${Date.now()}`,
          businessId: business!.id,
          customerId: targetCust.id,
          type: 'CREDIT_SALE',
          amountPaise,
          receivedAmountPaise: hasReceived ? receivedPaise : undefined,
          dueDate: isCounterSale ? undefined : (dueDate || undefined),
          description: description.trim(),
          quantity: qtyNum,
          unit: qtyNum ? unit : undefined,
          ratePaise,
          paymentMethod: isCounterSale ? salePaymentMethod : (hasReceived ? salePaymentMethod : undefined),
          notes: notes.trim() || undefined,
          date,
          createdAt: new Date().toISOString(),
          isCounterSale,
          counterCustomerName: isCounterSale ? (counterCustomerName.trim() || undefined) : undefined,
          idempotencyKey: `idemp_udhaar_${Date.now()}_${Math.random().toString(36).substring(7)}`,
        };

        const txBatch: Transaction[] = [tx];
        if (hasReceived) {
          const payTx: Transaction = {
            id: `tx_pay_${Date.now() + 1}`,
            businessId: business!.id,
            customerId: targetCust.id,
            type: 'PAYMENT',
            amountPaise: receivedPaise,
            paymentMethod: salePaymentMethod,
            description:
              isCounterSale
                ? (language === 'hi'
                    ? `काउंटर नकद बिक्री (${description.trim()}${counterCustomerName.trim() ? ` - ${counterCustomerName.trim()}` : ''})`
                    : `Counter Cash Sale (${description.trim()})`)
                : (language === 'hi'
                    ? `बिक्री के समय भुगतान प्राप्त (${description.trim()})`
                    : `Payment at sale (${description.trim()})`),
            referenceNumber: tx.id,
            notes: notes.trim() || undefined,
            date,
            createdAt: new Date(Date.now() + 500).toISOString(),
            isCounterSale,
            counterCustomerName: isCounterSale ? (counterCustomerName.trim() || undefined) : undefined,
            idempotencyKey: `idemp_pay_sale_${tx.id}`,
          };
          txBatch.push(payTx);
        }

        const batchResult = await DataRepository.recordTransactionsBatch(txBatch);
        const result = {
          success: batchResult.success,
          transaction: batchResult.transactions[0] || tx,
          newBalancePaise: batchResult.newBalancePaise,
          error: batchResult.error,
          syncWarning: batchResult.syncWarning,
        };
        const finalBalancePaise = batchResult.newBalancePaise;

        refreshAllData().catch(() => {});
        setLoading(false);

        if (result.success) {
          if (isCounterSale) {
            confirmAction(
              language === 'hi' ? '⚡ काउंटर बिक्री सफल! ✅' : '⚡ Counter Sale Recorded! ✅',
              `${language === 'hi' ? 'ग्राहक' : 'Customer'}: ${counterCustomerName.trim() || (language === 'hi' ? 'फुटकर ग्राहक' : 'Walk-in')}\n${t('totalAmount', language)}: ${formatCurrency(amountPaise)} (${salePaymentMethod === 'UPI' ? 'UPI' : (language === 'hi' ? 'नकद' : 'Cash')})\n\n${language === 'hi' ? '✓ गल्ले में जोड़ दिया गया है।' : '✓ Successfully added to daily cash drawer.'}`,
              () => {
                navigation.goBack();
              },
              language === 'hi' ? 'ठीक है (वापस जाएं)' : 'Done',
              language === 'hi' ? 'अगली काउंटर बिक्री' : 'Next Sale',
              'success',
              () => {
                // Reset form for next counter sale
                setCounterCustomerName('');
                setDescription('');
                setQuantity('1');
                setRate('');
                setManualAmount('');
                setReceivedAmount('');
                setNotes('');
                setSelectedProduct(null);
              }
            );
            return;
          }

          let summaryDetails = `${targetCust.name}\n${t('totalAmount', language)}: ${formatCurrency(amountPaise)}`;
          if (hasReceived) {
            summaryDetails += `\n${t('receivedPaymentAtSale', language)}: ${formatCurrency(receivedPaise)}`;
            summaryDetails += `\n${t('netBalanceAddedToLedger', language)}: ${formatCurrency(amountPaise - receivedPaise)}`;
          }
          summaryDetails += `\n${t('currentOutstanding', language)}: ${formatCurrency(finalBalancePaise)}`;

          confirmAction(
            language === 'hi' ? 'बिक्री प्रविष्टि दर्ज की गई' : 'Sale Entry Recorded Successfully',
            summaryDetails,
            () => {
              navigation.replace('CustomerLedger', {
                customer: {
                  ...targetCust,
                  currentBalancePaise: finalBalancePaise,
                },
              });
            },
            t('viewLedgerBtn', language),
            t('addNewBtn', language),
            'success',
            () => {
              // Reset form for next entry
              setDescription('');
              setQuantity('1');
              setRate('');
              setManualAmount('');
              setReceivedAmount('');
              setNotes('');
            }
          );
        } else {
          Alert.alert(t('error', language), result.error || 'Error saving credit transaction');
        }
      } catch (err: any) {
        setLoading(false);
        Alert.alert(t('error', language), err.message);
      }
    } else {
      // Payment mode
      const amountNum = parseFloat(paymentAmount);
      if (isNaN(amountNum) || amountNum <= 0) {
        Alert.alert(t('error', language), t('enterValidAmount', language));
        return;
      }

      setLoading(true);
      try {
        if (isEditing && editingTransaction) {
          const updatedTx: Transaction = {
            ...editingTransaction,
            customerId: targetCust.id,
            amountPaise: paymentAmountPaise,
            discountPaise: discountAmountPaise > 0 ? discountAmountPaise : undefined,
            description: discountAmountPaise > 0
              ? `${notes.trim() || (language === 'hi' ? 'भुगतान प्राप्त' : 'Payment Received')} (${t('discountBadge', language)}: ${formatCurrency(discountAmountPaise)})`
              : notes.trim() || (language === 'hi' ? 'भुगतान प्राप्त (जमा)' : 'Payment Received'),
            paymentMethod,
            referenceNumber: refNumber.trim() || undefined,
            notes: notes.trim() || undefined,
            date,
          };
          const result = await DataRepository.updateTransaction(updatedTx);
          await refreshAllData();
          setLoading(false);
          if (result.success) {
            showAlert(
              t('entryUpdatedSuccess', language),
              `${targetCust.name}: ${formatCurrency(paymentAmountPaise)}\n${t('currentOutstanding', language)}: ${formatCurrency(result.newBalancePaise)}`,
              () => navigation.goBack(),
              'success'
            );
          } else {
            showAlert(t('error', language), result.error || 'Error updating payment', undefined, 'danger');
          }
          return;
        }

        const tx: Transaction = {
          id: `tx_pay_${Date.now()}`,
          businessId: business!.id,
          customerId: targetCust.id,
          type: 'PAYMENT',
          amountPaise: paymentAmountPaise,
          discountPaise: discountAmountPaise > 0 ? discountAmountPaise : undefined,
          description: discountAmountPaise > 0
            ? `${notes.trim() || (language === 'hi' ? 'भुगतान प्राप्त' : 'Payment Received')} (${t('discountBadge', language)}: ${formatCurrency(discountAmountPaise)})`
            : notes.trim() || (language === 'hi' ? 'भुगतान प्राप्त (जमा)' : 'Payment Received'),
          paymentMethod,
          referenceNumber: refNumber.trim() || undefined,
          notes: notes.trim() || undefined,
          date,
          createdAt: new Date().toISOString(),
          idempotencyKey: `idemp_pay_${Date.now()}_${Math.random().toString(36).substring(7)}`,
        };

        const result = await DataRepository.recordTransaction(tx);
        refreshAllData().catch(() => {});
        setLoading(false);

        if (result.success) {
          navigation.replace('Receipt', {
            customer: {
              ...targetCust,
              currentBalancePaise: result.newBalancePaise,
            },
            transaction: result.transaction,
            previousBalancePaise: currentDuePaise,
          });
        } else {
          Alert.alert(t('error', language), result.error || 'Error recording payment');
        }
      } catch (err: any) {
        setLoading(false);
        Alert.alert(t('error', language), err.message);
      }
    }
  };

  const handleDeleteTransaction = () => {
    if (!editingTransaction || !business) return;
    confirmAction(
      t('deleteEntry', language),
      t('deleteEntryConfirm', language),
      async () => {
        setLoading(true);
        const res = await DataRepository.deleteTransaction(business.id, editingTransaction.id);
        refreshAllData().catch(() => {});
        setLoading(false);
        if (res.success) {
          showAlert(
            t('success', language),
            t('entryDeletedSuccess', language),
            () => navigation.goBack(),
            'success'
          );
        } else {
          showAlert(t('error', language), res.error || 'Failed to delete transaction', undefined, 'danger');
        }
      },
      t('delete', language),
      t('cancel', language)
    );
  };

  const methods: { id: PaymentMethod; labelKey: keyof typeof import('../../i18n').translations.en; icon: keyof typeof Ionicons.glyphMap }[] = [
    { id: 'CASH', labelKey: 'cash', icon: 'cash-outline' },
    { id: 'UPI', labelKey: 'upi', icon: 'qr-code-outline' },
    { id: 'BANK_TRANSFER', labelKey: 'bankTransfer', icon: 'business-outline' },
    { id: 'CHEQUE', labelKey: 'cheque', icon: 'document-text-outline' },
    { id: 'OTHER', labelKey: 'other', icon: 'ellipsis-horizontal-outline' },
  ];

  const commonUnits = ['kg', 'bag', 'litre', 'pkt', 'pc', 'quintal'];
  const availableUnits = useMemo(() => {
    const base = ['kg', 'bag', 'litre', 'pkt', 'pc', 'Bottle', 'quintal'];
    if (unit && !base.includes(unit)) {
      return [unit, ...base];
    }
    return base;
  }, [unit]);

  const filteredModalCusts = customers.filter(
    (c) =>
      c.name.toLowerCase().includes(searchCust.toLowerCase()) ||
      c.mobile.includes(searchCust) ||
      (c.villageName && c.villageName.toLowerCase().includes(searchCust))
  );

  return (
    <View style={styles.screen}>
      <Header
        title={
          isCounterSale
            ? (language === 'hi' ? '⚡ त्वरित काउंटर बिक्री' : '⚡ Quick Counter Sale')
            : isEditing
            ? (mode === 'CREDIT' ? t('editSaleEntry', language) : t('editPayment', language))
            : (mode === 'CREDIT' ? t('addSaleEntry', language) : t('receivePayment', language))
        }
        subtitle={
          isCounterSale
            ? (language === 'hi' ? 'फुटकर नकद/UPI बिक्री • गल्ला मिलान' : 'Walk-in Cash Sale • Cash Drawer')
            : mode === 'CREDIT' ? t('giveCreditDesc', language) : t('receivePaymentDesc', language)
        }
        showBack
        onBack={() => navigation.goBack()}
      />

      <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
        {/* Sale Type Switcher: Farmer Account vs Quick Counter Sale */}
        {!isEditing && (
          <View style={styles.saleTypeSwitcher}>
            <TouchableOpacity
              style={[styles.saleTypeTab, !isCounterSale && styles.saleTypeTabActive]}
              onPress={async () => {
                setIsCounterSale(false);
                if (business) {
                  const list = await DataRepository.getCustomers(business.id);
                  const active = list.filter((c) => c.status !== 'INACTIVE' && !c.id.includes('_counter_cash'));
                  if (active.length > 0) setSelectedCustomer(active[0]);
                }
              }}
              activeOpacity={0.8}
            >
              <Ionicons name="person-outline" size={15} color={!isCounterSale ? Colors.primary : Colors.textSecondary} />
              <Text style={[styles.saleTypeText, !isCounterSale && styles.saleTypeTextActive]}>
                {language === 'hi' ? '👤 किसान खाता (उधार/जमा)' : '👤 Farmer Account'}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.saleTypeTab, isCounterSale && styles.saleTypeTabCounterActive]}
              onPress={async () => {
                setIsCounterSale(true);
                setMode('CREDIT');
                if (business) {
                  const c = await DataRepository.getOrCreateCounterCustomer(business.id);
                  setSelectedCustomer(c);
                }
              }}
              activeOpacity={0.8}
            >
              <Ionicons name="flash" size={15} color={isCounterSale ? '#059669' : '#D97706'} />
              <Text style={[styles.saleTypeText, isCounterSale && styles.saleTypeTextCounterActive]}>
                {language === 'hi' ? '⚡ काउंटर बिक्री (नकद/UPI)' : '⚡ Quick Counter Sale'}
              </Text>
            </TouchableOpacity>
          </View>
        )}

        {/* Top Segmented Mode Selector: Sale / Udhaar (+) vs Payment (-) - hidden in Counter mode */}
        {!isCounterSale && (
          <View style={styles.segmentedContainer}>
            <TouchableOpacity
              activeOpacity={0.8}
              style={[styles.segmentBtn, mode === 'CREDIT' && styles.activeCreditSegment]}
              onPress={() => setMode('CREDIT')}
            >
              <Ionicons
                name="add-circle"
                size={18}
                color={mode === 'CREDIT' ? '#DC2626' : Colors.textSecondary}
              />
              <Text
                style={[
                  styles.segmentText,
                  mode === 'CREDIT' && styles.activeCreditText,
                ]}
              >
                {t('addSaleEntryTab', language)}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              activeOpacity={0.8}
              style={[styles.segmentBtn, mode === 'PAYMENT' && styles.activePaymentSegment]}
              onPress={() => setMode('PAYMENT')}
            >
              <Ionicons
                name="add-circle"
                size={18}
                color={mode === 'PAYMENT' ? '#16A34A' : Colors.textSecondary}
              />
              <Text
                style={[
                  styles.segmentText,
                  mode === 'PAYMENT' && styles.activePaymentText,
                ]}
              >
                {t('paymentEntryTab', language)}
              </Text>
            </TouchableOpacity>
          </View>
        )}

        <Card style={styles.mainCard}>
          {isCounterSale ? (
            /* Counter Sale Customer Card with Optional Name & Payment Method */
            <View style={styles.counterBannerCard}>
              <View style={styles.counterBannerHeader}>
                <View style={styles.counterBadgeRow}>
                  <Ionicons name="flash" size={16} color="#059669" />
                  <Text style={styles.counterBadgeTitle}>
                    {language === 'hi' ? 'फुटकर / काउंटर बिक्री' : 'Walk-in Counter Sale'}
                  </Text>
                </View>
                <View style={styles.cashGallaBadge}>
                  <Ionicons name="wallet-outline" size={13} color="#065F46" />
                  <Text style={styles.cashGallaBadgeText}>
                    {language === 'hi' ? 'गल्ले में नकद जुड़ेगा' : 'Added to Drawer'}
                  </Text>
                </View>
              </View>
              <Text style={styles.counterSubtitle}>
                {language === 'hi'
                  ? 'नया खाता बनाने की ज़रूरत नहीं। नाम या पहचान लिखना चाहें तो नीचे दर्ज करें:'
                  : 'No account needed. Enter optional customer name or leave blank for default counter sale:'}
              </Text>
              <View style={{ marginTop: 8 }}>
                <Input
                  label={language === 'hi' ? 'ग्राहक का नाम / विवरण (वैकल्पिक)' : 'Customer Name / Reference (Optional)'}
                  placeholder={language === 'hi' ? 'उदा. रमेश ट्रैक्टर वाला, कालू, गाड़ी नं...' : 'e.g. Ramesh Tractor, HR-26-XXXX...'}
                  value={counterCustomerName}
                  onChangeText={setCounterCustomerName}
                />
              </View>

              {/* Payment Method Selector (Cash vs UPI) */}
              <Text style={[styles.fieldLabel, { marginTop: 10 }]}>
                {language === 'hi' ? 'भुगतान का तरीका (Payment Mode)' : 'Payment Mode'}
              </Text>
              <View style={styles.paymentMethodRow}>
                <TouchableOpacity
                  style={[
                    styles.methodPill,
                    salePaymentMethod === 'CASH' && styles.methodPillActiveCash,
                  ]}
                  onPress={() => setSalePaymentMethod('CASH')}
                  activeOpacity={0.8}
                >
                  <Ionicons
                    name="cash-outline"
                    size={16}
                    color={salePaymentMethod === 'CASH' ? '#FFFFFF' : '#059669'}
                  />
                  <Text
                    style={[
                      styles.methodPillText,
                      salePaymentMethod === 'CASH' && styles.methodPillTextActive,
                    ]}
                  >
                    {language === 'hi' ? '💵 नकद (CASH)' : '💵 Cash'}
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[
                    styles.methodPill,
                    salePaymentMethod === 'UPI' && styles.methodPillActiveUPI,
                  ]}
                  onPress={() => setSalePaymentMethod('UPI')}
                  activeOpacity={0.8}
                >
                  <Ionicons
                    name="qr-code-outline"
                    size={16}
                    color={salePaymentMethod === 'UPI' ? '#FFFFFF' : '#2563EB'}
                  />
                  <Text
                    style={[
                      styles.methodPillText,
                      salePaymentMethod === 'UPI' && styles.methodPillTextActive,
                    ]}
                  >
                    {language === 'hi' ? '📱 UPI / PhonePe' : '📱 UPI / QR'}
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          ) : (
            /* Regular Customer Selection Card */
            <>
              <Text style={styles.fieldLabel}>{t('customer', language)} *</Text>
              <TouchableOpacity
                style={styles.customerCardSelector}
                activeOpacity={0.8}
                onPress={() => setCustomerModalVisible(true)}
              >
                <View style={[styles.custAvatar, mode === 'CREDIT' ? styles.avatarCredit : styles.avatarPayment]}>
                  <Text style={[styles.avatarText, mode === 'CREDIT' ? { color: Colors.creditSale } : { color: Colors.paymentReceived }]}>
                    {selectedCustomer?.name.charAt(0) || '?'}
                  </Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.custName}>{selectedCustomer?.name || t('selectCustomer', language)}</Text>
                  <Text style={styles.custSubtitle}>
                    {selectedCustomer?.villageName || t('noVillageRecorded', language)} • {selectedCustomer?.mobile}
                  </Text>
                </View>
                <View style={styles.dueBadgeCol}>
                  <Text style={styles.dueBadgeLabel}>{t('statusDue', language)}</Text>
                  <Text style={[styles.dueBadgeAmount, { color: Colors.creditSale }]}>
                    {formatCurrency(currentDuePaise)}
                  </Text>
                </View>
                <Ionicons name="chevron-forward" size={18} color={Colors.textSecondary} />
              </TouchableOpacity>
            </>
          )}

          {/* Mode 1: Credit Sale (Udhaar) Fields */}
          {mode === 'CREDIT' ? (
            <>
              {/* Transaction Date Picker */}
              <DatePickerField
                label={`${t('transactionDate', language)} *`}
                value={date}
                onChange={setDate}
              />

              {/* Payment Due Date with Quick Presets - hidden in Counter mode */}
              {!isCounterSale && (
                <View style={styles.dueDateSection}>
                  <DatePickerField
                    label={`${t('paymentDueDate', language)} *`}
                    value={dueDate}
                    onChange={setDueDate}
                  />
                  {/* Quick Presets for Due Date */}
                  <View style={styles.duePresetsRow}>
                    <TouchableOpacity
                      style={[styles.duePresetChip, dueDate === addDaysToDate(date, 7) && styles.activeDuePresetChip]}
                      onPress={() => setDueDate(addDaysToDate(date, 7))}
                    >
                      <Text style={[styles.duePresetText, dueDate === addDaysToDate(date, 7) && styles.activeDuePresetText]}>
                        {t('presetPlus7Days', language)}
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={[styles.duePresetChip, dueDate === addDaysToDate(date, 15) && styles.activeDuePresetChip]}
                      onPress={() => setDueDate(addDaysToDate(date, 15))}
                    >
                      <Text style={[styles.duePresetText, dueDate === addDaysToDate(date, 15) && styles.activeDuePresetText]}>
                        {t('presetPlus15Days', language)}
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={[styles.duePresetChip, dueDate === addDaysToDate(date, 30) && styles.activeDuePresetChip]}
                      onPress={() => setDueDate(addDaysToDate(date, 30))}
                    >
                      <Text style={[styles.duePresetText, dueDate === addDaysToDate(date, 30) && styles.activeDuePresetText]}>
                        {t('presetPlus30Days', language)}
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={[styles.duePresetChip, dueDate === addDaysToDate(date, 60) && styles.activeDuePresetChip]}
                      onPress={() => setDueDate(addDaysToDate(date, 60))}
                    >
                      <Text style={[styles.duePresetText, dueDate === addDaysToDate(date, 60) && styles.activeDuePresetText]}>
                        {t('presetPlus60Days', language)}
                      </Text>
                    </TouchableOpacity>
                  </View>
                  <Text style={styles.dueDateHelperText}>
                    ℹ️ {t('paymentDueDateHelper', language)}
                  </Text>
                </View>
              )}

                            {/* Particulars / Goods Section with Dual Option (Type or Pick) */}
              <View style={styles.itemHeaderRow}>
                <Text style={[styles.fieldLabel, { flex: 1, marginBottom: 0 }]} numberOfLines={1}>
                  {language === 'hi' ? 'सामान का विवरण *' : 'Item Description *'}
                </Text>
                <View style={{ flexDirection: 'row', gap: 6 }}>
                  <TouchableOpacity
                    style={styles.barcodeScanBtnTop}
                    onPress={() => setBarcodeScannerVisible(true)}
                    activeOpacity={0.7}
                  >
                    <Ionicons name="camera" size={13} color="#FFFFFF" />
                    <Text style={styles.barcodeScanBtnTopText}>
                      {language === 'hi' ? '📷 बारकोड बिलिंग' : '📷 Scan Barcode'}
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={styles.pickFromMasterBtn}
                    onPress={() => setProductPickerVisible(true)}
                    activeOpacity={0.7}
                  >
                    <Ionicons name="cube" size={13} color="#FFFFFF" />
                    <Text style={styles.pickFromMasterBtnText}>
                      {language === 'hi' ? 'रेट मास्टर' : 'Catalog'}
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>

              {/* Highlight Card when product is selected from Rate Master */}
              {selectedProduct && (
                <View style={styles.selectedProductCard}>
                  <View style={styles.selectedProdHeader}>
                    <View style={styles.selectedProdIconBox}>
                      <Ionicons name="cube" size={16} color="#16A34A" />
                    </View>
                    <View style={{ flex: 1 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <Text style={styles.selectedProdName}>{selectedProduct.productName}</Text>
                        {selectedProduct.brandName ? (
                          <View style={styles.selectedProdBrand}>
                            <Text style={styles.selectedProdBrandText}>{selectedProduct.brandName}</Text>
                          </View>
                        ) : null}
                      </View>
                      <Text style={styles.selectedProdMeta}>
                        {selectedProduct.packSize ? `${selectedProduct.packSize} • ` : ''}
                        {language === 'hi' ? 'दर' : 'Rate'}: ₹{toRupees(selectedProduct.sellingRatePaise)}/{selectedProduct.unit || 'नग'}
                      </Text>
                    </View>

                    <TouchableOpacity
                      style={styles.changeProductBtn}
                      onPress={() => setProductPickerVisible(true)}
                    >
                      <Text style={styles.changeProductBtnText}>
                        {language === 'hi' ? 'बदलें' : 'Change'}
                      </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={styles.clearProductBtn}
                      onPress={handleClearSelectedProduct}
                      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    >
                      <Ionicons name="close-circle" size={20} color={Colors.textMuted} />
                    </TouchableOpacity>
                  </View>
                </View>
              )}

              <Input
                placeholder={
                  language === 'hi'
                    ? (isListening ? 'सुन रहा हूँ... बोलिए' : 'सामान का नाम लिखें (उदा: धान, खाद) या ऊपर 📋 से चुनें')
                    : (isListening ? 'Listening...' : 'Type item name or pick from catalog')
                }
                value={description}
                onChangeText={setDescription}
                inputWrapperStyle={styles.descriptionInputWrapper}
                rightElement={
                  <TouchableOpacity onPress={handleMicPress} style={{ padding: 4 }}>
                    <Ionicons 
                      name={isListening ? 'mic' : 'mic-outline'} 
                      size={22} 
                      color={isListening ? Colors.danger : Colors.textSecondary} 
                    />
                  </TouchableOpacity>
                }
              />

              {/* Clean, well-spaced Quantity, Unit, Rate Section */}
              <View style={styles.quantitiesCard}>
                <View style={styles.quantitiesGrid}>
                  {/* Qty Box */}
                  <View style={styles.gridColQty}>
                    <Text style={styles.subColLabel} numberOfLines={1}>
                      {language === 'hi' ? 'मात्रा (Qty)' : 'Quantity'}
                    </Text>
                    <Input
                      placeholder="0"
                      value={quantity}
                      onChangeText={setQuantity}
                      keyboardType="numeric"
                      containerStyle={styles.compactColContainer}
                      inputWrapperStyle={styles.compactInputWrapper}
                      style={styles.compactInput}
                    />
                  </View>

                  {/* Unit Box - Strictly Single Line */}
                  <View style={styles.gridColUnit}>
                    <Text style={styles.subColLabel} numberOfLines={1}>
                      {language === 'hi' ? 'इकाई (Unit)' : 'Unit'}
                    </Text>
                    <Input
                      placeholder="kg"
                      value={unit}
                      onChangeText={setUnit}
                      containerStyle={styles.compactColContainer}
                      inputWrapperStyle={styles.compactInputWrapper}
                      style={styles.compactInput}
                    />
                  </View>

                  {/* Rate Box */}
                  <View style={styles.gridColRate}>
                    <Text style={styles.subColLabel} numberOfLines={1}>
                      {language === 'hi' ? 'दर (Rate ₹)' : 'Rate (₹)'}
                    </Text>
                    <Input
                      placeholder="₹ 0.00"
                      value={rate}
                      onChangeText={setRate}
                      keyboardType="numeric"
                      containerStyle={styles.compactColContainer}
                      inputWrapperStyle={styles.compactInputWrapper}
                      style={styles.compactInput}
                    />
                  </View>
                </View>

                {/* Quick Unit Chips */}
                <View style={styles.unitChipsRow}>
                  {availableUnits.map((u: string) => (
                    <TouchableOpacity
                      key={u}
                      style={[styles.unitChip, unit === u && styles.activeUnitChip]}
                      onPress={() => setUnit(u)}
                    >
                      <Text style={[styles.unitChipText, unit === u && styles.activeUnitChipText]}>
                        {u}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>

              {/* Total Amount Input with live preview */}
              <Input
                label={`${t('totalAmount', language)} *`}
                placeholder="0.00"
                prefix="₹"
                value={finalCreditAmount}
                onChangeText={setManualAmount}
                keyboardType="numeric"
                style={{ fontSize: 24, fontWeight: '800', color: Colors.creditSale }}
                helperText={
                  quantity && rate
                    ? `${t('calculationPrefix', language)}: ${quantity} ${unit} × ₹${rate} = ₹${finalCreditAmount}`
                    : t('directAmountHelper', language)
                }
              />
            </>
          ) : (
            /* Mode 2: Receive Payment (Jama) Fields */
            <>
              {/* Current Due Preview & Full Pay Chip */}
              <View style={styles.duePreviewBox}>
                <View>
                  <Text style={styles.duePreviewLabel}>{t('currentTotalDueLabel', language)}:</Text>
                  <Text style={styles.duePreviewVal}>{formatCurrency(currentDuePaise)}</Text>
                </View>
                {currentDuePaise > 0 && (
                  <TouchableOpacity style={styles.fullPayChip} onPress={setFullDueAmount}>
                    <Text style={styles.fullPayText}>{t('payFullDueBtn', language)}</Text>
                  </TouchableOpacity>
                )}
              </View>

              {/* Payment Amount */}
              <Input
                label={`${t('receivedAmountLabel', language)} *`}
                placeholder="0.00"
                prefix="₹"
                value={paymentAmount}
                onChangeText={setPaymentAmount}
                keyboardType="numeric"
                style={{ fontSize: 24, fontWeight: '800', color: Colors.paymentReceived }}
              />

              {/* Discount / Concession Amount */}
              <Input
                label={t('discountAmount', language)}
                placeholder="0.00"
                prefix="₹"
                value={discountAmount}
                onChangeText={setDiscountAmount}
                keyboardType="numeric"
                style={{ fontSize: 18, fontWeight: '700', color: '#D97706' }}
                helperText={t('discountHelper', language)}
              />

              {/* Live Remaining Balance Calculation Preview */}
              {(paymentAmountPaise > 0 || discountAmountPaise > 0) && (
                <View style={styles.calculationPreview}>
                  <View style={styles.calcRow}>
                    <Text style={styles.calcLabel}>{t('receivedAmountLabel', language)}:</Text>
                    <Text style={[styles.calcValue, { color: Colors.paymentReceived }]}>
                      {formatCurrency(paymentAmountPaise)}
                    </Text>
                  </View>
                  {discountAmountPaise > 0 && (
                    <View style={styles.calcRow}>
                      <Text style={styles.calcLabel}>{t('discountAmount', language)}:</Text>
                      <Text style={[styles.calcValue, { color: '#D97706' }]}>
                        + {formatCurrency(discountAmountPaise)}
                      </Text>
                    </View>
                  )}
                  {discountAmountPaise > 0 && (
                    <View style={[styles.calcRow, styles.calcBorderTop]}>
                      <Text style={[styles.calcLabel, { fontWeight: '700' }]}>{t('totalSettledAmount', language)}:</Text>
                      <Text style={[styles.calcValue, { fontWeight: '800', color: Colors.primary }]}>
                        {formatCurrency(totalSettledPaise)}
                      </Text>
                    </View>
                  )}
                  <View style={[styles.calcRow, { marginTop: 4 }]}>
                    <Text style={styles.calcLabel}>{t('remainingBalanceAfterPayment', language)}:</Text>
                    <Text
                      style={[
                        styles.calcValue,
                        remainingBalancePaise > 0
                          ? { color: Colors.creditSale }
                          : remainingBalancePaise < 0
                          ? { color: Colors.advanceBalance }
                          : { color: Colors.paymentReceived },
                      ]}
                    >
                      {formatCurrency(remainingBalancePaise)}
                      {remainingBalancePaise === 0
                        ? ` (${t('settledZeroTag', language)})`
                        : remainingBalancePaise < 0
                        ? ` (${t('advanceBalanceTag', language)})`
                        : ` (${t('remainingDueTag', language)})`}
                    </Text>
                  </View>
                </View>
              )}

              {/* Transaction Date Picker */}
              <DatePickerField
                label={`${t('transactionDate', language)} *`}
                value={date}
                onChange={setDate}
              />

              {/* Payment Method Selector */}
              <Text style={styles.fieldLabel}>{t('paymentMethod', language)}</Text>
              <View style={styles.methodsRow}>
                {methods.map((m) => (
                  <TouchableOpacity
                    key={m.id}
                    style={[
                      styles.methodBtn,
                      paymentMethod === m.id && styles.activeMethodBtn,
                    ]}
                    onPress={() => setPaymentMethod(m.id)}
                  >
                    <Ionicons
                      name={m.icon}
                      size={15}
                      color={paymentMethod === m.id ? Colors.primaryForeground : Colors.textSecondary}
                    />
                    <Text
                      style={[
                        styles.methodBtnText,
                        paymentMethod === m.id && styles.activeMethodBtnText,
                      ]}
                    >
                      {t(m.labelKey, language)}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </>
          )}

          {/* In CREDIT mode: Receive payment amount in place of Invoice/Ref No (hidden in Counter Sale mode) */}
          {!isCounterSale && mode === 'CREDIT' ? (
            <View style={styles.receivedPaymentSection}>
              <Input
                label={t('receivedPaymentAtSale', language)}
                placeholder="0.00"
                prefix="₹"
                value={receivedAmount}
                onChangeText={setReceivedAmount}
                keyboardType="numeric"
                style={{ fontSize: 20, fontWeight: '700', color: Colors.paymentReceived }}
                helperText={t('receivedPaymentAtSaleHelper', language)}
              />

              {/* Quick Payment Method Selector (when customer pays at sale) */}
              {parseFloat(receivedAmount) > 0 && (
                <View style={styles.saleMethodSelector}>
                  <Text style={styles.saleMethodLabel}>{t('paymentMethod', language)}:</Text>
                  <View style={styles.saleMethodRow}>
                    {(['CASH', 'UPI', 'BANK_TRANSFER'] as PaymentMethod[]).map((pm) => (
                      <TouchableOpacity
                        key={pm}
                        style={[styles.saleMethodChip, salePaymentMethod === pm && styles.activeSaleMethodChip]}
                        onPress={() => setSalePaymentMethod(pm)}
                      >
                        <Ionicons
                          name={pm === 'CASH' ? 'cash-outline' : pm === 'UPI' ? 'qr-code-outline' : 'business-outline'}
                          size={14}
                          color={salePaymentMethod === pm ? Colors.primaryForeground : Colors.textSecondary}
                        />
                        <Text
                          style={[
                            styles.saleMethodText,
                            salePaymentMethod === pm && styles.activeSaleMethodText,
                          ]}
                        >
                          {pm === 'CASH' ? t('cash', language) : pm === 'UPI' ? t('upi', language) : t('bankTransfer', language)}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                </View>
              )}

              {/* Live Net Calculation Preview (Total Sale vs Received Payment) */}
              {parseFloat(finalCreditAmount) > 0 && parseFloat(receivedAmount) > 0 && (
                <View style={styles.saleCalculationPreview}>
                  <View style={styles.calcRow}>
                    <Text style={styles.calcLabel}>{t('totalAmount', language)}:</Text>
                    <Text style={[styles.calcValue, { color: Colors.creditSale, fontWeight: '700' }]}>
                      {formatCurrency(toPaise(parseFloat(finalCreditAmount)))}
                    </Text>
                  </View>
                  <View style={styles.calcRow}>
                    <Text style={styles.calcLabel}>{t('receivedPaymentAtSale', language)}:</Text>
                    <Text style={[styles.calcValue, { color: Colors.paymentReceived, fontWeight: '700' }]}>
                      - {formatCurrency(toPaise(parseFloat(receivedAmount)))}
                    </Text>
                  </View>
                  <View style={[styles.calcRow, styles.calcBorderTop]}>
                    <Text style={[styles.calcLabel, { fontWeight: '700' }]}>{t('netBalanceAddedToLedger', language)}:</Text>
                    <Text
                      style={[
                        styles.calcValue,
                        {
                          fontWeight: '800',
                          color:
                            parseFloat(finalCreditAmount) - parseFloat(receivedAmount) > 0
                              ? Colors.creditSale
                              : parseFloat(finalCreditAmount) - parseFloat(receivedAmount) < 0
                              ? Colors.advanceBalance
                              : Colors.paymentReceived,
                        },
                      ]}
                    >
                      {formatCurrency(toPaise(Math.max(0, parseFloat(finalCreditAmount) - parseFloat(receivedAmount))))}
                      {parseFloat(finalCreditAmount) === parseFloat(receivedAmount)
                        ? ` (${t('settledZeroTag', language)})`
                        : parseFloat(finalCreditAmount) < parseFloat(receivedAmount)
                        ? ` (${t('advanceBalanceTag', language)})`
                        : ''}
                    </Text>
                  </View>
                </View>
              )}
            </View>
          ) : !isCounterSale && (
            /* In Payment mode: Reference / Bill No. */
            <Input
              label={t('referenceNumber', language)}
              placeholder={t('invoiceReceiptOptional', language)}
              value={refNumber}
              onChangeText={setRefNumber}
            />
          )}

          {/* Common fields: Notes / Remarks */}
          <Input
            label={t('notes', language)}
            placeholder={t('specialNotesOptional', language)}
            value={notes}
            onChangeText={setNotes}
          />

          {/* Submit Action Button */}
          <Button
            title={
              isEditing
                ? mode === 'CREDIT'
                  ? (language === 'hi' ? `अपडेट एंट्री (₹${finalCreditAmount})` : `Update Entry (₹${finalCreditAmount})`)
                  : (language === 'hi' ? `अपडेट एंट्री (₹${paymentAmount})` : `Update Entry (₹${paymentAmount})`)
                : isCounterSale
                ? finalCreditAmount && parseFloat(finalCreditAmount) > 0
                  ? (language === 'hi'
                      ? `₹${finalCreditAmount} ${salePaymentMethod === 'UPI' ? 'UPI' : 'नकद'} प्राप्त (गल्ले में जोड़ें)`
                      : `Collect ₹${finalCreditAmount} (${salePaymentMethod})`)
                  : (language === 'hi' ? 'काउंटर बिक्री दर्ज करें' : 'Record Counter Sale')
                : mode === 'CREDIT'
                ? finalCreditAmount && parseFloat(finalCreditAmount) > 0
                  ? (language === 'hi' ? `सेव एंट्री (₹${finalCreditAmount})` : `Save Entry (₹${finalCreditAmount})`)
                  : (language === 'hi' ? 'सेव एंट्री' : 'Save Entry')
                : paymentAmount && parseFloat(paymentAmount) > 0
                ? (language === 'hi' ? `जमा सुरक्षित करें (₹${paymentAmount})` : `Save Payment (₹${paymentAmount})`)
                : (language === 'hi' ? 'जमा सुरक्षित करें' : 'Save Payment')
            }
            onPress={handleSaveEntry}
            loading={loading}
            variant="success"
            size="lg"
            style={[
              styles.saveBtn,
              isCounterSale
                ? styles.submitCounterBtn
                : mode === 'CREDIT'
                ? styles.submitCreditBtn
                : styles.submitPaymentBtn,
            ]}
            icon={
              <Ionicons
                name={
                  isEditing
                    ? 'save-outline'
                    : isCounterSale
                    ? 'wallet-outline'
                    : mode === 'CREDIT'
                    ? 'checkmark-circle-outline'
                    : 'checkmark-done-circle-outline'
                }
                size={22}
                color={Colors.textInverse}
              />
            }
          />

          {/* Delete Action Button (in Edit Mode) */}
          {isEditing && (
            <Button
              title={t('deleteEntry', language)}
              onPress={handleDeleteTransaction}
              loading={loading}
              variant="outline"
              size="md"
              style={styles.deleteBtn}
              icon={<Ionicons name="trash-outline" size={18} color={Colors.creditSale} />}
            />
          )}
        </Card>
      </ScrollView>

      {/* Customer Picker Modal */}
      <Modal visible={customerModalVisible} transparent animationType="slide">
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>{t('selectCustomer', language)}</Text>
              <TouchableOpacity onPress={() => setCustomerModalVisible(false)}>
                <Ionicons name="close" size={24} color={Colors.textSecondary} />
              </TouchableOpacity>
            </View>

            <Input
              placeholder={t('searchCustomerPlaceholder', language)}
              value={searchCust}
              onChangeText={setSearchCust}
              containerStyle={{ marginBottom: Spacing.sm }}
            />

            <FlatList
              data={filteredModalCusts}
              keyExtractor={(item) => item.id}
              style={{ maxHeight: 320 }}
              renderItem={({ item }) => (
                <TouchableOpacity
                  style={[
                    styles.custOption,
                    selectedCustomer?.id === item.id && styles.selectedCustOption,
                  ]}
                  onPress={() => {
                    setSelectedCustomer(item);
                    setCustomerModalVisible(false);
                  }}
                >
                  <View style={styles.optionAvatar}>
                    <Text style={styles.optionAvatarText}>{item.name.charAt(0)}</Text>
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.optionName}>{item.name}</Text>
                    <Text style={styles.optionSub}>{item.villageName || '-'} • {item.mobile}</Text>
                  </View>
                  <Text style={styles.optionDue}>{formatCurrency(item.currentBalancePaise)}</Text>
                </TouchableOpacity>
              )}
            />
          </View>
        </View>
      </Modal>

      {/* Product Rate Master Picker Modal */}
      <ProductPickerModal
        visible={productPickerVisible}
        onClose={() => setProductPickerVisible(false)}
        onSelectProduct={handleSelectProduct}
        selectedProductId={selectedProduct?.id}
        onAddNewProduct={() => navigation.navigate('AddEditProduct')}
      />

      {/* Barcode Scanner Modal */}
      <BarcodeScannerModal
        visible={barcodeScannerVisible}
        onClose={() => setBarcodeScannerVisible(false)}
        onScan={handleBarcodeScanned}
        title={language === 'hi' ? 'बारकोड बिलिंग' : 'Barcode Billing'}
      />

      {/* Unregistered Barcode Action Modal */}
      <Modal
        visible={unregisteredModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => {
          setUnregisteredModalVisible(false);
          setPendingBarcode('');
        }}
      >
        <View style={styles.modalOverlayCenter}>
          <View style={styles.unregisteredDialog}>
            <View style={styles.unregIconBox}>
              <Ionicons name="barcode" size={28} color="#D97706" />
            </View>
            <Text style={styles.unregTitle}>
              {language === 'hi' ? 'नया / अज्ञात बारकोड मिला' : 'Unregistered Barcode'}
            </Text>
            <View style={styles.unregCodeBadge}>
              <Text style={styles.unregCodeText}>{pendingBarcode}</Text>
            </View>
            <Text style={styles.unregDesc}>
              {language === 'hi'
                ? 'यह बारकोड आपके रेट मास्टर में दर्ज नहीं है। आप इसे क्या करना चाहते हैं?'
                : 'This barcode is not linked to any product in your catalog.'}
            </Text>

            <TouchableOpacity
              style={styles.unregActionBtnPrimary}
              onPress={() => {
                setUnregisteredModalVisible(false);
                setLinkPickerVisible(true);
              }}
            >
              <Ionicons name="link" size={16} color="#FFFFFF" />
              <Text style={styles.unregActionBtnText}>
                {language === 'hi' ? 'मौजूदा उत्पाद से लिंक करें' : 'Link to Existing Product'}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.unregActionBtnSecondary}
              onPress={() => {
                setUnregisteredModalVisible(false);
                const codeToPass = pendingBarcode;
                setPendingBarcode('');
                navigation.navigate('AddEditProduct', { initialBarcode: codeToPass });
              }}
            >
              <Ionicons name="add-circle" size={16} color="#166534" />
              <Text style={styles.unregActionBtnTextSecondary}>
                {language === 'hi' ? '+ नया उत्पाद बनाएं' : '+ Create New Product'}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.unregCancelBtn}
              onPress={() => {
                setUnregisteredModalVisible(false);
                setPendingBarcode('');
              }}
            >
              <Text style={styles.unregCancelText}>
                {language === 'hi' ? 'रद्द करें' : 'Cancel'}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Link Product Picker Modal */}
      <ProductPickerModal
        visible={linkPickerVisible}
        onClose={() => setLinkPickerVisible(false)}
        onSelectProduct={handleLinkProduct}
        onAddNewProduct={() => {
          setLinkPickerVisible(false);
          const code = pendingBarcode;
          setPendingBarcode('');
          navigation.navigate('AddEditProduct', { initialBarcode: code });
        }}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  itemHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 6,
  },
  pickFromMasterBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#16A34A',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: BorderRadius.full,
    shadowColor: '#16A34A',
    shadowOpacity: 0.2,
    shadowOffset: { width: 0, height: 1 },
    shadowRadius: 2,
    elevation: 2,
  },
  pickFromMasterBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  barcodeScanBtnTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#047857',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: BorderRadius.full,
    shadowColor: '#047857',
    shadowOpacity: 0.25,
    shadowOffset: { width: 0, height: 1 },
    shadowRadius: 2,
    elevation: 2,
  },
  barcodeScanBtnTopText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  modalOverlayCenter: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.6)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: Spacing.lg,
  },
  unregisteredDialog: {
    width: '100%',
    maxWidth: 360,
    backgroundColor: '#FFFFFF',
    borderRadius: BorderRadius.xl,
    padding: Spacing.lg,
    alignItems: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 10,
    elevation: 8,
  },
  unregIconBox: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: '#FEF3C7',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: Spacing.sm,
  },
  unregTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: Colors.textPrimary,
    textAlign: 'center',
  },
  unregCodeBadge: {
    backgroundColor: '#F1F5F9',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: BorderRadius.md,
    paddingHorizontal: 12,
    paddingVertical: 4,
    marginVertical: 8,
  },
  unregCodeText: {
    fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace',
    fontSize: 14,
    fontWeight: '700',
    color: '#1E293B',
    letterSpacing: 1,
  },
  unregDesc: {
    fontSize: 12,
    color: Colors.textSecondary,
    textAlign: 'center',
    lineHeight: 18,
    marginBottom: Spacing.md,
  },
  unregActionBtnPrimary: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: Colors.primary,
    paddingVertical: 12,
    borderRadius: BorderRadius.md,
    marginBottom: 8,
  },
  unregActionBtnText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  unregActionBtnSecondary: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#F0FDF4',
    borderWidth: 1.5,
    borderColor: '#86EFAC',
    paddingVertical: 12,
    borderRadius: BorderRadius.md,
    marginBottom: 8,
  },
  unregActionBtnTextSecondary: {
    color: '#166534',
    fontSize: 13,
    fontWeight: '700',
  },
  unregCancelBtn: {
    paddingVertical: 8,
    marginTop: 4,
  },
  unregCancelText: {
    fontSize: 13,
    color: Colors.textMuted,
    fontWeight: '600',
  },
  selectedProductCard: {
    backgroundColor: '#F0FDF4',
    borderWidth: 1,
    borderColor: '#BBF7D0',
    borderRadius: BorderRadius.md,
    padding: Spacing.sm,
    marginBottom: Spacing.sm,
  },
  selectedProdHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  selectedProdIconBox: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: '#DCFCE7',
    alignItems: 'center',
    justifyContent: 'center',
  },
  selectedProdName: {
    fontSize: 14,
    fontWeight: '700',
    color: '#166534',
  },
  selectedProdBrand: {
    backgroundColor: '#DCFCE7',
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: BorderRadius.sm,
  },
  selectedProdBrandText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#15803D',
  },
  selectedProdMeta: {
    fontSize: 11,
    color: '#166534',
    marginTop: 2,
  },
  changeProductBtn: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#86EFAC',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: BorderRadius.sm,
  },
  changeProductBtnText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#15803D',
  },
  clearProductBtn: {
    padding: 2,
  },
  screen: {
    flex: 1,
    backgroundColor: Colors.background,
  },
  scrollContent: {
    padding: Spacing.lg,
    paddingBottom: 160,
  },
  segmentedContainer: {
    flexDirection: 'row',
    backgroundColor: Colors.surface,
    borderRadius: BorderRadius.lg,
    padding: 5,
    borderWidth: 1.5,
    borderColor: Colors.border,
    marginBottom: Spacing.md,
    gap: 6,
  },
  segmentBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    borderRadius: BorderRadius.md,
    gap: 6,
  },
  activeCreditSegment: {
    backgroundColor: '#FEE2E2',
    borderWidth: 1.5,
    borderColor: '#F87171',
  },
  activePaymentSegment: {
    backgroundColor: '#DCFCE7',
    borderWidth: 1.5,
    borderColor: '#4ADE80',
  },
  segmentText: {
    fontSize: 13,
    fontWeight: '700',
    color: Colors.textSecondary,
  },
  activeCreditText: {
    color: '#991B1B',
  },
  activePaymentText: {
    color: '#166534',
  },
  mainCard: {
    borderRadius: BorderRadius.xl,
    padding: Spacing.lg,
  },
  fieldLabel: {
    fontSize: 13,
    fontWeight: '700',
    color: Colors.textPrimary,
    marginBottom: Spacing.xs,
  },
  customerCardSelector: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: Spacing.md,
    borderRadius: BorderRadius.lg,
    borderWidth: 1.5,
    borderColor: Colors.border,
    backgroundColor: '#F8FAFC',
    marginBottom: Spacing.md,
    gap: Spacing.sm,
  },
  custAvatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarCredit: {
    backgroundColor: '#FEE2E2',
  },
  avatarPayment: {
    backgroundColor: '#DCFCE7',
  },
  avatarText: {
    fontSize: 18,
    fontWeight: '800',
  },
  custName: {
    fontSize: 15,
    fontWeight: '700',
    color: Colors.textPrimary,
  },
  custSubtitle: {
    fontSize: 12,
    color: Colors.textSecondary,
    marginTop: 2,
  },
  dueBadgeCol: {
    alignItems: 'flex-end',
    marginRight: 4,
  },
  dueBadgeLabel: {
    fontSize: 10,
    color: Colors.textMuted,
  },
  dueBadgeAmount: {
    fontSize: 14,
    fontWeight: '800',
    marginTop: 1,
  },
  quantitiesCard: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: BorderRadius.lg,
    padding: 10,
    marginBottom: Spacing.md,
  },
  quantitiesGrid: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    width: '100%',
  },
  gridColQty: {
    flex: 1,
    minWidth: 0,
    marginRight: 6,
  },
  gridColUnit: {
    flex: 1.15,
    minWidth: 0,
    marginRight: 6,
  },
  gridColRate: {
    flex: 1.25,
    minWidth: 0,
  },
  compactColContainer: {
    marginBottom: 0,
    width: '100%',
    minWidth: 0,
  },
  subColLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: '#475569',
    marginBottom: 6,
    height: 18,
    lineHeight: 18,
    textAlign: 'center',
    width: '100%',
  },
  compactInputWrapper: {
    paddingHorizontal: 4,
    height: 48,
    minHeight: 48,
    borderRadius: BorderRadius.md,
    backgroundColor: '#FFFFFF',
    borderWidth: 1.5,
    borderColor: '#CBD5E1',
    width: '100%',
    minWidth: 0,
    overflow: 'hidden',
  },
  descriptionInputWrapper: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1.5,
    borderColor: '#CBD5E1',
    borderRadius: BorderRadius.md,
    minHeight: 50,
    paddingRight: 8,
  },
  compactInput: {
    textAlign: 'center',
    fontWeight: '700',
    fontSize: 14,
    height: 48,
    minHeight: 46,
    width: '100%',
    minWidth: 0,
    maxWidth: '100%',
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 0,
    marginHorizontal: 0,
  },
  submitBtn: {
    marginTop: Spacing.lg,
    height: 52,
    borderRadius: BorderRadius.lg,
    shadowColor: '#000',
    shadowOpacity: 0.15,
    shadowOffset: { width: 0, height: 3 },
    shadowRadius: 5,
    elevation: 4,
  },
  submitCreditBtn: {
    backgroundColor: '#059669',
  },
  submitPaymentBtn: {
    backgroundColor: '#16A34A',
  },
  submitCounterBtn: {
    backgroundColor: '#059669',
  },
  saleTypeSwitcher: {
    flexDirection: 'row',
    backgroundColor: '#E2E8F0',
    borderRadius: BorderRadius.lg,
    padding: 3,
    marginBottom: Spacing.sm,
    gap: 4,
  },
  saleTypeTab: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 9,
    borderRadius: BorderRadius.md,
    gap: 6,
  },
  saleTypeTabActive: {
    backgroundColor: '#FFFFFF',
    shadowColor: '#000',
    shadowOpacity: 0.08,
    shadowOffset: { width: 0, height: 1 },
    shadowRadius: 2,
    elevation: 2,
  },
  saleTypeTabCounterActive: {
    backgroundColor: '#ECFDF5',
    borderWidth: 1.5,
    borderColor: '#059669',
    shadowColor: '#059669',
    shadowOpacity: 0.15,
    shadowOffset: { width: 0, height: 1 },
    shadowRadius: 2,
    elevation: 2,
  },
  saleTypeText: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.textSecondary,
  },
  saleTypeTextActive: {
    color: Colors.primary,
    fontWeight: '800',
  },
  saleTypeTextCounterActive: {
    color: '#065F46',
    fontWeight: '800',
  },
  counterBannerCard: {
    backgroundColor: '#F0FDF4',
    borderWidth: 1.5,
    borderColor: '#86EFAC',
    borderRadius: BorderRadius.lg,
    padding: Spacing.md,
    marginBottom: Spacing.md,
  },
  counterBannerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  counterBadgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  counterBadgeTitle: {
    fontSize: 14,
    fontWeight: '800',
    color: '#065F46',
  },
  cashGallaBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#DCFCE7',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: BorderRadius.full,
  },
  cashGallaBadgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#065F46',
  },
  counterSubtitle: {
    fontSize: 12,
    color: '#166534',
    lineHeight: 16,
    marginTop: 2,
  },
  paymentMethodRow: {
    flexDirection: 'row',
    gap: Spacing.sm,
    marginTop: 6,
  },
  methodPill: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 9,
    borderRadius: BorderRadius.md,
    borderWidth: 1.5,
    borderColor: '#CBD5E1',
    backgroundColor: '#FFFFFF',
  },
  methodPillActiveCash: {
    backgroundColor: '#059669',
    borderColor: '#047857',
  },
  methodPillActiveUPI: {
    backgroundColor: '#2563EB',
    borderColor: '#1D4ED8',
  },
  methodPillText: {
    fontSize: 13,
    fontWeight: '700',
    color: Colors.textSecondary,
  },
  methodPillTextActive: {
    color: '#FFFFFF',
  },

  unitChipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: Spacing.sm,
    paddingTop: Spacing.xs,
  },
  unitChip: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: BorderRadius.sm,
    backgroundColor: Colors.surface,
    borderWidth: 1,
    borderColor: Colors.border,
  },
  activeUnitChip: {
    backgroundColor: Colors.primaryLight,
    borderColor: Colors.primary,
  },
  unitChipText: {
    fontSize: 11,
    color: Colors.textSecondary,
    fontWeight: '600',
  },
  activeUnitChipText: {
    color: Colors.primary,
    fontWeight: '700',
  },
  duePreviewBox: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FCA5A5',
    borderRadius: BorderRadius.md,
    padding: Spacing.md,
    marginBottom: Spacing.md,
  },
  duePreviewLabel: {
    fontSize: 11,
    color: '#991B1B',
  },
  duePreviewVal: {
    fontSize: 18,
    fontWeight: '800',
    color: Colors.creditSale,
    marginTop: 2,
  },
  fullPayChip: {
    backgroundColor: Colors.surface,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: BorderRadius.full,
    borderWidth: 1,
    borderColor: '#FCA5A5',
  },
  fullPayText: {
    fontSize: 12,
    fontWeight: '700',
    color: Colors.creditSale,
  },
  calculationPreview: {
    backgroundColor: Colors.surfaceSubtle,
    borderRadius: BorderRadius.md,
    padding: Spacing.md,
    marginBottom: Spacing.md,
    borderLeftWidth: 4,
    borderLeftColor: Colors.paymentReceived,
  },
  calcRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginVertical: 2,
  },
  calcBorderTop: {
    borderTopWidth: 1,
    borderTopColor: '#CBD5E1',
    paddingTop: 4,
    marginTop: 4,
  },
  calcLabel: {
    fontSize: 11,
    color: Colors.textSecondary,
  },
  calcValue: {
    fontSize: 16,
    fontWeight: '800',
    marginTop: 2,
  },
  methodsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.xs,
    marginBottom: Spacing.md,
  },
  methodBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: BorderRadius.md,
    borderWidth: 1,
    borderColor: Colors.border,
    backgroundColor: Colors.surface,
    gap: 6,
  },
  activeMethodBtn: {
    backgroundColor: Colors.primary,
    borderColor: Colors.primary,
  },
  methodBtnText: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.textSecondary,
  },
  activeMethodBtnText: {
    color: Colors.textInverse,
  },
  saveBtn: {
    marginTop: Spacing.md,
    height: 52,
    borderRadius: BorderRadius.lg,
  },
  deleteBtn: {
    marginTop: Spacing.md,
    borderColor: '#FECACA',
    backgroundColor: '#FEF2F2',
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'flex-end',
  },
  modalCard: {
    backgroundColor: Colors.surface,
    borderTopLeftRadius: BorderRadius.xl,
    borderTopRightRadius: BorderRadius.xl,
    padding: Spacing.xl,
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: Spacing.md,
  },
  modalTitle: {
    ...Typography.h3,
    color: Colors.textPrimary,
  },
  custOption: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: Spacing.md,
    paddingHorizontal: Spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: Colors.border,
    gap: Spacing.sm,
  },
  selectedCustOption: {
    backgroundColor: '#EFF6FF',
    borderRadius: BorderRadius.sm,
  },
  optionAvatar: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: Colors.primaryLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  optionAvatarText: {
    fontSize: 15,
    fontWeight: '700',
    color: Colors.primary,
  },
  optionName: {
    fontSize: 14,
    fontWeight: '600',
    color: Colors.textPrimary,
  },
  optionSub: {
    fontSize: 11,
    color: Colors.textSecondary,
    marginTop: 2,
  },
  optionDue: {
    fontSize: 13,
    fontWeight: '700',
    color: Colors.creditSale,
  },
  dueDateSection: {
    marginBottom: Spacing.xs,
  },
  duePresetsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: -4,
    marginBottom: 6,
  },
  duePresetChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: BorderRadius.sm,
    backgroundColor: '#F3F4F6',
    borderWidth: 1,
    borderColor: Colors.border,
  },
  activeDuePresetChip: {
    backgroundColor: '#FEF3C7',
    borderColor: '#F59E0B',
  },
  duePresetText: {
    fontSize: 11,
    fontWeight: '600',
    color: Colors.textSecondary,
  },
  activeDuePresetText: {
    color: '#B45309',
    fontWeight: '700',
  },
  dueDateHelperText: {
    fontSize: 11,
    color: Colors.textMuted,
    marginTop: 2,
    marginBottom: Spacing.sm,
  },
  receivedPaymentSection: {
    marginBottom: Spacing.sm,
  },
  saleMethodSelector: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    marginBottom: Spacing.sm,
    marginTop: -4,
  },
  saleMethodLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.textSecondary,
  },
  saleMethodRow: {
    flexDirection: 'row',
    gap: Spacing.xs,
  },
  saleMethodChip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 5,
    paddingHorizontal: 10,
    borderRadius: BorderRadius.sm,
    borderWidth: 1,
    borderColor: Colors.border,
    backgroundColor: Colors.surface,
    gap: 4,
  },
  activeSaleMethodChip: {
    backgroundColor: Colors.primary,
    borderColor: Colors.primary,
  },
  saleMethodText: {
    fontSize: 11,
    fontWeight: '600',
    color: Colors.textSecondary,
  },
  activeSaleMethodText: {
    color: Colors.textInverse,
  },
  saleCalculationPreview: {
    backgroundColor: '#F8FAFC',
    borderRadius: BorderRadius.md,
    padding: Spacing.md,
    marginBottom: Spacing.md,
    borderLeftWidth: 4,
    borderLeftColor: Colors.creditSale,
    borderWidth: 1,
    borderColor: Colors.border,
  },
});
