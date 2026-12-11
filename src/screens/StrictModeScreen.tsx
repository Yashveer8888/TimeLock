import React, { useEffect, useState } from 'react';
import {
  Alert,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { GlassCard } from '../components/common/GlassCard';
import { PrimaryButton } from '../components/common/PrimaryButton';
import { useTimeLock } from '../context/TimeLockContext';
import { TimeLockBridge } from '../native/TimeLockBridge';
import { COLORS, RADII, SPACING } from '../theme/colors';
import {
  formatCountdownClock,
  formatMinutesCompact,
  formatNextSundayUnlockCountdown,
  generateRandomChallengePhrase,
} from '../utils/formatters';

type DurationUnit = 'minutes' | 'hours' | 'days';

const LOCK_DURATIONS: {
  label: string;
  value: string;
  unit: DurationUnit;
  minutes: number;
}[] = [
  { label: '2 Hours', value: '2', unit: 'hours', minutes: 120 },
  { label: '6 Hours', value: '6', unit: 'hours', minutes: 360 },
  { label: '24 Hours', value: '24', unit: 'hours', minutes: 1440 },
  { label: '3 Days', value: '3', unit: 'days', minutes: 4320 },
  { label: '7 Days', value: '7', unit: 'days', minutes: 10080 },
];

const LiveCountdownLabel: React.FC<{
  targetMs: number;
  prefix?: string;
  suffix?: string;
  fallbackText: string;
}> = React.memo(({ targetMs, prefix = '', suffix = '', fallbackText }) => {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const active = targetMs > nowMs;

  useEffect(() => {
    if (!active) {
      return;
    }
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);

  if (!active) {
    return <Text style={styles.subtitle}>{fallbackText}</Text>;
  }
  return (
    <Text style={styles.subtitle}>
      {prefix}
      {formatCountdownClock(Math.max(0, targetMs - nowMs))}
      {suffix}
    </Text>
  );
});

const LiveCooldownButton: React.FC<{
  cooldownUntilMs: number;
  onPress: () => void;
}> = React.memo(({ cooldownUntilMs, onPress }) => {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const remaining = Math.max(0, cooldownUntilMs - nowMs);
  const running = remaining > 0;

  useEffect(() => {
    if (!running) {
      return;
    }
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);

  return (
    <PrimaryButton
      label={
        running
          ? `Cooldown: ${formatCountdownClock(remaining)}`
          : cooldownUntilMs > 0
          ? 'Complete Cooldown Unlock'
          : 'Start 15-Minute Cooldown'
      }
      variant="secondary"
      onPress={onPress}
    />
  );
});

export const StrictModeScreen: React.FC = React.memo(() => {
  const {
    rules,
    permissions,
    nativeSnapshot,
    oemHealth,
    refreshing,
    refreshAll,
    updateRules,
    ensureServiceStarted,
  } = useTimeLock();

  const [durationInput, setDurationInput] = useState('24');
  const [durationUnit, setDurationUnit] = useState<DurationUnit>('hours');
  const [cooldownUntilMs, setCooldownUntilMs] = useState(0);
  const [challengePhrase, setChallengePhrase] = useState(() =>
    generateRandomChallengePhrase(24),
  );
  const [typedPhrase, setTypedPhrase] = useState('');

  const isLocked = nativeSnapshot.strictModeLocked;

  const parsedValue = parseInt(durationInput.replace(/[^0-9]/g, ''), 10) || 0;
  const unitMultiplier =
    durationUnit === 'days' ? 1440 : durationUnit === 'hours' ? 60 : 1;
  const totalLockMinutes = parsedValue * unitMultiplier;

  const activateStrictMode = async () => {
    if (totalLockMinutes < 5 || totalLockMinutes > 365 * 1440) {
      Alert.alert(
        'Invalid Duration',
        'Type a valid Strict Mode lock duration between 5 minutes and 365 days.',
      );
      return;
    }
    const targetLockUntil = Date.now() + totalLockMinutes * 60_000;
    const res = await updateRules(prev => ({
      ...prev,
      strictMode: {
        ...prev.strictMode,
        enabled: true,
        lockUntilEpochMs: targetLockUntil,
      },
    }));
    if (res.success) {
      await ensureServiceStarted();
      Alert.alert(
        'Strict Mode Locked',
        `Active limits, schedules, and filters cannot be relaxed for ${formatMinutesCompact(
          totalLockMinutes,
        )}.`,
      );
    }
  };

  const handleCooldownUnlock = async () => {
    if (!TimeLockBridge.isAvailable()) {
      return;
    }
    const res = await TimeLockBridge.requestStrictModeEmergencyUnlock(false);
    if (res.unlocked) {
      setCooldownUntilMs(0);
      await refreshAll();
      Alert.alert('Strict Mode Unlocked', res.reason);
    } else {
      setCooldownUntilMs(res.cooldownUntilMs);
      Alert.alert(
        '15-Min Cooldown Started',
        'Return once the 15-minute cooldown completes to confirm unlock.',
      );
    }
  };

  const handlePhraseUnlock = async () => {
    if (typedPhrase.trim() !== challengePhrase) {
      Alert.alert(
        'Challenge Mismatch',
        'Type the exact verification code character-for-character to unlock early.',
      );
      return;
    }
    const res = await TimeLockBridge.requestStrictModeEmergencyUnlock(true);
    if (res.unlocked) {
      setTypedPhrase('');
      setChallengePhrase(generateRandomChallengePhrase(24));
      await refreshAll();
      Alert.alert('Strict Mode Unlocked', 'Emergency challenge verified.');
    }
  };

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={refreshAll}
          tintColor={COLORS.primary}
        />
      }>
      {/* Strict Mode Header Card */}
      <GlassCard variant={isLocked ? 'danger' : 'default'}>
        <View style={styles.rowBetween}>
          <View style={styles.flexOne}>
            <Text
              style={[
                styles.kicker,
                { color: isLocked ? COLORS.danger : COLORS.primary },
              ]}>
              ANTI-BYPASS LOCKDOWN
            </Text>
            <Text style={styles.title}>
              {isLocked ? 'Strict Mode is LOCKED' : 'Strict Mode Standby'}
            </Text>
            <LiveCountdownLabel
              targetMs={isLocked ? nativeSnapshot.strictLockUntilMs : 0}
              prefix="Lock ends in "
              suffix=". Limits, schedules, and Android Settings for TimeLock are guarded."
              fallbackText="Prevent editing/deleting limits, force-stopping, uninstalling, or changing phone time."
            />
          </View>
        </View>

        {!isLocked && (
          <>
            <Text style={styles.sectionLabel}>Select or Type Lock Duration</Text>
            <View style={styles.chipWrap}>
              {LOCK_DURATIONS.map(item => {
                const isSelected = totalLockMinutes === item.minutes;
                return (
                  <Pressable
                    key={item.label}
                    onPress={() => {
                      setDurationInput(item.value);
                      setDurationUnit(item.unit);
                    }}
                    style={[styles.chip, isSelected && styles.chipDangerActive]}>
                    <Text
                      style={[
                        styles.chipText,
                        isSelected && styles.chipTextDanger,
                      ]}>
                      {item.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <View style={styles.customDurationRow}>
              <TextInput
                value={durationInput}
                onChangeText={setDurationInput}
                keyboardType="number-pad"
                placeholder="Duration"
                placeholderTextColor={COLORS.textMuted}
                style={[styles.input, styles.durationInput]}
              />
              {(['minutes', 'hours', 'days'] as const).map(unit => (
                <Pressable
                  key={unit}
                  onPress={() => setDurationUnit(unit)}
                  style={[
                    styles.unitChip,
                    durationUnit === unit && styles.chipDangerActive,
                  ]}>
                  <Text
                    style={[
                      styles.chipText,
                      durationUnit === unit && styles.chipTextDanger,
                    ]}>
                    {unit === 'minutes' ? 'Min' : unit === 'hours' ? 'Hrs' : 'Days'}
                  </Text>
                </Pressable>
              ))}
            </View>

            <PrimaryButton
              label={
                totalLockMinutes >= 5
                  ? `Activate Strict Lock (${formatMinutesCompact(totalLockMinutes)})`
                  : 'Enter Valid Lock Duration'
              }
              variant="danger"
              onPress={activateStrictMode}
              style={styles.activateBtn}
            />
          </>
        )}
      </GlassCard>

      {/* Split Screen & Tamper Guards */}
      <GlassCard>
        <Text style={styles.kicker}>SYSTEM TAMPER HARDENING</Text>
        <Text style={styles.cardTitle}>Bypass Prevention Layers</Text>

        <View style={styles.guardRow}>
          <View style={styles.flexOne}>
            <Text style={styles.guardTitle}>
              Split-Screen & Floating Window Block
            </Text>
            <Text style={styles.guardDesc}>
              Auto-closes multi-window attempts on limited or protected apps.
            </Text>
          </View>
          <Switch
            value={rules.strictMode.blockSplitScreen}
            onValueChange={val => {
              updateRules(prev => ({
                ...prev,
                strictMode: { ...prev.strictMode, blockSplitScreen: val },
              }));
            }}
            trackColor={{ false: COLORS.border, true: COLORS.primaryMuted }}
            thumbColor={
              rules.strictMode.blockSplitScreen
                ? COLORS.primary
                : COLORS.textSecondary
            }
          />
        </View>

        <View style={styles.guardRow}>
          <View style={styles.flexOne}>
            <Text style={styles.guardTitle}>Uninstall Guard (Device Admin)</Text>
            <Text style={styles.guardDesc}>
              {permissions.deviceAdmin
                ? 'Active — blocks uninstallation while Strict Mode & Accessibility guards are enabled.'
                : 'Inactive — tap Enable. On Android 13+, if greyed out: tap App Info -> ⋮ -> Allow restricted settings.'}
            </Text>
          </View>
          <View style={styles.guardActions}>
            <PrimaryButton
              label={permissions.deviceAdmin ? 'Active' : 'Enable'}
              compact
              variant={permissions.deviceAdmin ? 'secondary' : 'primary'}
              disabled={permissions.deviceAdmin}
              onPress={async () => {
                await TimeLockBridge.openPermissionSettings('device_admin');
                await refreshAll();
              }}
            />
            {!permissions.deviceAdmin && (
              <PrimaryButton
                label="App Info"
                compact
                variant="secondary"
                onPress={() => TimeLockBridge.openPermissionSettings('app_details')}
              />
            )}
          </View>
        </View>

        <View style={styles.guardRow}>
          <View style={styles.flexOne}>
            <Text style={styles.guardTitle}>
              Weekly Edit & Anti-Uninstall Window
            </Text>
            <Text style={styles.guardDesc}>
              {nativeSnapshot.uninstallGuardArmed
                ? 'Uninstall Guard ARMED (limit reached or locked). '
                : ''}
              {formatNextSundayUnlockCountdown()}
            </Text>
          </View>
          <Text
            style={[
              styles.statusText,
              {
                color: nativeSnapshot.sundayEditWindowOpen
                  ? COLORS.primary
                  : COLORS.warning,
              },
            ]}>
            {nativeSnapshot.sundayEditWindowOpen ? 'SUNDAY OPEN' : 'LOCKED'}
          </Text>
        </View>

        <View style={styles.guardRow}>
          <View style={styles.flexOne}>
            <Text style={styles.guardTitle}>
              Settings, App Info & App Manager Guard (Accessibility)
            </Text>
            <Text style={styles.guardDesc}>
              {permissions.accessibility
                ? 'Active — blocks uninstallation from Settings, App Info, App Manager & Launchers until Sunday < 4:00 AM whenever a limit completes or Strict Mode is ON.'
                : 'Enable Accessibility Service to block uninstallation across Settings, App Info & App Manager.'}
            </Text>
          </View>
          <PrimaryButton
            label={permissions.accessibility ? 'Active' : 'Enable'}
            compact
            variant={permissions.accessibility ? 'secondary' : 'primary'}
            disabled={permissions.accessibility}
            onPress={() => TimeLockBridge.openPermissionSettings('accessibility')}
          />
        </View>

        <View style={styles.guardRow}>
          <View style={styles.flexOne}>
            <Text style={styles.guardTitle}>
              Clock Tampering & Reboot Persistence
            </Text>
            <Text style={styles.guardDesc}>
              {nativeSnapshot.timeTamperActive
                ? 'Warning: Recent clock manipulation detected — tamper lock active.'
                : 'BootReceiver & TimeChangeReceiver active against clock resets and reboots.'}
            </Text>
          </View>
          <Text
            style={[
              styles.statusText,
              {
                color: nativeSnapshot.timeTamperActive
                  ? COLORS.danger
                  : COLORS.primary,
              },
            ]}>
            {nativeSnapshot.timeTamperActive ? 'ALERT' : 'ARMED'}
          </Text>
        </View>
      </GlassCard>

      {/* Emergency Early Unlock Challenge */}
      {isLocked && (
        <GlassCard>
          <Text style={[styles.kicker, { color: COLORS.warning }]}>
            EMERGENCY EARLY EXIT
          </Text>
          <Text style={styles.cardTitle}>Strict Mode Unlock Challenge</Text>
          <Text style={styles.guardDesc}>
            Exit early only by waiting out a 15-minute cooldown or typing the
            exact random verification code below.
          </Text>

          <View style={styles.cooldownBox}>
            <LiveCooldownButton
              cooldownUntilMs={cooldownUntilMs}
              onPress={handleCooldownUnlock}
            />
          </View>

          <View style={styles.challengeBox}>
            <Text style={styles.challengeLabel}>
              Type exact phrase (copy-paste disabled):
            </Text>
            <Text selectable={false} style={styles.challengeCode}>
              {challengePhrase}
            </Text>
            <TextInput
              value={typedPhrase}
              onChangeText={setTypedPhrase}
              placeholder="Enter exact code..."
              placeholderTextColor={COLORS.textMuted}
              autoCapitalize="characters"
              autoCorrect={false}
              style={styles.input}
            />
            <PrimaryButton
              label="Verify Phrase & Unlock"
              variant="danger"
              onPress={handlePhraseUnlock}
            />
          </View>
        </GlassCard>
      )}

      {/* OEM Battery Optimization Health Check */}
      <GlassCard>
        <Text style={styles.kicker}>OEM BACKGROUND SURVIVAL</Text>
        <Text style={styles.cardTitle}>
          {oemHealth?.brandDisplayName ?? permissions.manufacturer}
        </Text>
        <Text style={styles.guardDesc}>
          Battery Optimization:{' '}
          {permissions.batteryOptimizationIgnored
            ? 'Unrestricted (Healthy)'
            : 'Optimized (May Kill Service)'}
        </Text>
        {oemHealth?.recommendedSteps.map((step, i) => (
          <Text key={i} style={styles.stepText}>
            • {step}
          </Text>
        ))}
        <View style={styles.oemBtnRow}>
          <PrimaryButton
            label="Unrestricted Battery"
            compact
            variant="secondary"
            onPress={() => TimeLockBridge.openUnrestrictedBatterySettings()}
            style={styles.flexOne}
          />
          {oemHealth?.autostartAvailable && (
            <PrimaryButton
              label="Auto-Start Settings"
              compact
              variant="secondary"
              onPress={() => TimeLockBridge.openOemAutostartSettings()}
              style={styles.flexOne}
            />
          )}
        </View>
      </GlassCard>
    </ScrollView>
  );
});

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  content: {
    padding: SPACING.lg,
    gap: SPACING.md,
    paddingBottom: 32,
  },
  rowBetween: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: SPACING.md,
  },
  flexOne: {
    flex: 1,
  },
  kicker: {
    color: COLORS.primary,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1,
  },
  title: {
    color: COLORS.textPrimary,
    fontSize: 20,
    fontWeight: '800',
    marginTop: 4,
  },
  subtitle: {
    color: COLORS.textSecondary,
    fontSize: 13,
    lineHeight: 19,
    marginTop: 6,
  },
  cardTitle: {
    color: COLORS.textPrimary,
    fontSize: 16,
    fontWeight: '700',
    marginTop: 3,
  },
  sectionLabel: {
    color: COLORS.textSecondary,
    fontSize: 12,
    fontWeight: '700',
    marginTop: SPACING.lg,
    marginBottom: 8,
  },
  chipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.sm,
  },
  chip: {
    backgroundColor: COLORS.surfaceElevated,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADII.pill,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  chipDangerActive: {
    backgroundColor: COLORS.dangerMuted,
    borderColor: COLORS.danger,
  },
  chipText: {
    color: COLORS.textSecondary,
    fontSize: 12,
    fontWeight: '700',
  },
  chipTextDanger: {
    color: COLORS.danger,
  },
  activateBtn: {
    marginTop: SPACING.lg,
  },
  guardRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.md,
    paddingVertical: SPACING.md,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.borderSubtle,
  },
  guardTitle: {
    color: COLORS.textPrimary,
    fontSize: 14,
    fontWeight: '700',
  },
  guardDesc: {
    color: COLORS.textSecondary,
    fontSize: 12,
    lineHeight: 17,
    marginTop: 2,
  },
  statusText: {
    fontSize: 11,
    fontWeight: '800',
  },
  cooldownBox: {
    marginTop: SPACING.md,
  },
  challengeBox: {
    marginTop: SPACING.lg,
    gap: SPACING.sm,
    paddingTop: SPACING.md,
    borderTopWidth: 1,
    borderTopColor: COLORS.borderSubtle,
  },
  challengeLabel: {
    color: COLORS.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  challengeCode: {
    color: COLORS.warning,
    fontSize: 14,
    fontWeight: '800',
    letterSpacing: 0.8,
    backgroundColor: COLORS.background,
    padding: SPACING.md,
    borderRadius: RADII.md,
    textAlign: 'center',
  },
  input: {
    backgroundColor: COLORS.background,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADII.md,
    color: COLORS.textPrimary,
    paddingHorizontal: SPACING.md,
    paddingVertical: 10,
    fontSize: 14,
  },
  stepText: {
    color: COLORS.textSecondary,
    fontSize: 12,
    lineHeight: 18,
    marginTop: 4,
  },
  oemBtnRow: {
    flexDirection: 'row',
    gap: SPACING.sm,
    marginTop: SPACING.md,
  },
  customDurationRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    marginTop: SPACING.md,
  },
  durationInput: {
    width: 88,
    textAlign: 'center',
    fontWeight: '700',
  },
  unitChip: {
    backgroundColor: COLORS.surfaceElevated,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADII.pill,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  guardActions: {
    gap: 6,
    alignItems: 'flex-end',
  },
});
