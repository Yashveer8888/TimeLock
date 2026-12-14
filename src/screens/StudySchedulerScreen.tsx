import React, { useEffect, useState } from 'react';
import {
  Alert,
  Modal,
  Pressable,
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
import type {
  DayOfWeek,
  GeofenceTriggerConfig,
  StudyScheduleRule,
  WifiTriggerConfig,
} from '../types/timelock';
import {
  DAY_LABELS,
  formatClockHHMM24,
  formatDaysOfWeek,
  formatNextSundayUnlockCountdown,
  formatTime24to12,
  isBedtimeWindowActiveNow,
  isScheduleActiveNow,
  isSundayPre4AmWindow,
  parseClockHHMM24,
} from '../utils/formatters';

const ALL_DAYS: DayOfWeek[] = [2, 3, 4, 5, 6, 7, 1];
const SHORT_VIDEO_LIMIT_PRESETS = [0, 5, 10, 15, 30];

type ShortFilterKey = 'blockReels' | 'blockShorts' | 'blockSpotlight';
type ShortLimitKey =
  | 'reelsLimitMinutes'
  | 'shortsLimitMinutes'
  | 'spotlightLimitMinutes';
type ShortCommittedKey =
  | 'reelsRuleCommitted'
  | 'shortsRuleCommitted'
  | 'spotlightRuleCommitted';

interface PendingShortConfirm {
  kind: 'limit' | 'flag';
  key: ShortFilterKey;
  limitKey?: ShortLimitKey;
  committedKey: ShortCommittedKey;
  label: string;
  minutes?: number;
  enabled?: boolean;
}

function committedKeyForShort(key: ShortFilterKey): ShortCommittedKey {
  if (key === 'blockReels') {
    return 'reelsRuleCommitted';
  }
  if (key === 'blockShorts') {
    return 'shortsRuleCommitted';
  }
  return 'spotlightRuleCommitted';
}

export const StudySchedulerScreen: React.FC = React.memo(() => {
  const { rules, installedApps, nativeSnapshot, updateRules } = useTimeLock();

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [scheduleModalOpen, setScheduleModalOpen] = useState(false);
  const [schedName, setSchedName] = useState('College Focus');
  const [schedDays, setSchedDays] = useState<DayOfWeek[]>([2, 3, 4, 5, 6, 7]);
  const [startHour, setStartHour] = useState('9');
  const [startMin, setStartMin] = useState('0');
  const [endHour, setEndHour] = useState('13');
  const [endMin, setEndMin] = useState('0');
  const [schedMode, setSchedMode] = useState<'block_selected' | 'whitelist_only'>(
    'whitelist_only',
  );

  const [bedtimeEditorOpen, setBedtimeEditorOpen] = useState(false);
  const [sleepTimeInput, setSleepTimeInput] = useState(() =>
    formatClockHHMM24(rules.bedtime.sleepHour, rules.bedtime.sleepMinute),
  );
  const [wakeTimeInput, setWakeTimeInput] = useState(() =>
    formatClockHHMM24(rules.bedtime.wakeHour, rules.bedtime.wakeMinute),
  );
  const [windDownBeforeInput, setWindDownBeforeInput] = useState(() =>
    String(rules.bedtime.windDownMinutesBeforeSleep),
  );
  const [windUpAfterInput, setWindUpAfterInput] = useState(() =>
    String(rules.bedtime.windUpMinutesAfterWake),
  );

  const [reelsCustomMin, setReelsCustomMin] = useState(() =>
    String(rules.contentFilter.reelsLimitMinutes ?? 0),
  );
  const [shortsCustomMin, setShortsCustomMin] = useState(() =>
    String(rules.contentFilter.shortsLimitMinutes ?? 0),
  );
  const [spotlightCustomMin, setSpotlightCustomMin] = useState(() =>
    String(rules.contentFilter.spotlightLimitMinutes ?? 0),
  );

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const [newKeyword, setNewKeyword] = useState('');
  const [newChannel, setNewChannel] = useState('');
  const [newDomain, setNewDomain] = useState('');
  const [newBlockedKeyword, setNewBlockedKeyword] = useState('');
  const [shortLockConfirm, setShortLockConfirm] =
    useState<PendingShortConfirm | null>(null);
  const [bedtimeSetupModalOpen, setBedtimeSetupModalOpen] = useState(false);

  const [wifiSsidInput, setWifiSsidInput] = useState('');
  const [wifiLabelInput, setWifiLabelInput] = useState('Campus Wi-Fi');
  const [geoLabelInput, setGeoLabelInput] = useState('College / Library');
  const [geoLatInput, setGeoLatInput] = useState('');
  const [geoLngInput, setGeoLngInput] = useState('');
  const [geoRadiusInput, setGeoRadiusInput] = useState('150');

  const toggleDay = (d: DayOfWeek) => {
    setSchedDays(prev =>
      prev.includes(d) ? prev.filter(x => x !== d) : [...prev, d],
    );
  };

  const createSchedule = async () => {
    if (schedDays.length === 0) {
      Alert.alert('Select Days', 'Choose at least one day of the week.');
      return;
    }
    const distractingPkgs = installedApps
      .filter(
        a =>
          a.category === 'social' ||
          a.category === 'video' ||
          a.category === 'game' ||
          rules.appLimits.some(l => l.packageName === a.packageName),
      )
      .map(a => a.packageName);

    const nextRule: StudyScheduleRule = {
      id: `sched_${Date.now()}`,
      name: schedName.trim() || 'Focus Block',
      daysOfWeek: schedDays,
      startHour: Math.max(0, Math.min(23, parseInt(startHour, 10) || 9)),
      startMinute: Math.max(0, Math.min(59, parseInt(startMin, 10) || 0)),
      endHour: Math.max(0, Math.min(23, parseInt(endHour, 10) || 13)),
      endMinute: Math.max(0, Math.min(59, parseInt(endMin, 10) || 0)),
      mode: schedMode,
      blockedPackages: distractingPkgs,
      whitelistedPackages: rules.whitelist.whitelistedPackages,
      enabled: true,
    };

    await updateRules(prev => ({
      ...prev,
      schedules: [...prev.schedules, nextRule],
    }));
    setScheduleModalOpen(false);
  };

  const isScheduleLockedNow = (sched: StudyScheduleRule) =>
    isScheduleActiveNow(sched, nowMs) ||
    (nativeSnapshot.activeContextProfileId !== '' &&
      nativeSnapshot.activeContextProfileId === sched.id);

  const sundayWindowOpen =
    nativeSnapshot.sundayEditWindowOpen ??
    (isSundayPre4AmWindow(nowMs) && !nativeSnapshot.timeTamperActive);
  const sundayCountdownLabel = formatNextSundayUnlockCountdown(nowMs);
  const bedtimeActiveNow = isBedtimeWindowActiveNow(rules.bedtime, nowMs);
  const bedtimeToggleLocked =
    (bedtimeActiveNow && !sundayWindowOpen) ||
    (!sundayWindowOpen &&
      (nativeSnapshot.bedtimeConfigured ?? rules.bedtime.enabled));
  const bedtimeTimesLocked =
    (bedtimeActiveNow && !sundayWindowOpen) ||
    (!sundayWindowOpen &&
      (nativeSnapshot.bedtimeTimesConfigured ?? rules.bedtime.enabled));

  const isShortCategoryConfigured = (key: ShortFilterKey) => {
    if (key === 'blockReels') {
      return Boolean(
        nativeSnapshot.reelsConfigured ||
          rules.contentFilter.reelsRuleCommitted ||
          (rules.contentFilter.reelsLimitMinutes ?? 0) > 0 ||
          !rules.contentFilter.blockReels,
      );
    }
    if (key === 'blockShorts') {
      return Boolean(
        nativeSnapshot.shortsConfigured ||
          rules.contentFilter.shortsRuleCommitted ||
          (rules.contentFilter.shortsLimitMinutes ?? 0) > 0 ||
          !rules.contentFilter.blockShorts,
      );
    }
    return Boolean(
      nativeSnapshot.spotlightConfigured ||
        rules.contentFilter.spotlightRuleCommitted ||
        (rules.contentFilter.spotlightLimitMinutes ?? 0) > 0 ||
        !rules.contentFilter.blockSpotlight,
    );
  };

  const isShortCategorySundayLocked = (key: ShortFilterKey) => {
    if (sundayWindowOpen) {
      return false;
    }
    return isShortCategoryConfigured(key);
  };

  const toggleScheduleEnabled = async (id: string, enabled: boolean) => {
    const target = rules.schedules.find(s => s.id === id);
    if (target && !enabled && isScheduleLockedNow(target)) {
      Alert.alert(
        'Schedule Currently Active',
        `"${target.name}" is running right now and cannot be disabled until its scheduled end time.`,
      );
      return;
    }
    if (target && !sundayWindowOpen) {
      Alert.alert(
        'Sunday < 4 AM Update Lock',
        `Saved schedules can only be toggled or edited on Sunday morning before 4:00 AM. ${sundayCountdownLabel}`,
      );
      return;
    }
    await updateRules(prev => ({
      ...prev,
      schedules: prev.schedules.map(s => (s.id === id ? { ...s, enabled } : s)),
    }));
  };

  const toggleScheduleMode = async (id: string) => {
    const target = rules.schedules.find(s => s.id === id);
    if (
      target &&
      target.mode === 'whitelist_only' &&
      isScheduleLockedNow(target)
    ) {
      Alert.alert(
        'Schedule Currently Active',
        `"${target.name}" is running right now and cannot relax Block All Non-Essential mode until it ends.`,
      );
      return;
    }
    if (target && !sundayWindowOpen) {
      Alert.alert(
        'Sunday < 4 AM Update Lock',
        `Saved schedules can only be modified on Sunday morning before 4:00 AM. ${sundayCountdownLabel}`,
      );
      return;
    }
    await updateRules(prev => ({
      ...prev,
      schedules: prev.schedules.map(s =>
        s.id === id
          ? {
              ...s,
              mode: s.mode === 'whitelist_only' ? 'block_selected' : 'whitelist_only',
            }
          : s,
      ),
    }));
  };

  const deleteSchedule = async (id: string) => {
    const target = rules.schedules.find(s => s.id === id);
    if (target && isScheduleLockedNow(target)) {
      Alert.alert(
        'Active Schedule Locked',
        `"${target.name}" cannot be deleted while the scheduled session is running.`,
      );
      return;
    }
    if (target && !sundayWindowOpen) {
      Alert.alert(
        'Sunday < 4 AM Update Lock',
        `Saved schedules can only be removed on Sunday morning before 4:00 AM. ${sundayCountdownLabel}`,
      );
      return;
    }
    await updateRules(prev => ({
      ...prev,
      schedules: prev.schedules.filter(s => s.id !== id),
    }));
  };

  const toggleBedtimeEnabled = async (enabled: boolean) => {
    if (bedtimeActiveNow && !sundayWindowOpen) {
      Alert.alert(
        'Sleep & Morning Guard Active Now',
        'Sleep & Morning Guard is running right now and cannot be turned off or changed until wake-up and Sunday before 4:00 AM.',
      );
      return;
    }
    if (bedtimeToggleLocked) {
      Alert.alert(
        'Sunday < 4 AM Update Lock',
        `Sleep & Morning Guard can only be turned on/off or updated on Sunday morning before 4:00 AM. ${sundayCountdownLabel}`,
      );
      return;
    }
    if (enabled && !rules.bedtime.enabled && !sundayWindowOpen) {
      setSleepTimeInput(
        formatClockHHMM24(rules.bedtime.sleepHour, rules.bedtime.sleepMinute),
      );
      setWakeTimeInput(
        formatClockHHMM24(rules.bedtime.wakeHour, rules.bedtime.wakeMinute),
      );
      setWindDownBeforeInput(String(rules.bedtime.windDownMinutesBeforeSleep));
      setWindUpAfterInput(String(rules.bedtime.windUpMinutesAfterWake));
      setBedtimeSetupModalOpen(true);
      return;
    }
    await updateRules(prev => ({
      ...prev,
      bedtime: { ...prev.bedtime, enabled },
    }));
  };

  const saveBedtimeSchedule = async (enableGuard?: boolean) => {
    if (bedtimeActiveNow && !sundayWindowOpen) {
      Alert.alert(
        'Sleep & Morning Guard Active Now',
        'Sleep & Morning Guard is active right now — times cannot be changed while running.',
      );
      return;
    }
    if (bedtimeTimesLocked) {
      Alert.alert(
        'Sunday < 4 AM Update Lock',
        `Sleep & Morning Guard times are locked once set. You can update them only on Sunday morning before 4:00 AM. ${sundayCountdownLabel}`,
      );
      return;
    }
    const sleep = parseClockHHMM24(sleepTimeInput);
    const wake = parseClockHHMM24(wakeTimeInput);
    if (!sleep || !wake) {
      Alert.alert(
        'Invalid Time Format',
        'Enter Sleep and Wake times in 24-hour HH:MM format (for example 22:30 and 06:30).',
      );
      return;
    }
    const beforeMins = Math.max(
      0,
      Math.min(240, parseInt(windDownBeforeInput, 10) || 0),
    );
    const afterMins = Math.max(
      0,
      Math.min(240, parseInt(windUpAfterInput, 10) || 0),
    );
    await updateRules(prev => ({
      ...prev,
      bedtime: {
        ...prev.bedtime,
        enabled: enableGuard ?? prev.bedtime.enabled,
        sleepHour: sleep.hour,
        sleepMinute: sleep.minute,
        wakeHour: wake.hour,
        wakeMinute: wake.minute,
        windDownMinutesBeforeSleep: beforeMins,
        windUpMinutesAfterWake: afterMins,
      },
    }));
    setBedtimeEditorOpen(false);
    setBedtimeSetupModalOpen(false);
  };

  const isShortQuotaCompletedToday = (
    enabled: boolean,
    limitMins: number,
    usedSeconds: number,
  ) => enabled && limitMins > 0 && usedSeconds >= limitMins * 60;

  const commitShortVideoFlag = async (
    key: ShortFilterKey,
    committedKey: ShortCommittedKey,
    val: boolean,
  ) => {
    await updateRules(prev => ({
      ...prev,
      contentFilter: {
        ...prev.contentFilter,
        [key]: val,
        [committedKey]: true,
      },
    }));
  };

  const commitShortVideoLimit = async (
    limitKey: ShortLimitKey,
    committedKey: ShortCommittedKey,
    mins: number,
  ) => {
    await updateRules(prev => ({
      ...prev,
      contentFilter: {
        ...prev.contentFilter,
        [limitKey]: mins,
        [committedKey]: true,
      },
    }));
  };

  const toggleShortVideoFlag = async (
    key: ShortFilterKey,
    limitMins: number,
    usedSeconds: number,
    label: string,
    val: boolean,
  ) => {
    if (!val && isShortQuotaCompletedToday(true, limitMins, usedSeconds)) {
      Alert.alert(
        'Daily Watch Quota Complete',
        `${label} watch time (${limitMins}m) is finished today and locked until tomorrow.`,
      );
      return;
    }
    if (isShortCategorySundayLocked(key)) {
      Alert.alert(
        'Sunday < 4 AM Update Lock',
        `${label} rules can only be modified on Sunday morning before 4:00 AM. ${sundayCountdownLabel}`,
      );
      return;
    }
    const committedKey = committedKeyForShort(key);
    if (!isShortCategoryConfigured(key)) {
      setShortLockConfirm({
        kind: 'flag',
        key,
        committedKey,
        label,
        enabled: val,
      });
      return;
    }
    await commitShortVideoFlag(key, committedKey, val);
  };

  const updateShortVideoLimit = async (
    key: ShortFilterKey,
    limitKey: ShortLimitKey,
    enabled: boolean,
    currentLimitMins: number,
    usedSeconds: number,
    label: string,
    nextMins: number,
  ) => {
    const cleanNext = Math.max(0, Math.min(240, Math.round(nextMins)));
    if (
      isShortQuotaCompletedToday(enabled, currentLimitMins, usedSeconds) &&
      cleanNext > currentLimitMins
    ) {
      Alert.alert(
        'Daily Watch Quota Complete',
        `${label} watch limit (${currentLimitMins}m) is already used up today — cannot increase until tomorrow.`,
      );
      return;
    }
    if (isShortCategorySundayLocked(key)) {
      Alert.alert(
        'Sunday < 4 AM Update Lock',
        `${label} watch limit is locked. Saved quotas can only be updated on Sunday morning before 4:00 AM. ${sundayCountdownLabel}`,
      );
      return;
    }
    const committedKey = committedKeyForShort(key);
    if (!isShortCategoryConfigured(key)) {
      setShortLockConfirm({
        kind: 'limit',
        key,
        limitKey,
        committedKey,
        label,
        minutes: cleanNext,
      });
      return;
    }
    await commitShortVideoLimit(limitKey, committedKey, cleanNext);
  };

  const updateContentFlag = async (
    key: 'youtubeStudyOnly' | 'browserBlockerEnabled',
    val: boolean,
  ) => {
    if (
      key === 'browserBlockerEnabled' &&
      rules.contentFilter.browserBlockerEnabled &&
      !val &&
      !sundayWindowOpen
    ) {
      Alert.alert(
        'Sunday < 4 AM Update Lock',
        `Website Blocking can only be turned off on Sunday morning before 4:00 AM. ${sundayCountdownLabel}`,
      );
      return;
    }
    await updateRules(prev => ({
      ...prev,
      contentFilter: {
        ...prev.contentFilter,
        [key]: val,
      },
    }));
  };

  const addFilterToken = async (
    field:
      | 'studyKeywords'
      | 'whitelistedChannels'
      | 'blockedDomains'
      | 'blockedKeywords',
    value: string,
    clearFn: () => void,
  ) => {
    let clean = value.trim().toLowerCase();
    if (field === 'blockedDomains') {
      clean = clean
        .replace(/^https?:\/\//, '')
        .replace(/^www\./, '')
        .replace(/\/+$/, '');
    }
    if (!clean) {
      return;
    }
    await updateRules(prev => {
      const existing = prev.contentFilter[field];
      if (existing.includes(clean)) {
        return prev;
      }
      return {
        ...prev,
        contentFilter: {
          ...prev.contentFilter,
          [field]: [...existing, clean],
        },
      };
    });
    clearFn();
  };

  const removeFilterToken = async (
    field:
      | 'studyKeywords'
      | 'whitelistedChannels'
      | 'blockedDomains'
      | 'blockedKeywords',
    token: string,
  ) => {
    if (
      (field === 'blockedDomains' || field === 'blockedKeywords') &&
      !sundayWindowOpen
    ) {
      Alert.alert(
        'Sunday < 4 AM Update Lock',
        `You can add blocked websites or URL keywords anytime, but removing them is permitted only on Sunday morning before 4:00 AM. ${sundayCountdownLabel}`,
      );
      return;
    }
    await updateRules(prev => ({
      ...prev,
      contentFilter: {
        ...prev.contentFilter,
        [field]: prev.contentFilter[field].filter(t => t !== token),
      },
    }));
  };

  const detectCurrentWifi = async () => {
    if (!TimeLockBridge.isAvailable()) {
      return;
    }
    const ssid = await TimeLockBridge.getCurrentWifiSsid();
    if (!ssid) {
      Alert.alert(
        'Wi-Fi SSID Unavailable',
        'Connect to Wi-Fi and grant Location permission so Android can read the active SSID.',
      );
      return;
    }
    setWifiSsidInput(ssid);
  };

  const addWifiTrigger = async () => {
    const ssid = wifiSsidInput.trim();
    if (!ssid) {
      return;
    }
    const targetProfileId = rules.schedules[0]?.id ?? 'default_context';
    const next: WifiTriggerConfig = {
      id: `wifi_${Date.now()}`,
      label: wifiLabelInput.trim() || ssid,
      ssid,
      scheduleProfileId: targetProfileId,
      enabled: true,
    };
    await updateRules(prev => ({
      ...prev,
      wifiTriggers: [...prev.wifiTriggers, next],
    }));
    setWifiSsidInput('');
  };

  const addGeofenceTrigger = async () => {
    const lat = parseFloat(geoLatInput);
    const lng = parseFloat(geoLngInput);
    if (Number.isNaN(lat) || Number.isNaN(lng)) {
      Alert.alert(
        'Coordinates Required',
        'Enter valid latitude and longitude (e.g., 28.5450, 77.1926).',
      );
      return;
    }
    const targetProfileId = rules.schedules[0]?.id ?? 'default_context';
    const next: GeofenceTriggerConfig = {
      id: `geo_${Date.now()}`,
      label: geoLabelInput.trim() || 'Focus Zone',
      latitude: lat,
      longitude: lng,
      radiusMeters: Math.max(75, parseInt(geoRadiusInput, 10) || 150),
      scheduleProfileId: targetProfileId,
      enabled: true,
    };
    await updateRules(prev => ({
      ...prev,
      geofences: [...prev.geofences, next],
    }));
    setGeoLatInput('');
    setGeoLngInput('');
  };

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled">
      {/* Weekly Sunday < 4 AM Rule Update Window */}
      <GlassCard variant={sundayWindowOpen ? 'primary' : 'default'}>
        <Text style={styles.kicker}>WEEKLY RULE UPDATE WINDOW</Text>
        <Text style={styles.cardTitle}>
          {sundayWindowOpen
            ? 'Sunday Update Window Open (< 4:00 AM)'
            : 'Saved Rules Locked Until Sunday < 4 AM'}
        </Text>
        <Text style={styles.mutedText}>
          {sundayCountdownLabel}. You can always add new schedules; saved schedules, Sleep & Morning Guard, and Short-Video limits can only be edited or turned off on Sunday morning before 4:00 AM.
        </Text>
      </GlassCard>

      {/* Study & Work Schedules */}
      <GlassCard>
        <View style={styles.rowBetween}>
          <View style={styles.flexOne}>
            <Text style={styles.kicker}>STUDY & WORK SCHEDULER</Text>
            <Text style={styles.cardTitle}>Recurring Focus Profiles</Text>
          </View>
          <PrimaryButton
            label="+ Add Slot"
            compact
            onPress={() => {
              setSchedMode('whitelist_only');
              setScheduleModalOpen(true);
            }}
          />
        </View>

        {rules.schedules.length === 0 ? (
          <Text style={styles.mutedText}>
            Add recurring blocks like Mon–Sat 9:00 AM–1:00 PM College or 6:00
            PM–9:00 PM Coding.
          </Text>
        ) : (
          <View style={styles.listGap}>
            {rules.schedules.map(sched => {
              const activeNow = isScheduleLockedNow(sched);
              return (
                <View
                  key={sched.id}
                  style={[styles.itemCard, activeNow && styles.itemCardActive]}>
                  <View style={styles.rowBetween}>
                    <View style={styles.flexOne}>
                      <View style={styles.titleRowInline}>
                        <Text style={styles.itemTitle}>{sched.name}</Text>
                        {activeNow && (
                          <Text style={styles.activeNowBadge}>
                            ACTIVE NOW • LOCKED
                          </Text>
                        )}
                      </View>
                      <Text style={styles.itemMeta}>
                        {formatDaysOfWeek(sched.daysOfWeek)}
                      </Text>
                      <Text style={styles.itemTime}>
                        {formatTime24to12(sched.startHour, sched.startMinute)} –{' '}
                        {formatTime24to12(sched.endHour, sched.endMinute)} •{' '}
                        {sched.mode === 'whitelist_only'
                          ? 'Block All Non-Essential'
                          : 'Block Selected Only'}
                      </Text>
                      <Pressable
                        onPress={() => toggleScheduleMode(sched.id)}
                        style={[
                          styles.modeBadgeBtn,
                          sched.mode === 'whitelist_only' &&
                            styles.modeBadgeBtnActive,
                        ]}>
                        <Text
                          style={[
                            styles.modeBadgeText,
                            sched.mode === 'whitelist_only' &&
                              styles.modeBadgeTextActive,
                          ]}>
                          {sched.mode === 'whitelist_only'
                            ? activeNow
                              ? 'Strict Whitelist Active'
                              : 'Strict Whitelist Mode (Tap to switch)'
                            : 'Selected Apps Mode (Tap for All Non-Essential)'}
                        </Text>
                      </Pressable>
                    </View>
                    <View style={styles.itemControls}>
                      <Switch
                        value={sched.enabled}
                        onValueChange={v => toggleScheduleEnabled(sched.id, v)}
                        trackColor={{
                          false: COLORS.border,
                          true: COLORS.primaryMuted,
                        }}
                        thumbColor={
                          sched.enabled ? COLORS.primary : COLORS.textSecondary
                        }
                      />
                      <Pressable onPress={() => deleteSchedule(sched.id)}>
                        <Text
                          style={
                            activeNow || !sundayWindowOpen
                              ? styles.lockedLink
                              : styles.removeLink
                          }>
                          {activeNow
                            ? 'Locked'
                            : !sundayWindowOpen
                            ? 'Sun < 4 AM'
                            : 'Delete'}
                        </Text>
                      </Pressable>
                    </View>
                  </View>
                </View>
              );
            })}
          </View>
        )}
      </GlassCard>

      {/* Bedtime & Morning Wind-Down */}
      <GlassCard variant={bedtimeActiveNow ? 'primary' : 'default'}>
        <View style={styles.rowBetween}>
          <View style={styles.flexOne}>
            <Text style={styles.kicker}>SLEEP & MORNING GUARD</Text>
            <View style={styles.titleRowInline}>
              <Text style={styles.cardTitle}>Bedtime & Wind-Down</Text>
              {bedtimeActiveNow && (
                <Text style={styles.activeNowBadge}>ACTIVE NOW • LOCKED</Text>
              )}
            </View>
            <Text style={styles.mutedText}>
              Allows ONLY your Whitelisted apps from{' '}
              {rules.bedtime.windDownMinutesBeforeSleep}m before{' '}
              {formatTime24to12(
                rules.bedtime.sleepHour,
                rules.bedtime.sleepMinute,
              )}{' '}
              until {rules.bedtime.windUpMinutesAfterWake}m after{' '}
              {formatTime24to12(
                rules.bedtime.wakeHour,
                rules.bedtime.wakeMinute,
              )}
              .
            </Text>
            {(bedtimeActiveNow || bedtimeToggleLocked || bedtimeTimesLocked) && (
              <Text style={styles.shortQuotaLockedText}>
                {bedtimeActiveNow
                  ? 'Active right now — times and ON/OFF are locked during sleep hours and until Sunday < 4 AM.'
                  : `Saved Sleep & Morning Guard locked • Edits & ON/OFF open only on Sunday < 4 AM (${sundayCountdownLabel}).`}
              </Text>
            )}
          </View>
          <View style={styles.itemControls}>
            <Switch
              value={rules.bedtime.enabled}
              onValueChange={toggleBedtimeEnabled}
              trackColor={{ false: COLORS.border, true: COLORS.primaryMuted }}
              thumbColor={
                rules.bedtime.enabled ? COLORS.primary : COLORS.textSecondary
              }
            />
            <Pressable
              onPress={() => {
                setSleepTimeInput(
                  formatClockHHMM24(
                    rules.bedtime.sleepHour,
                    rules.bedtime.sleepMinute,
                  ),
                );
                setWakeTimeInput(
                  formatClockHHMM24(
                    rules.bedtime.wakeHour,
                    rules.bedtime.wakeMinute,
                  ),
                );
                setWindDownBeforeInput(
                  String(rules.bedtime.windDownMinutesBeforeSleep),
                );
                setWindUpAfterInput(
                  String(rules.bedtime.windUpMinutesAfterWake),
                );
                setBedtimeEditorOpen(prev => !prev);
              }}>
              <Text style={styles.editTimeLink}>
                {bedtimeEditorOpen
                  ? 'Close'
                  : bedtimeTimesLocked
                  ? 'View Times 🔒'
                  : 'Set Times'}
              </Text>
            </Pressable>
          </View>
        </View>

        {bedtimeEditorOpen && (
          <View style={styles.bedtimeEditorBox}>
            {bedtimeTimesLocked && (
              <Text style={styles.shortQuotaLockedText}>
                {bedtimeActiveNow
                  ? 'Sleep & Morning Guard is running right now — settings are read-only.'
                  : 'Saved Bedtime & Wind-Down times can only be updated on Sunday before 4:00 AM.'}
              </Text>
            )}
            <View style={styles.inlineInputRow}>
              <View style={styles.flexOne}>
                <Text style={styles.subLabelTight}>Sleep Time (24h HH:MM)</Text>
                <TextInput
                  value={sleepTimeInput}
                  onChangeText={setSleepTimeInput}
                  placeholder="23:00"
                  placeholderTextColor={COLORS.textMuted}
                  keyboardType="numbers-and-punctuation"
                  maxLength={5}
                  style={styles.input}
                />
              </View>
              <View style={styles.flexOne}>
                <Text style={styles.subLabelTight}>Lock Before Sleep (min)</Text>
                <TextInput
                  value={windDownBeforeInput}
                  onChangeText={setWindDownBeforeInput}
                  placeholder="60"
                  placeholderTextColor={COLORS.textMuted}
                  keyboardType="number-pad"
                  maxLength={3}
                  style={styles.input}
                />
              </View>
            </View>
            <View style={styles.inlineInputRow}>
              <View style={styles.flexOne}>
                <Text style={styles.subLabelTight}>Wake Time (24h HH:MM)</Text>
                <TextInput
                  value={wakeTimeInput}
                  onChangeText={setWakeTimeInput}
                  placeholder="07:00"
                  placeholderTextColor={COLORS.textMuted}
                  keyboardType="numbers-and-punctuation"
                  maxLength={5}
                  style={styles.input}
                />
              </View>
              <View style={styles.flexOne}>
                <Text style={styles.subLabelTight}>Morning Wind-Up (min)</Text>
                <TextInput
                  value={windUpAfterInput}
                  onChangeText={setWindUpAfterInput}
                  placeholder="30"
                  placeholderTextColor={COLORS.textMuted}
                  keyboardType="number-pad"
                  maxLength={3}
                  style={styles.input}
                />
              </View>
            </View>
            <PrimaryButton
              label={
                bedtimeActiveNow && !sundayWindowOpen
                  ? 'Locked While Active'
                  : bedtimeTimesLocked
                  ? 'Locked Until Sunday < 4 AM'
                  : 'Save Bedtime & Wind-Down Times'
              }
              compact
              variant={bedtimeTimesLocked ? 'secondary' : 'primary'}
              onPress={() => saveBedtimeSchedule()}
            />
          </View>
        )}
      </GlassCard>

      {/* Short-Form Watch Limits */}
      <GlassCard>
        <Text style={styles.kicker}>SHORT-FORM WATCH LIMITS</Text>
        <Text style={styles.cardTitle}>Reels, Shorts & Spotlight Quotas</Text>

        <View style={styles.toggleList}>
          {[
            {
              key: 'blockReels' as const,
              limitKey: 'reelsLimitMinutes' as const,
              label: 'Instagram Reels',
              enabled: rules.contentFilter.blockReels,
              limitMins: rules.contentFilter.reelsLimitMinutes ?? 0,
              usedSeconds: nativeSnapshot.reelsUsedSeconds ?? 0,
              customText: reelsCustomMin,
              setCustomText: setReelsCustomMin,
            },
            {
              key: 'blockShorts' as const,
              limitKey: 'shortsLimitMinutes' as const,
              label: 'YouTube Shorts',
              enabled: rules.contentFilter.blockShorts,
              limitMins: rules.contentFilter.shortsLimitMinutes ?? 0,
              usedSeconds: nativeSnapshot.shortsUsedSeconds ?? 0,
              customText: shortsCustomMin,
              setCustomText: setShortsCustomMin,
            },
            {
              key: 'blockSpotlight' as const,
              limitKey: 'spotlightLimitMinutes' as const,
              label: 'Snapchat Spotlight',
              enabled: rules.contentFilter.blockSpotlight,
              limitMins: rules.contentFilter.spotlightLimitMinutes ?? 0,
              usedSeconds: nativeSnapshot.spotlightUsedSeconds ?? 0,
              customText: spotlightCustomMin,
              setCustomText: setSpotlightCustomMin,
            },
          ].map(item => {
            const quotaLocked = isShortQuotaCompletedToday(
              item.enabled,
              item.limitMins,
              item.usedSeconds,
            );
            const sundayLocked = isShortCategorySundayLocked(item.key);
            const usedMin = Math.floor(item.usedSeconds / 60);
            const usedRemSec = item.usedSeconds % 60;
            return (
              <View key={item.key} style={styles.shortVideoBlock}>
                <View style={styles.toggleRow}>
                  <View style={styles.flexOne}>
                    <Text style={styles.toggleLabel}>{item.label}</Text>
                    <Text
                      style={
                        quotaLocked || sundayLocked
                          ? styles.shortQuotaLockedText
                          : styles.shortQuotaHint
                      }>
                      {!item.enabled
                        ? sundayLocked
                          ? 'Filter off • Updates locked until Sunday < 4 AM'
                          : 'Filter off'
                        : item.limitMins <= 0
                        ? `Instant Block (0 min watch allowed)${
                            sundayLocked ? ' • Edits Sun < 4 AM' : ''
                          }`
                        : quotaLocked
                        ? `Watch limit ${item.limitMins}m reached today • LOCKED & ANTI-UNINSTALL ARMED`
                        : `Daily limit ${item.limitMins}m • Watched today: ${usedMin}m ${usedRemSec}s${
                            sundayLocked ? ' • Edits Sun < 4 AM' : ''
                          }`}
                    </Text>
                  </View>
                  <Switch
                    value={item.enabled}
                    onValueChange={v =>
                      toggleShortVideoFlag(
                        item.key,
                        item.limitMins,
                        item.usedSeconds,
                        item.label,
                        v,
                      )
                    }
                    trackColor={{
                      false: COLORS.border,
                      true: COLORS.primaryMuted,
                    }}
                    thumbColor={
                      item.enabled ? COLORS.primary : COLORS.textSecondary
                    }
                  />
                </View>

                {item.enabled && (
                  <View style={styles.shortLimitControls}>
                    <View style={styles.chipWrap}>
                      {SHORT_VIDEO_LIMIT_PRESETS.map(mins => (
                        <Pressable
                          key={mins}
                          onPress={() => {
                            item.setCustomText(String(mins));
                            updateShortVideoLimit(
                              item.key,
                              item.limitKey,
                              item.enabled,
                              item.limitMins,
                              item.usedSeconds,
                              item.label,
                              mins,
                            );
                          }}
                          style={[
                            styles.chip,
                            item.limitMins === mins && styles.chipActive,
                          ]}>
                          <Text
                            style={[
                              styles.chipText,
                              item.limitMins === mins && styles.chipTextActive,
                            ]}>
                            {mins === 0 ? 'Instant (0m)' : `${mins}m`}
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                    <View style={styles.inlineInputRow}>
                      <TextInput
                        value={item.customText}
                        onChangeText={item.setCustomText}
                        keyboardType="number-pad"
                        placeholder="min"
                        placeholderTextColor={COLORS.textMuted}
                        maxLength={3}
                        style={[styles.input, styles.shortLimitInput]}
                      />
                      <PrimaryButton
                        label={
                          quotaLocked || sundayLocked
                            ? 'Locked (Sun < 4 AM)'
                            : 'Set Watch Limit'
                        }
                        compact
                        variant={
                          quotaLocked || sundayLocked ? 'secondary' : 'primary'
                        }
                        onPress={() => {
                          const typed = parseInt(item.customText, 10);
                          updateShortVideoLimit(
                            item.key,
                            item.limitKey,
                            item.enabled,
                            item.limitMins,
                            item.usedSeconds,
                            item.label,
                            Number.isNaN(typed) ? 0 : typed,
                          );
                        }}
                      />
                    </View>
                  </View>
                )}
              </View>
            );
          })}
        </View>
      </GlassCard>

      {/* Website Blocking & YouTube Education Filter */}
      <GlassCard>
        <Text style={styles.kicker}>WEB & YOUTUBE EDUCATION FILTERS</Text>
        <Text style={styles.cardTitle}>
          Website Blocking & YouTube Study Filter
        </Text>

        <View style={styles.toggleList}>
          <View style={styles.toggleRow}>
            <View style={styles.flexOne}>
              <Text style={styles.toggleLabel}>Website Blocking</Text>
              <Text style={styles.shortQuotaHint}>
                Blocks listed websites and URL keywords in mobile browsers.
              </Text>
            </View>
            <Switch
              value={rules.contentFilter.browserBlockerEnabled}
              onValueChange={v => updateContentFlag('browserBlockerEnabled', v)}
              trackColor={{ false: COLORS.border, true: COLORS.primaryMuted }}
              thumbColor={
                rules.contentFilter.browserBlockerEnabled
                  ? COLORS.primary
                  : COLORS.textSecondary
              }
            />
          </View>

          <View style={styles.toggleRow}>
            <View style={styles.flexOne}>
              <Text style={styles.toggleLabel}>
                Filter YouTube for Education
              </Text>
              <Text style={styles.shortQuotaHint}>
                Allows only educational topics and your favourite channels on
                YouTube.
              </Text>
            </View>
            <Switch
              value={rules.contentFilter.youtubeStudyOnly}
              onValueChange={v => updateContentFlag('youtubeStudyOnly', v)}
              trackColor={{ false: COLORS.border, true: COLORS.primaryMuted }}
              thumbColor={
                rules.contentFilter.youtubeStudyOnly
                  ? COLORS.primary
                  : COLORS.textSecondary
              }
            />
          </View>
        </View>

        {/* Favourite YouTube Channels */}
        <Text style={styles.subLabel}>
          Favourite YouTube Channels (Always Allowed)
        </Text>
        <View style={styles.inlineInputRow}>
          <TextInput
            value={newChannel}
            onChangeText={setNewChannel}
            placeholder="Add favourite channel (e.g., Physics Wallah)"
            placeholderTextColor={COLORS.textMuted}
            style={[styles.input, styles.flexOne]}
          />
          <PrimaryButton
            label="Add"
            compact
            onPress={() =>
              addFilterToken('whitelistedChannels', newChannel, () =>
                setNewChannel(''),
              )
            }
          />
        </View>
        <View style={styles.chipWrap}>
          {rules.contentFilter.whitelistedChannels.map(ch => (
            <Pressable
              key={ch}
              onPress={() => removeFilterToken('whitelistedChannels', ch)}
              style={styles.tagChip}>
              <Text style={styles.tagText}>{ch} ✕</Text>
            </Pressable>
          ))}
        </View>

        {/* Education Keywords */}
        <Text style={styles.subLabel}>YouTube Education Keywords</Text>
        <View style={styles.inlineInputRow}>
          <TextInput
            value={newKeyword}
            onChangeText={setNewKeyword}
            placeholder="Add topic (e.g., calculus, lecture)"
            placeholderTextColor={COLORS.textMuted}
            style={[styles.input, styles.flexOne]}
          />
          <PrimaryButton
            label="Add"
            compact
            onPress={() =>
              addFilterToken('studyKeywords', newKeyword, () =>
                setNewKeyword(''),
              )
            }
          />
        </View>
        <View style={styles.chipWrap}>
          {rules.contentFilter.studyKeywords.map(kw => (
            <Pressable
              key={kw}
              onPress={() => removeFilterToken('studyKeywords', kw)}
              style={styles.tagChip}>
              <Text style={styles.tagText}>{kw} ✕</Text>
            </Pressable>
          ))}
        </View>

        {/* Blocked Websites / Domains */}
        <Text style={styles.subLabel}>Blocked Websites & Domains</Text>
        <Text style={styles.shortQuotaHint}>
          Add websites anytime • Remove only on Sunday before 4:00 AM.
        </Text>
        <View style={styles.inlineInputRow}>
          <TextInput
            value={newDomain}
            onChangeText={setNewDomain}
            placeholder="Add website (e.g., instagram.com)"
            placeholderTextColor={COLORS.textMuted}
            autoCapitalize="none"
            style={[styles.input, styles.flexOne]}
          />
          <PrimaryButton
            label="Add"
            compact
            onPress={() =>
              addFilterToken('blockedDomains', newDomain, () =>
                setNewDomain(''),
              )
            }
          />
        </View>
        <View style={styles.chipWrap}>
          {rules.contentFilter.blockedDomains.map(dom => (
            <Pressable
              key={dom}
              onPress={() => removeFilterToken('blockedDomains', dom)}
              style={[styles.tagChip, styles.dangerTagChip]}>
              <Text style={styles.dangerTagText}>
                {dom} {sundayWindowOpen ? '✕' : '🔒'}
              </Text>
            </Pressable>
          ))}
        </View>

        {/* Blocked URL Keywords */}
        <Text style={styles.subLabel}>Blocked URL Keywords</Text>
        <Text style={styles.shortQuotaHint}>
          Add URL keywords anytime • Remove only on Sunday before 4:00 AM.
        </Text>
        <View style={styles.inlineInputRow}>
          <TextInput
            value={newBlockedKeyword}
            onChangeText={setNewBlockedKeyword}
            placeholder="Add URL keyword (e.g., gaming)"
            placeholderTextColor={COLORS.textMuted}
            autoCapitalize="none"
            style={[styles.input, styles.flexOne]}
          />
          <PrimaryButton
            label="Add"
            compact
            onPress={() =>
              addFilterToken('blockedKeywords', newBlockedKeyword, () =>
                setNewBlockedKeyword(''),
              )
            }
          />
        </View>
        <View style={styles.chipWrap}>
          {rules.contentFilter.blockedKeywords.map(kw => (
            <Pressable
              key={kw}
              onPress={() => removeFilterToken('blockedKeywords', kw)}
              style={[styles.tagChip, styles.dangerTagChip]}>
              <Text style={styles.dangerTagText}>
                {kw} {sundayWindowOpen ? '✕' : '🔒'}
              </Text>
            </Pressable>
          ))}
        </View>
      </GlassCard>

      {/* Context-Aware Auto-Block (Wi-Fi & Geofencing) */}
      <GlassCard>
        <Text style={styles.kicker}>CONTEXT-AWARE AUTO-BLOCK</Text>
        <Text style={styles.cardTitle}>Wi-Fi SSID & Location Geofences</Text>

        <Text style={styles.subLabel}>Wi-Fi SSID Trigger</Text>
        <View style={styles.inlineInputRow}>
          <TextInput
            value={wifiLabelInput}
            onChangeText={setWifiLabelInput}
            placeholder="Label (College Wi-Fi)"
            placeholderTextColor={COLORS.textMuted}
            style={[styles.input, styles.flexOne]}
          />
          <TextInput
            value={wifiSsidInput}
            onChangeText={setWifiSsidInput}
            placeholder="Wi-Fi SSID"
            placeholderTextColor={COLORS.textMuted}
            style={[styles.input, styles.flexOne]}
          />
        </View>
        <View style={styles.inlineInputRow}>
          <PrimaryButton
            label="Use Current Wi-Fi"
            compact
            variant="secondary"
            onPress={detectCurrentWifi}
            style={styles.flexOne}
          />
          <PrimaryButton
            label="Save Wi-Fi Trigger"
            compact
            onPress={addWifiTrigger}
            style={styles.flexOne}
          />
        </View>
        {rules.wifiTriggers.map(w => (
          <View key={w.id} style={styles.triggerRow}>
            <Text style={styles.itemMeta}>
              Wi-Fi: {w.label} ({w.ssid})
            </Text>
            <Pressable
              onPress={() =>
                updateRules(prev => ({
                  ...prev,
                  wifiTriggers: prev.wifiTriggers.filter(x => x.id !== w.id),
                }))
              }>
              <Text style={styles.removeLink}>Remove</Text>
            </Pressable>
          </View>
        ))}

        <Text style={styles.subLabel}>Location Geofence Zone</Text>
        <TextInput
          value={geoLabelInput}
          onChangeText={setGeoLabelInput}
          placeholder="Place Label (Library, Office)"
          placeholderTextColor={COLORS.textMuted}
          style={styles.input}
        />
        <View style={styles.inlineInputRow}>
          <TextInput
            value={geoLatInput}
            onChangeText={setGeoLatInput}
            placeholder="Latitude"
            placeholderTextColor={COLORS.textMuted}
            keyboardType="numbers-and-punctuation"
            style={[styles.input, styles.flexOne]}
          />
          <TextInput
            value={geoLngInput}
            onChangeText={setGeoLngInput}
            placeholder="Longitude"
            placeholderTextColor={COLORS.textMuted}
            keyboardType="numbers-and-punctuation"
            style={[styles.input, styles.flexOne]}
          />
          <TextInput
            value={geoRadiusInput}
            onChangeText={setGeoRadiusInput}
            placeholder="Radius(m)"
            placeholderTextColor={COLORS.textMuted}
            keyboardType="number-pad"
            style={[styles.input, styles.radiusInput]}
          />
        </View>
        <PrimaryButton
          label="Register Geofence"
          compact
          variant="secondary"
          onPress={addGeofenceTrigger}
        />
        {rules.geofences.map(g => (
          <View key={g.id} style={styles.triggerRow}>
            <Text style={styles.itemMeta}>
              Zone: {g.label} ({g.radiusMeters}m)
            </Text>
            <Pressable
              onPress={() =>
                updateRules(prev => ({
                  ...prev,
                  geofences: prev.geofences.filter(x => x.id !== g.id),
                }))
              }>
              <Text style={styles.removeLink}>Remove</Text>
            </Pressable>
          </View>
        ))}
      </GlassCard>

      {/* Add Schedule Modal */}
      <Modal
        visible={scheduleModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setScheduleModalOpen(false)}>
        <View style={styles.modalBackdrop}>
          <GlassCard variant="elevated" style={styles.modalCard}>
            <Text style={styles.modalTitle}>New Study / Work Schedule</Text>
            <TextInput
              value={schedName}
              onChangeText={setSchedName}
              placeholder="Profile Name"
              placeholderTextColor={COLORS.textMuted}
              style={styles.input}
            />

            <Text style={styles.subLabel}>Days</Text>
            <View style={styles.chipWrap}>
              {ALL_DAYS.map(d => (
                <Pressable
                  key={d}
                  onPress={() => toggleDay(d)}
                  style={[
                    styles.chip,
                    schedDays.includes(d) && styles.chipActive,
                  ]}>
                  <Text
                    style={[
                      styles.chipText,
                      schedDays.includes(d) && styles.chipTextActive,
                    ]}>
                    {DAY_LABELS[d]}
                  </Text>
                </Pressable>
              ))}
            </View>

            <Text style={styles.subLabel}>Start & End (24h HH : MM)</Text>
            <View style={styles.inlineInputRow}>
              <TextInput
                value={startHour}
                onChangeText={setStartHour}
                keyboardType="number-pad"
                style={[styles.input, styles.flexOne]}
              />
              <Text style={styles.colon}>:</Text>
              <TextInput
                value={startMin}
                onChangeText={setStartMin}
                keyboardType="number-pad"
                style={[styles.input, styles.flexOne]}
              />
              <Text style={styles.colon}>to</Text>
              <TextInput
                value={endHour}
                onChangeText={setEndHour}
                keyboardType="number-pad"
                style={[styles.input, styles.flexOne]}
              />
              <Text style={styles.colon}>:</Text>
              <TextInput
                value={endMin}
                onChangeText={setEndMin}
                keyboardType="number-pad"
                style={[styles.input, styles.flexOne]}
              />
            </View>

            <View style={styles.chipWrap}>
              <Pressable
                onPress={() => setSchedMode('whitelist_only')}
                style={[
                  styles.chip,
                  schedMode === 'whitelist_only' && styles.chipActive,
                ]}>
                <Text
                  style={[
                    styles.chipText,
                    schedMode === 'whitelist_only' && styles.chipTextActive,
                  ]}>
                  Block All Non-Essential Apps
                </Text>
              </Pressable>
              <Pressable
                onPress={() => setSchedMode('block_selected')}
                style={[
                  styles.chip,
                  schedMode === 'block_selected' && styles.chipActive,
                ]}>
                <Text
                  style={[
                    styles.chipText,
                    schedMode === 'block_selected' && styles.chipTextActive,
                  ]}>
                  Block Selected Only
                </Text>
              </Pressable>
            </View>
            {schedMode === 'whitelist_only' && (
              <Text style={styles.modeHint}>
                Automatically blocks every app except your Study Whitelist (Notes,
                PDF, Calculator, Phone).
              </Text>
            )}

            <View style={styles.inlineInputRow}>
              <PrimaryButton
                label="Cancel"
                compact
                variant="secondary"
                onPress={() => setScheduleModalOpen(false)}
                style={styles.flexOne}
              />
              <PrimaryButton
                label="Save Schedule"
                compact
                onPress={createSchedule}
                style={styles.flexOne}
              />
            </View>
          </GlassCard>
        </View>
      </Modal>

      {/* First-Time Short-Form Quota Sunday < 4 AM Warning Screen */}
      <Modal
        visible={shortLockConfirm != null}
        transparent
        animationType="fade"
        onRequestClose={() => setShortLockConfirm(null)}>
        <View style={styles.modalBackdrop}>
          <GlassCard variant="elevated" style={styles.noticeModalCard}>
            <Text style={styles.noticeLockBadge}>🔒 WEEKLY RULE LOCK NOTICE</Text>
            <Text style={styles.modalTitle}>
              Time Change Allowed Only Sunday Before 4:00 AM
            </Text>
            {shortLockConfirm && (
              <>
                <View style={styles.noticeHighlightBox}>
                  <Text style={styles.itemTitle}>{shortLockConfirm.label}</Text>
                  <Text style={styles.itemTime}>
                    {shortLockConfirm.kind === 'limit'
                      ? shortLockConfirm.minutes === 0
                        ? 'Instant Block (0 min allowed)'
                        : `Daily Watch Limit: ${shortLockConfirm.minutes} minutes`
                      : `Turn Filter ${shortLockConfirm.enabled ? 'ON' : 'OFF'}`}
                  </Text>
                </View>
                <Text style={styles.noticeBodyText}>
                  Once saved, you can change or turn off this Reels/Shorts/Spotlight limit ONLY on Sunday morning before 4:00 AM (00:00–03:59 AM).
                </Text>
                <Text style={styles.mutedText}>
                  If your daily watch limit finishes today, Anti-Uninstall Guard locks removal until Sunday before 4:00 AM. ({sundayCountdownLabel})
                </Text>
                <View style={styles.inlineInputRow}>
                  <PrimaryButton
                    label="Cancel"
                    compact
                    variant="secondary"
                    onPress={() => setShortLockConfirm(null)}
                    style={styles.flexOne}
                  />
                  <PrimaryButton
                    label="Confirm & Lock Rule"
                    compact
                    onPress={async () => {
                      const pending = shortLockConfirm;
                      setShortLockConfirm(null);
                      if (
                        pending.kind === 'limit' &&
                        pending.limitKey &&
                        pending.minutes !== undefined
                      ) {
                        await commitShortVideoLimit(
                          pending.limitKey,
                          pending.committedKey,
                          pending.minutes,
                        );
                      } else if (
                        pending.kind === 'flag' &&
                        pending.enabled !== undefined
                      ) {
                        await commitShortVideoFlag(
                          pending.key,
                          pending.committedKey,
                          pending.enabled,
                        );
                      }
                    }}
                    style={styles.flexOne}
                  />
                </View>
              </>
            )}
          </GlassCard>
        </View>
      </Modal>

      {/* Sleep & Morning Guard First-Time Setup & Sunday Lock Modal */}
      <Modal
        visible={bedtimeSetupModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setBedtimeSetupModalOpen(false)}>
        <View style={styles.modalBackdrop}>
          <GlassCard variant="elevated" style={styles.noticeModalCard}>
            <Text style={styles.noticeLockBadge}>🌙 SLEEP & MORNING GUARD</Text>
            <Text style={styles.modalTitle}>
              Enable Whitelist-Only Sleep Guard
            </Text>
            <Text style={styles.noticeBodyText}>
              While Sleep & Morning Guard is active, ONLY your Whitelisted apps can open. Once turned ON, turning it OFF or changing sleep times is allowed ONLY on Sunday before 4:00 AM.
            </Text>
            <View style={styles.inlineInputRow}>
              <View style={styles.flexOne}>
                <Text style={styles.subLabelTight}>Sleep Time (24h HH:MM)</Text>
                <TextInput
                  value={sleepTimeInput}
                  onChangeText={setSleepTimeInput}
                  placeholder="23:00"
                  placeholderTextColor={COLORS.textMuted}
                  keyboardType="numbers-and-punctuation"
                  maxLength={5}
                  style={styles.input}
                />
              </View>
              <View style={styles.flexOne}>
                <Text style={styles.subLabelTight}>Lock Before Sleep (min)</Text>
                <TextInput
                  value={windDownBeforeInput}
                  onChangeText={setWindDownBeforeInput}
                  placeholder="60"
                  placeholderTextColor={COLORS.textMuted}
                  keyboardType="number-pad"
                  maxLength={3}
                  style={styles.input}
                />
              </View>
            </View>
            <View style={styles.inlineInputRow}>
              <View style={styles.flexOne}>
                <Text style={styles.subLabelTight}>Wake Time (24h HH:MM)</Text>
                <TextInput
                  value={wakeTimeInput}
                  onChangeText={setWakeTimeInput}
                  placeholder="07:00"
                  placeholderTextColor={COLORS.textMuted}
                  keyboardType="numbers-and-punctuation"
                  maxLength={5}
                  style={styles.input}
                />
              </View>
              <View style={styles.flexOne}>
                <Text style={styles.subLabelTight}>Morning Wind-Up (min)</Text>
                <TextInput
                  value={windUpAfterInput}
                  onChangeText={setWindUpAfterInput}
                  placeholder="30"
                  placeholderTextColor={COLORS.textMuted}
                  keyboardType="number-pad"
                  maxLength={3}
                  style={styles.input}
                />
              </View>
            </View>
            <Text style={styles.shortQuotaHint}>{sundayCountdownLabel}</Text>
            <View style={styles.inlineInputRow}>
              <PrimaryButton
                label="Cancel"
                compact
                variant="secondary"
                onPress={() => setBedtimeSetupModalOpen(false)}
                style={styles.flexOne}
              />
              <PrimaryButton
                label="Enable & Lock Guard"
                compact
                onPress={() => saveBedtimeSchedule(true)}
                style={styles.flexOne}
              />
            </View>
          </GlassCard>
        </View>
      </Modal>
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
  cardTitle: {
    color: COLORS.textPrimary,
    fontSize: 16,
    fontWeight: '700',
    marginTop: 2,
  },
  mutedText: {
    color: COLORS.textSecondary,
    fontSize: 12,
    lineHeight: 17,
    marginTop: 6,
  },
  listGap: {
    marginTop: SPACING.md,
    gap: SPACING.sm,
  },
  itemCard: {
    backgroundColor: COLORS.surfaceElevated,
    borderRadius: RADII.md,
    padding: SPACING.md,
  },
  itemTitle: {
    color: COLORS.textPrimary,
    fontSize: 14,
    fontWeight: '700',
  },
  itemMeta: {
    color: COLORS.textSecondary,
    fontSize: 12,
    marginTop: 2,
  },
  itemTime: {
    color: COLORS.primary,
    fontSize: 12,
    fontWeight: '700',
    marginTop: 4,
  },
  modeBadgeBtn: {
    alignSelf: 'flex-start',
    marginTop: 6,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: RADII.pill,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.background,
  },
  modeBadgeBtnActive: {
    borderColor: 'rgba(29, 185, 84, 0.45)',
    backgroundColor: COLORS.primaryMuted,
  },
  modeBadgeText: {
    color: COLORS.textSecondary,
    fontSize: 10,
    fontWeight: '700',
  },
  modeBadgeTextActive: {
    color: COLORS.primary,
  },
  modeHint: {
    color: COLORS.textSecondary,
    fontSize: 11,
    lineHeight: 16,
    marginBottom: 8,
  },
  itemControls: {
    alignItems: 'flex-end',
    gap: 6,
  },
  removeLink: {
    color: COLORS.danger,
    fontSize: 11,
    fontWeight: '700',
  },
  toggleList: {
    marginTop: SPACING.md,
    gap: SPACING.sm,
  },
  toggleRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 4,
  },
  toggleLabel: {
    color: COLORS.textPrimary,
    fontSize: 14,
    fontWeight: '600',
  },
  subLabel: {
    color: COLORS.textSecondary,
    fontSize: 12,
    fontWeight: '700',
    marginTop: SPACING.md,
    marginBottom: 6,
  },
  inlineInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    marginBottom: 6,
  },
  input: {
    backgroundColor: COLORS.background,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADII.md,
    color: COLORS.textPrimary,
    paddingHorizontal: SPACING.md,
    paddingVertical: 9,
    fontSize: 13,
  },
  chipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginBottom: 6,
  },
  chip: {
    backgroundColor: COLORS.surfaceElevated,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADII.pill,
    paddingHorizontal: 11,
    paddingVertical: 6,
  },
  chipActive: {
    backgroundColor: COLORS.primaryMuted,
    borderColor: COLORS.primary,
  },
  chipText: {
    color: COLORS.textSecondary,
    fontSize: 12,
    fontWeight: '700',
  },
  chipTextActive: {
    color: COLORS.primary,
  },
  tagChip: {
    backgroundColor: COLORS.primaryMuted,
    borderRadius: RADII.pill,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  tagText: {
    color: COLORS.primary,
    fontSize: 11,
    fontWeight: '700',
  },
  dangerTagChip: {
    backgroundColor: COLORS.dangerMuted,
  },
  dangerTagText: {
    color: COLORS.danger,
    fontSize: 11,
    fontWeight: '700',
  },
  triggerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.borderSubtle,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.75)',
    justifyContent: 'center',
    padding: SPACING.lg,
  },
  modalCard: {
    gap: SPACING.sm,
  },
  modalTitle: {
    color: COLORS.textPrimary,
    fontSize: 18,
    fontWeight: '800',
  },
  colon: {
    color: COLORS.textSecondary,
    fontWeight: '700',
  },
  radiusInput: {
    width: 88,
  },
  itemCardActive: {
    borderWidth: 1,
    borderColor: 'rgba(29, 185, 84, 0.45)',
  },
  titleRowInline: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
  },
  activeNowBadge: {
    color: COLORS.primary,
    backgroundColor: COLORS.primaryMuted,
    fontSize: 9,
    fontWeight: '800',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: RADII.pill,
  },
  lockedLink: {
    color: COLORS.textMuted,
    fontSize: 11,
    fontWeight: '700',
  },
  editTimeLink: {
    color: COLORS.primary,
    fontSize: 12,
    fontWeight: '700',
  },
  bedtimeEditorBox: {
    marginTop: SPACING.md,
    paddingTop: SPACING.md,
    borderTopWidth: 1,
    borderTopColor: COLORS.borderSubtle,
    gap: SPACING.sm,
  },
  subLabelTight: {
    color: COLORS.textSecondary,
    fontSize: 11,
    fontWeight: '700',
    marginBottom: 4,
  },
  shortVideoBlock: {
    backgroundColor: COLORS.surfaceElevated,
    borderRadius: RADII.md,
    padding: SPACING.md,
    gap: 6,
  },
  shortQuotaHint: {
    color: COLORS.textSecondary,
    fontSize: 11,
    marginTop: 2,
  },
  shortQuotaLockedText: {
    color: COLORS.danger,
    fontSize: 11,
    fontWeight: '700',
    marginTop: 2,
  },
  shortLimitControls: {
    marginTop: 4,
    gap: 6,
  },
  shortLimitInput: {
    width: 78,
    textAlign: 'center',
    fontWeight: '700',
  },
  noticeModalCard: {
    gap: SPACING.md,
    borderWidth: 1,
    borderColor: COLORS.danger,
  },
  noticeLockBadge: {
    alignSelf: 'flex-start',
    color: COLORS.danger,
    backgroundColor: COLORS.dangerMuted,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.8,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: RADII.pill,
    overflow: 'hidden',
  },
  noticeHighlightBox: {
    backgroundColor: COLORS.surfaceElevated,
    borderRadius: RADII.md,
    padding: SPACING.md,
    gap: 2,
  },
  noticeBodyText: {
    color: COLORS.textPrimary,
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '600',
  },
});
