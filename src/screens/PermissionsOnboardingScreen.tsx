import React, { useState } from 'react';
import {
  PermissionsAndroid,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { GlassCard } from '../components/common/GlassCard';
import { PermissionRow } from '../components/common/PermissionRow';
import { PrimaryButton } from '../components/common/PrimaryButton';
import { useTimeLock } from '../context/TimeLockContext';
import { TimeLockBridge } from '../native/TimeLockBridge';
import { TimeLockStorage } from '../storage/mmkv';
import { COLORS, RADII, SPACING } from '../theme/colors';

interface PermissionsOnboardingScreenProps {
  onComplete?: () => void;
  isModal?: boolean;
}

export const PermissionsOnboardingScreen: React.FC<
  PermissionsOnboardingScreenProps
> = ({ onComplete, isModal = false }) => {
  const {
    permissions,
    oemHealth,
    refreshing,
    refreshAll,
    ensureServiceStarted,
  } = useTimeLock();
  const [starting, setStarting] = useState(false);

  const coreReady = permissions.usageStats && permissions.overlay;

  const requestRuntimeNotifications = async () => {
    if (Platform.OS !== 'android') {
      return;
    }
    if (Platform.Version >= 33) {
      await PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS,
      );
    }
    await refreshAll();
  };

  const requestLocationPermissions = async () => {
    if (Platform.OS !== 'android') {
      return;
    }
    const fineRes = await PermissionsAndroid.request(
      PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
    );
    if (
      fineRes === PermissionsAndroid.RESULTS.GRANTED &&
      Platform.Version >= 29
    ) {
      await PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.ACCESS_BACKGROUND_LOCATION,
      );
    }
    await refreshAll();
  };

  const handleStartAndContinue = async () => {
    setStarting(true);
    try {
      await ensureServiceStarted();
      TimeLockStorage.setOnboardingCompleted(true);
      onComplete?.();
    } finally {
      setStarting(false);
    }
  };

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={refreshAll}
          tintColor={COLORS.primary}
        />
      }>
      <View style={styles.header}>
        <Text style={styles.kicker}>SYSTEM SETUP & HEALTH</Text>
        <Text style={styles.title}>TimeLock Shield Setup</Text>
        <Text style={styles.subtitle}>
          All blocking, content filtering, and usage analytics run 100% locally on
          your device. Grant core permissions so TimeLock stays active reliably.
        </Text>
      </View>

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>Core Blocking & Filtering</Text>
        <PermissionRow
          title="Usage Access (Required)"
          description="Reads exact foreground app sessions via UsageStatsManager.queryEvents."
          granted={permissions.usageStats}
          onPressGrant={() =>
            TimeLockBridge.openPermissionSettings('usage_stats')
          }
        />
        <PermissionRow
          title="Display Over Other Apps (Required)"
          description="Renders the 5-second breathing prompt and hard-lock focus screen."
          granted={permissions.overlay}
          onPressGrant={() => TimeLockBridge.openPermissionSettings('overlay')}
        />
        <PermissionRow
          title="Accessibility Guard"
          description="Blocks Reels, YouTube Shorts, distracting URLs, and Strict Mode Settings tampering."
          granted={permissions.accessibility}
          onPressGrant={() =>
            TimeLockBridge.openPermissionSettings('accessibility')
          }
        />
        <PermissionRow
          title="Notification Access"
          description="Counts daily incoming notifications per app to pinpoint noisy culprits."
          granted={permissions.notificationListener}
          required={false}
          onPressGrant={() =>
            TimeLockBridge.openPermissionSettings('notification_listener')
          }
        />
      </View>

      <View style={styles.section}>
        <Text style={styles.sectionTitle}>Anti-Bypass & Context Triggers</Text>
        <PermissionRow
          title="Device Admin Uninstall Guard"
          description="Prevents impulsive app uninstallation while Strict Mode is active."
          granted={permissions.deviceAdmin}
          required={false}
          onPressGrant={async () => {
            await TimeLockBridge.openPermissionSettings('device_admin');
            await refreshAll();
          }}
        />
        {!permissions.deviceAdmin && (
          <View style={styles.restrictedHintCard}>
            <Text style={styles.restrictedHintText}>
              Android 13+ note: if Device Admin or Accessibility is greyed out,
              open App Info, tap the top-right ⋮ menu, and select Allow restricted
              settings.
            </Text>
            <PrimaryButton
              label="Open App Info"
              compact
              variant="secondary"
              onPress={() => TimeLockBridge.openPermissionSettings('app_details')}
            />
          </View>
        )}
        <PermissionRow
          title="Notifications Permission"
          description="Keeps the persistent focus monitor & Pomodoro timer notification visible."
          granted={permissions.postNotifications}
          required={false}
          onPressGrant={requestRuntimeNotifications}
        />
        <PermissionRow
          title="Location & Background Location"
          description="Enables geofence zones and reading college/office Wi-Fi SSIDs."
          granted={permissions.fineLocation && permissions.backgroundLocation}
          required={false}
          onPressGrant={requestLocationPermissions}
        />
      </View>

      <GlassCard variant={oemHealth?.batteryOptimizationIgnored ? 'primary' : 'default'}>
        <View style={styles.oemHeader}>
          <Text style={styles.oemTitle}>OEM Battery & Auto-Start Health</Text>
          <View
            style={[
              styles.statusPill,
              permissions.batteryOptimizationIgnored
                ? styles.pillOk
                : styles.pillWarn,
            ]}>
            <Text
              style={[
                styles.statusPillText,
                permissions.batteryOptimizationIgnored
                  ? styles.pillOkText
                  : styles.pillWarnText,
              ]}>
              {permissions.batteryOptimizationIgnored
                ? 'UNRESTRICTED'
                : 'RESTRICTED'}
            </Text>
          </View>
        </View>

        <Text style={styles.oemDevice}>
          Device: {oemHealth?.brandDisplayName ?? permissions.manufacturer}
        </Text>

        {oemHealth?.recommendedSteps.map((step, index) => (
          <Text key={index} style={styles.oemStep}>
            • {step}
          </Text>
        ))}

        <View style={styles.oemButtons}>
          <PrimaryButton
            label="Unrestricted Battery"
            compact
            variant="secondary"
            onPress={() => TimeLockBridge.openUnrestrictedBatterySettings()}
            style={styles.flexBtn}
          />
          {oemHealth?.autostartAvailable && (
            <PrimaryButton
              label="OEM Auto-Start"
              compact
              variant="secondary"
              onPress={() => TimeLockBridge.openOemAutostartSettings()}
              style={styles.flexBtn}
            />
          )}
        </View>
      </GlassCard>

      <View style={styles.footer}>
        <PrimaryButton
          label={
            permissions.monitoringServiceRunning
              ? isModal
                ? 'Done'
                : 'Enter TimeLock Dashboard'
              : coreReady
              ? 'Activate Blocker Service & Continue'
              : 'Continue Setup Later'
          }
          loading={starting}
          variant={coreReady ? 'primary' : 'secondary'}
          onPress={handleStartAndContinue}
        />
      </View>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  content: {
    padding: SPACING.lg,
    gap: SPACING.lg,
    paddingBottom: 40,
  },
  header: {
    gap: 6,
  },
  kicker: {
    color: COLORS.primary,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1.2,
  },
  title: {
    color: COLORS.textPrimary,
    fontSize: 24,
    fontWeight: '800',
  },
  subtitle: {
    color: COLORS.textSecondary,
    fontSize: 13,
    lineHeight: 19,
  },
  section: {
    gap: SPACING.sm,
  },
  sectionTitle: {
    color: COLORS.textPrimary,
    fontSize: 15,
    fontWeight: '700',
    marginBottom: 2,
  },
  oemHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: SPACING.sm,
  },
  oemTitle: {
    color: COLORS.textPrimary,
    fontSize: 15,
    fontWeight: '700',
    flex: 1,
  },
  statusPill: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: RADII.pill,
  },
  pillOk: {
    backgroundColor: COLORS.primaryMuted,
  },
  pillWarn: {
    backgroundColor: COLORS.warningMuted,
  },
  statusPillText: {
    fontSize: 10,
    fontWeight: '800',
  },
  pillOkText: {
    color: COLORS.primary,
  },
  pillWarnText: {
    color: COLORS.warning,
  },
  oemDevice: {
    marginTop: 6,
    marginBottom: 8,
    color: COLORS.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  oemStep: {
    color: COLORS.textSecondary,
    fontSize: 12,
    lineHeight: 18,
    marginTop: 2,
  },
  oemButtons: {
    flexDirection: 'row',
    gap: SPACING.sm,
    marginTop: SPACING.md,
  },
  flexBtn: {
    flex: 1,
  },
  footer: {
    marginTop: SPACING.xs,
  },
  restrictedHintCard: {
    backgroundColor: COLORS.surfaceElevated,
    borderRadius: RADII.md,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: SPACING.md,
    gap: SPACING.sm,
  },
  restrictedHintText: {
    color: COLORS.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
});
