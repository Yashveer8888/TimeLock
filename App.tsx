import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  LayoutAnimation,
  Modal,
  Platform,
  Pressable,
  StatusBar,
  StyleSheet,
  Text,
  UIManager,
  View,
} from 'react-native';
import {
  SafeAreaProvider,
  useSafeAreaInsets,
} from 'react-native-safe-area-context';
import { TabIcon } from './src/components/common/TabIcons';
import { TimeLockProvider, useTimeLock } from './src/context/TimeLockContext';
import { TimeLockBridge } from './src/native/TimeLockBridge';
import { AnalyticsScreen } from './src/screens/AnalyticsScreen';
import { AppLimitsScreen } from './src/screens/AppLimitsScreen';
import { DashboardScreen } from './src/screens/DashboardScreen';
import { PermissionsOnboardingScreen } from './src/screens/PermissionsOnboardingScreen';
import { StrictModeScreen } from './src/screens/StrictModeScreen';
import { StudySchedulerScreen } from './src/screens/StudySchedulerScreen';
import { TimeLockStorage } from './src/storage/mmkv';
import { COLORS, RADII, SPACING } from './src/theme/colors';
import type { LimitsSubTabKey, MainTabKey } from './src/types/navigation';

if (
  Platform.OS === 'android' &&
  typeof UIManager.setLayoutAnimationEnabledExperimental === 'function'
) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

const TABS: { key: MainTabKey; label: string }[] = [
  { key: 'home', label: 'Home/Focus' },
  { key: 'limits', label: 'Schedules & Limits' },
  { key: 'analytics', label: 'Analytics' },
  { key: 'strict', label: 'Strict Mode' },
];

const FAST_LAYOUT_PRESET = {
  duration: 130,
  create: {
    type: LayoutAnimation.Types.easeOut,
    property: LayoutAnimation.Properties.opacity,
  },
  update: {
    type: LayoutAnimation.Types.easeOut,
  },
};

function TimeLockShell() {
  const insets = useSafeAreaInsets();
  const { nativeSnapshot } = useTimeLock();

  const [activeTab, setActiveTab] = useState<MainTabKey>('home');
  const [visitedTabs, setVisitedTabs] = useState<Set<MainTabKey>>(
    () => new Set(['home']),
  );
  const [limitsSubTab, setLimitsSubTab] =
    useState<LimitsSubTabKey>('app_limits');
  const [visitedSubTabs, setVisitedSubTabs] = useState<Set<LimitsSubTabKey>>(
    () => new Set(['app_limits']),
  );
  const [showPermissions, setShowPermissions] = useState<boolean>(
    () => !TimeLockStorage.isOnboardingCompleted() && TimeLockBridge.isAvailable(),
  );

  const tabFadeAnim = useRef(new Animated.Value(1)).current;

  const switchTab = useCallback(
    (nextTab: MainTabKey) => {
      if (nextTab === activeTab) {
        return;
      }
      setVisitedTabs(prev => {
        if (prev.has(nextTab)) {
          return prev;
        }
        const next = new Set(prev);
        next.add(nextTab);
        return next;
      });
      LayoutAnimation.configureNext(FAST_LAYOUT_PRESET);
      tabFadeAnim.setValue(0.92);
      setActiveTab(nextTab);
      Animated.timing(tabFadeAnim, {
        toValue: 1,
        duration: 120,
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      }).start();
    },
    [activeTab, tabFadeAnim],
  );

  const switchLimitsSubTab = useCallback(
    (nextSub: LimitsSubTabKey) => {
      if (nextSub === limitsSubTab) {
        return;
      }
      setVisitedSubTabs(prev => {
        if (prev.has(nextSub)) {
          return prev;
        }
        const next = new Set(prev);
        next.add(nextSub);
        return next;
      });
      LayoutAnimation.configureNext(FAST_LAYOUT_PRESET);
      setLimitsSubTab(nextSub);
    },
    [limitsSubTab],
  );

  const openPermissions = useCallback(() => setShowPermissions(true), []);

  useEffect(() => {
    const navSub = TimeLockBridge.subscribe('onNavigateToHomeTab', () => {
      setShowPermissions(false);
      setActiveTab('home');
    });
    return () => {
      navSub.remove();
    };
  }, []);

  return (
    <View
      style={[
        styles.root,
        { paddingTop: insets.top, paddingBottom: insets.bottom },
      ]}>
      <StatusBar barStyle="light-content" />

      <Animated.View style={[styles.contentArea, { opacity: tabFadeAnim }]}>
        {visitedTabs.has('home') && (
          <View
            style={[
              styles.flexOne,
              activeTab !== 'home' && styles.hiddenLayer,
            ]}>
            <DashboardScreen onOpenPermissions={openPermissions} />
          </View>
        )}

        {visitedTabs.has('limits') && (
          <View
            style={[
              styles.flexOne,
              activeTab !== 'limits' && styles.hiddenLayer,
            ]}>
            <View style={styles.subTabWrapper}>
              <Pressable
                onPress={() => switchLimitsSubTab('app_limits')}
                android_ripple={{ color: 'rgba(29, 185, 84, 0.16)' }}
                style={[
                  styles.subTabPill,
                  limitsSubTab === 'app_limits' && styles.subTabPillActive,
                ]}>
                <Text
                  style={[
                    styles.subTabText,
                    limitsSubTab === 'app_limits' && styles.subTabTextActive,
                  ]}>
                  App Limits & Whitelist
                </Text>
              </Pressable>
              <Pressable
                onPress={() => switchLimitsSubTab('schedules')}
                android_ripple={{ color: 'rgba(29, 185, 84, 0.16)' }}
                style={[
                  styles.subTabPill,
                  limitsSubTab === 'schedules' && styles.subTabPillActive,
                ]}>
                <Text
                  style={[
                    styles.subTabText,
                    limitsSubTab === 'schedules' && styles.subTabTextActive,
                  ]}>
                  Schedules & Filters
                </Text>
              </Pressable>
            </View>
            {visitedSubTabs.has('app_limits') && (
              <View
                style={[
                  styles.flexOne,
                  limitsSubTab !== 'app_limits' && styles.hiddenLayer,
                ]}>
                <AppLimitsScreen />
              </View>
            )}
            {visitedSubTabs.has('schedules') && (
              <View
                style={[
                  styles.flexOne,
                  limitsSubTab !== 'schedules' && styles.hiddenLayer,
                ]}>
                <StudySchedulerScreen />
              </View>
            )}
          </View>
        )}

        {visitedTabs.has('analytics') && (
          <View
            style={[
              styles.flexOne,
              activeTab !== 'analytics' && styles.hiddenLayer,
            ]}>
            <AnalyticsScreen />
          </View>
        )}

        {visitedTabs.has('strict') && (
          <View
            style={[
              styles.flexOne,
              activeTab !== 'strict' && styles.hiddenLayer,
            ]}>
            <StrictModeScreen />
          </View>
        )}
      </Animated.View>

      {/* Bottom Tab Navigation */}
      <View style={styles.tabBar}>
        {TABS.map(tab => {
          const isActive = activeTab === tab.key;
          const isStrictLocked =
            tab.key === 'strict' && nativeSnapshot.strictModeLocked;
          const activeColor = isStrictLocked ? COLORS.danger : COLORS.primary;
          const color = isActive ? activeColor : COLORS.textSecondary;

          return (
            <Pressable
              key={tab.key}
              onPress={() => switchTab(tab.key)}
              android_ripple={{ color: 'rgba(255, 255, 255, 0.08)', borderless: true }}
              style={styles.tabItem}>
              <TabIcon tab={tab.key} color={color} size={20} />
              <Text
                numberOfLines={1}
                style={[
                  styles.tabLabel,
                  { color },
                  isActive && styles.tabLabelActive,
                ]}>
                {tab.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {/* Permissions & OEM Health Onboarding Modal */}
      <Modal
        visible={showPermissions}
        animationType="fade"
        onRequestClose={() => setShowPermissions(false)}>
        <View
          style={[
            styles.root,
            { paddingTop: insets.top, paddingBottom: insets.bottom },
          ]}>
          <PermissionsOnboardingScreen
            isModal
            onComplete={() => setShowPermissions(false)}
          />
        </View>
      </Modal>
    </View>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <TimeLockProvider>
        <TimeLockShell />
      </TimeLockProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  flexOne: {
    flex: 1,
  },
  contentArea: {
    flex: 1,
  },
  hiddenLayer: {
    display: 'none',
  },
  subTabWrapper: {
    flexDirection: 'row',
    backgroundColor: COLORS.surface,
    marginHorizontal: SPACING.lg,
    marginTop: SPACING.md,
    marginBottom: 4,
    padding: 4,
    borderRadius: RADII.md,
    borderWidth: 1,
    borderColor: COLORS.border,
    gap: 4,
  },
  subTabPill: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: RADII.sm,
    alignItems: 'center',
  },
  subTabPillActive: {
    backgroundColor: COLORS.primaryMuted,
  },
  subTabText: {
    color: COLORS.textSecondary,
    fontSize: 12,
    fontWeight: '700',
  },
  subTabTextActive: {
    color: COLORS.primary,
  },
  tabBar: {
    flexDirection: 'row',
    backgroundColor: COLORS.surface,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    paddingVertical: 8,
    paddingHorizontal: 4,
  },
  tabItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingVertical: 4,
  },
  tabLabel: {
    fontSize: 10,
    fontWeight: '600',
  },
  tabLabelActive: {
    fontWeight: '800',
  },
});
