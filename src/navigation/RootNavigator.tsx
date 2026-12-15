import React, { Suspense } from 'react';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { DashboardScreen } from '../screens/dashboard/DashboardScreen';
import { CustomerListScreen } from '../screens/customers/CustomerListScreen';
import { AddEditCustomerScreen } from '../screens/customers/AddEditCustomerScreen';
import { VillageListScreen } from '../screens/villages/VillageListScreen';
import { VillageDetailScreen } from '../screens/villages/VillageDetailScreen';
import { AddEntryScreen } from '../screens/transactions/AddEntryScreen';
import { ReceiptScreen } from '../screens/transactions/ReceiptScreen';
import { CustomerLedgerScreen } from '../screens/ledger/CustomerLedgerScreen';
import { SettingsScreen } from '../screens/settings/SettingsScreen';
import { ProductListScreen } from '../screens/products/ProductListScreen';
import { AddEditProductScreen } from '../screens/products/AddEditProductScreen';
import { UomMasterScreen } from '../screens/uom/UomMasterScreen';
import { UomConversionScreen } from '../screens/uom/UomConversionScreen';
import { SupplierListScreen } from '../screens/suppliers/SupplierListScreen';
import { Colors } from '../constants/theme';
import { useApp } from '../context/AppContext';
import { t } from '../i18n';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { View, StyleSheet, Platform, ActivityIndicator } from 'react-native';

const withSuspense = <P extends object>(LazyComp: React.LazyExoticComponent<React.ComponentType<P>>) =>
  function SuspenseWrapper(props: P) {
    return (
      <Suspense
        fallback={
          <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: Colors.background }}>
            <ActivityIndicator size="large" color={Colors.primary} />
          </View>
        }
      >
        <LazyComp {...props} />
      </Suspense>
    );
  };

const ReportsScreen = withSuspense(
  React.lazy(() => import('../screens/reports/ReportsScreen').then((m) => ({ default: m.ReportsScreen })))
);
const StoreActivityScreen = withSuspense(
  React.lazy(() => import('../screens/admin/StoreActivityScreen').then((m) => ({ default: m.StoreActivityScreen })))
);
const PurchaseListScreen = withSuspense(
  React.lazy(() => import('../screens/purchases/PurchaseListScreen').then((m) => ({ default: m.PurchaseListScreen })))
);
const PurchaseEntryScreen = withSuspense(
  React.lazy(() => import('../screens/purchases/PurchaseEntryScreen').then((m) => ({ default: m.PurchaseEntryScreen })))
);
const StockLedgerScreen = withSuspense(
  React.lazy(() => import('../screens/inventory/StockLedgerScreen').then((m) => ({ default: m.StockLedgerScreen })))
);
const StockAdjustmentScreen = withSuspense(
  React.lazy(() => import('../screens/inventory/StockAdjustmentScreen').then((m) => ({ default: m.StockAdjustmentScreen })))
);
const DayEndClosingScreen = withSuspense(
  React.lazy(() => import('../screens/reconciliation/DayEndClosingScreen').then((m) => ({ default: m.DayEndClosingScreen })))
);

const Tab = createBottomTabNavigator();

// Shared screens component helper
const SharedScreens = (Stack: any) => (
  <>
    <Stack.Screen name="AddCustomer" component={AddEditCustomerScreen} />
    <Stack.Screen name="EditCustomer" component={AddEditCustomerScreen} />
    <Stack.Screen name="CustomerLedger" component={CustomerLedgerScreen} />
    <Stack.Screen name="VillageDetail" component={VillageDetailScreen} />
    <Stack.Screen name="AddEntry" component={AddEntryScreen} />
    <Stack.Screen name="AddUdhaar" component={AddEntryScreen} />
    <Stack.Screen name="ReceivePayment" component={AddEntryScreen} />
    <Stack.Screen name="Receipt" component={ReceiptScreen} />
    <Stack.Screen name="StoreActivity" component={StoreActivityScreen} />
    <Stack.Screen name="ProductList" component={ProductListScreen} />
    <Stack.Screen name="AddEditProduct" component={AddEditProductScreen} />
    <Stack.Screen name="UomMaster" component={UomMasterScreen} />
    <Stack.Screen name="UomConversion" component={UomConversionScreen} />
    <Stack.Screen name="SupplierList" component={SupplierListScreen} />
    <Stack.Screen name="PurchaseList" component={PurchaseListScreen} />
    <Stack.Screen name="PurchaseEntry" component={PurchaseEntryScreen} />
    <Stack.Screen name="StockLedger" component={StockLedgerScreen} />
    <Stack.Screen name="StockAdjustment" component={StockAdjustmentScreen} />
    <Stack.Screen name="DayEndClosing" component={DayEndClosingScreen} />
  </>
);

const DashStack = createNativeStackNavigator();
const DashStackScreen = () => (
  <DashStack.Navigator screenOptions={{ headerShown: false, animation: 'slide_from_right' }}>
    <DashStack.Screen name="DashboardMain" component={DashboardScreen} />
    {SharedScreens(DashStack)}
  </DashStack.Navigator>
);

const CustStack = createNativeStackNavigator();
const CustStackScreen = () => (
  <CustStack.Navigator screenOptions={{ headerShown: false, animation: 'slide_from_right' }}>
    <CustStack.Screen name="CustomersMain" component={CustomerListScreen} />
    {SharedScreens(CustStack)}
  </CustStack.Navigator>
);

const VillStack = createNativeStackNavigator();
const VillStackScreen = () => (
  <VillStack.Navigator screenOptions={{ headerShown: false, animation: 'slide_from_right' }}>
    <VillStack.Screen name="VillagesMain" component={VillageListScreen} />
    {SharedScreens(VillStack)}
  </VillStack.Navigator>
);

const RepStack = createNativeStackNavigator();
const RepStackScreen = () => (
  <RepStack.Navigator screenOptions={{ headerShown: false, animation: 'slide_from_right' }}>
    <RepStack.Screen name="ReportsMain" component={ReportsScreen} />
    {SharedScreens(RepStack)}
  </RepStack.Navigator>
);

const SetStack = createNativeStackNavigator();
const SetStackScreen = () => (
  <SetStack.Navigator screenOptions={{ headerShown: false, animation: 'slide_from_right' }}>
    <SetStack.Screen name="SettingsMain" component={SettingsScreen} />
    {SharedScreens(SetStack)}
  </SetStack.Navigator>
);

export const RootNavigator: React.FC = () => {
  const { language } = useApp();
  const insets = useSafeAreaInsets();
  const bottomInset = Platform.OS === 'web' ? Math.max(insets.bottom, 14) : Math.max(insets.bottom, 10);
  const tabHeight = 62 + bottomInset;

  return (
    <Tab.Navigator
      backBehavior="history"
      screenOptions={({ route }) => ({
        headerShown: false,
        tabBarActiveTintColor: Colors.primary,
        tabBarInactiveTintColor: Colors.textSecondary,
        tabBarStyle: {
          backgroundColor: '#FFFFFF',
          borderTopWidth: 1,
          borderTopColor: '#E2E8F0',
          height: tabHeight,
          paddingBottom: bottomInset,
          paddingTop: 6,
          elevation: 10,
          shadowColor: '#000',
          shadowOffset: { width: 0, height: -3 },
          shadowOpacity: 0.08,
          shadowRadius: 8,
        },
        tabBarItemStyle: {
          paddingVertical: 2,
        },
        tabBarLabelStyle: {
          fontSize: 11,
          fontWeight: '700',
          marginTop: 2,
          marginBottom: 1,
        },
        tabBarIcon: ({ focused, color }) => {
          let iconName: keyof typeof Ionicons.glyphMap = 'home';
          if (route.name === 'DashboardTab') iconName = focused ? 'home' : 'home-outline';
          else if (route.name === 'CustomersTab') iconName = focused ? 'people' : 'people-outline';
          else if (route.name === 'VillagesTab') iconName = focused ? 'business' : 'business-outline';
          else if (route.name === 'ReportsTab') iconName = focused ? 'bar-chart' : 'bar-chart-outline';
          else if (route.name === 'SettingsTab') iconName = focused ? 'settings' : 'settings-outline';

          return (
            <View style={[tabStyles.iconBox, focused && tabStyles.iconBoxFocused]}>
              <Ionicons name={iconName} size={22} color={color} />
            </View>
          );
        },
      })}
    >
      <Tab.Screen name="DashboardTab" component={DashStackScreen} options={{ tabBarLabel: t('navDashboard', language) }} />
      <Tab.Screen name="CustomersTab" component={CustStackScreen} options={{ tabBarLabel: t('navCustomers', language) }} />
      <Tab.Screen name="VillagesTab" component={VillStackScreen} options={{ tabBarLabel: t('navVillages', language) }} />
      <Tab.Screen name="ReportsTab" component={RepStackScreen} options={{ tabBarLabel: t('navReports', language) }} />
      <Tab.Screen name="SettingsTab" component={SetStackScreen} options={{ tabBarLabel: t('navSettings', language) }} />
    </Tab.Navigator>
  );
};

const tabStyles = StyleSheet.create({
  iconBox: {
    paddingHorizontal: 12,
    paddingVertical: 3,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconBoxFocused: {
    backgroundColor: 'rgba(30, 58, 138, 0.09)',
  },
});
