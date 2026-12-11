import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Alert, AppState } from 'react-native';
import { TimeLockBridge } from '../native/TimeLockBridge';
import { createDefaultRulesBundle, TimeLockStorage } from '../storage/mmkv';
import type {
  ActivityTimelineEntry,
  AmbientSoundType,
  DailyUsageStats,
  FocusSessionHistoryEntry,
  InstalledApp,
  NativeRulesSnapshot,
  NoisyAppEntry,
  OemBatteryHealth,
  PermissionStatus,
  SyncRulesResult,
  TimeLockRulesBundle,
  WeeklyUsageDay,
} from '../types/timelock';

interface TimeLockContextValue {
  rules: TimeLockRulesBundle;
  installedApps: InstalledApp[];
  appIconMap: Map<string, string>;
  todayUsage: DailyUsageStats;
  weeklyUsage: WeeklyUsageDay[];
  noisyApps: NoisyAppEntry[];
  timeline: ActivityTimelineEntry[];
  focusHistory: FocusSessionHistoryEntry[];
  permissions: PermissionStatus;
  nativeSnapshot: NativeRulesSnapshot;
  oemHealth: OemBatteryHealth | null;
  loadingApps: boolean;
  refreshing: boolean;
  updateRules: (
    updater: (prev: TimeLockRulesBundle) => TimeLockRulesBundle,
  ) => Promise<SyncRulesResult>;
  refreshAll: () => Promise<void>;
  refreshInstalledApps: (force?: boolean) => Promise<void>;
  startPomodoro: (
    focusMinutes: number,
    breakMinutes: number,
    ambientSound: AmbientSoundType,
    activityLabel?: string,
    blockNonEssential?: boolean,
  ) => Promise<void>;
  stopPomodoro: () => Promise<void>;
  triggerEmergencyBreak: () => Promise<void>;
  ensureServiceStarted: () => Promise<void>;
}

const EMPTY_USAGE: DailyUsageStats = {
  startTimeMs: 0,
  endTimeMs: 0,
  totalScreenTimeMs: 0,
  unlockCount: 0,
  apps: [],
  sessions: [],
  unlockTimestamps: [],
};

const EMPTY_PERMISSIONS: PermissionStatus = {
  usageStats: false,
  overlay: false,
  accessibility: false,
  notificationListener: false,
  deviceAdmin: false,
  batteryOptimizationIgnored: false,
  postNotifications: true,
  fineLocation: false,
  backgroundLocation: false,
  monitoringServiceRunning: false,
  manufacturer: 'Android',
};

const EMPTY_SNAPSHOT: NativeRulesSnapshot = {
  rulesJson: '',
  lastSyncedAtMs: 0,
  strictModeLocked: false,
  strictLockUntilMs: 0,
  emergencyBreakActive: false,
  emergencyBreakUntilMs: 0,
  remainingEmergencyBreaksToday: 1,
  activeContextProfileId: '',
  activeContextReason: '',
  studyMinutesToday: 0,
  studyStreakDays: 0,
  timeTamperActive: false,
  reelsUsedSeconds: 0,
  shortsUsedSeconds: 0,
  spotlightUsedSeconds: 0,
  sundayEditWindowOpen: false,
  uninstallGuardArmed: false,
  bedtimeConfigured: false,
  bedtimeTimesConfigured: false,
  reelsConfigured: false,
  shortsConfigured: false,
  spotlightConfigured: false,
  goalConfigured: false,
};

const TimeLockContext = createContext<TimeLockContextValue | null>(null);

export const TimeLockProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [rules, setRules] = useState<TimeLockRulesBundle>(() =>
    TimeLockStorage.getRulesBundle(),
  );
  const [installedApps, setInstalledApps] = useState<InstalledApp[]>(() =>
    TimeLockStorage.getCachedInstalledApps(),
  );
  const [todayUsage, setTodayUsage] = useState<DailyUsageStats>(EMPTY_USAGE);
  const [weeklyUsage, setWeeklyUsage] = useState<WeeklyUsageDay[]>([]);
  const [noisyApps, setNoisyApps] = useState<NoisyAppEntry[]>([]);
  const [timeline, setTimeline] = useState<ActivityTimelineEntry[]>([]);
  const [focusHistory, setFocusHistory] = useState<FocusSessionHistoryEntry[]>([]);
  const [permissions, setPermissions] = useState<PermissionStatus>(EMPTY_PERMISSIONS);
  const [nativeSnapshot, setNativeSnapshot] =
    useState<NativeRulesSnapshot>(EMPTY_SNAPSHOT);
  const [oemHealth, setOemHealth] = useState<OemBatteryHealth | null>(null);
  const [loadingApps, setLoadingApps] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const rulesRef = useRef(rules);
  rulesRef.current = rules;

  const refreshInstalledApps = useCallback(async (force = false) => {
    if (!TimeLockBridge.isAvailable()) {
      return;
    }
    if (!force && installedApps.length > 0) {
      return;
    }
    setLoadingApps(true);
    try {
      const apps = await TimeLockBridge.fetchInstalledApps(false, true);
      setInstalledApps(apps);
      TimeLockStorage.setCachedInstalledApps(apps);
    } catch {
      // Non-fatal on unsupported platforms/tests
    } finally {
      setLoadingApps(false);
    }
  }, [installedApps.length]);

  const appIconMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const app of installedApps) {
      if (app.iconBase64) {
        map.set(app.packageName, app.iconBase64);
      }
    }
    return map;
  }, [installedApps]);

  const refreshAll = useCallback(async () => {
    if (!TimeLockBridge.isAvailable()) {
      return;
    }
    setRefreshing(true);
    try {
      const [
        hydrated,
        perm,
        snap,
        oem,
        noisy,
        events,
        sessions,
        today,
        weekly,
      ] = await Promise.all([
        TimeLockStorage.hydrateFromNative(),
        TimeLockBridge.getPermissionStatus(),
        TimeLockBridge.getSyncedRules(),
        TimeLockBridge.getOemBatteryHealth(),
        TimeLockBridge.fetchNoisyAppsToday().catch(() => []),
        TimeLockBridge.fetchActivityTimelineToday(150).catch(() => []),
        TimeLockBridge.fetchFocusSessionHistory(30).catch(() => []),
        TimeLockBridge.fetchTodayUsageStats().catch(() => null),
        TimeLockBridge.fetchWeeklyUsageStats(7).catch(() => null),
      ]);

      setRules(hydrated);
      setPermissions(perm);
      setNativeSnapshot(snap);
      setOemHealth(oem);
      setNoisyApps(noisy);
      setTimeline(events);
      setFocusHistory(sessions);

      if (today) {
        setTodayUsage(today);
      }
      if (weekly) {
        setWeeklyUsage(weekly);
      }
    } catch {
      // Keep last known snapshot cleanly
    } finally {
      setRefreshing(false);
    }
  }, []);

  const updateRules = useCallback(
    async (
      updater: (prev: TimeLockRulesBundle) => TimeLockRulesBundle,
    ): Promise<SyncRulesResult> => {
      const next = updater(rulesRef.current);
      // Optimistic synchronous UI state update for zero-lag taps/toggles
      rulesRef.current = next;
      setRules(next);

      const res = await TimeLockStorage.saveAndSyncRules(next);
      if (!res.success && res.strictModeRejected) {
        Alert.alert('Locked by TimeLock Guard', res.reason);
        try {
          const fallback = JSON.parse(
            res.effectiveRulesJson,
          ) as TimeLockRulesBundle;
          rulesRef.current = fallback;
          setRules(fallback);
        } catch {
          const def = createDefaultRulesBundle();
          rulesRef.current = def;
          setRules(def);
        }
      }
      if (TimeLockBridge.isAvailable()) {
        TimeLockBridge.getSyncedRules()
          .then(snap => setNativeSnapshot(snap))
          .catch(() => {});
      }
      return res;
    },
    [],
  );

  const ensureServiceStarted = useCallback(async () => {
    if (!TimeLockBridge.isAvailable()) {
      return;
    }
    const perm = await TimeLockBridge.getPermissionStatus();
    setPermissions(perm);
    if (perm.usageStats && perm.overlay && !perm.monitoringServiceRunning) {
      await TimeLockBridge.startMonitoringService().catch(() => false);
      const updated = await TimeLockBridge.getPermissionStatus();
      setPermissions(updated);
    }
  }, []);

  const startPomodoro = useCallback(
    async (
      focusMinutes: number,
      breakMinutes: number,
      ambientSound: AmbientSoundType,
      activityLabel = 'Study',
      blockNonEssential = true,
    ) => {
      const startedAtEpochMs = Date.now();
      const endsAtEpochMs = startedAtEpochMs + focusMinutes * 60_000;
      const cleanLabel = activityLabel.trim() || 'Study';
      await updateRules(prev => ({
        ...prev,
        pomodoro: {
          active: true,
          focusMinutes,
          breakMinutes,
          isBreak: false,
          startedAtEpochMs,
          endsAtEpochMs,
          ambientSound,
          activityLabel: cleanLabel,
          blockNonEssential,
          blockedPackages: prev.appLimits
            .filter(l => l.enabled)
            .map(l => l.packageName),
        },
      }));
      await ensureServiceStarted();
    },
    [ensureServiceStarted, updateRules],
  );

  const stopPomodoro = useCallback(async () => {
    const current = rulesRef.current.pomodoro;
    if (current.active && !current.isBreak && TimeLockBridge.isAvailable()) {
      const nowMs = Date.now();
      const startMs =
        current.startedAtEpochMs && current.startedAtEpochMs > 0
          ? current.startedAtEpochMs
          : nowMs -
            Math.max(
              0,
              current.focusMinutes * 60_000 - Math.max(0, current.endsAtEpochMs - nowMs),
            );
      const elapsedMs = Math.max(0, nowMs - startMs);
      if (elapsedMs >= 5_000) {
        const elapsedMinutes = Math.max(1, Math.round(elapsedMs / 60_000));
        const modeLabel =
          current.blockNonEssential ?? true
            ? 'Block All Non-Essential'
            : 'Selected Limits';
        await TimeLockBridge.logFocusSession(
          startMs,
          nowMs,
          elapsedMinutes,
          current.activityLabel?.trim() || 'Study',
          false,
          modeLabel,
        ).catch(() => false);
      }
    }

    await updateRules(prev => ({
      ...prev,
      pomodoro: {
        ...prev.pomodoro,
        active: false,
        isBreak: false,
        startedAtEpochMs: 0,
        endsAtEpochMs: 0,
        ambientSound: 'none',
      },
    }));

    if (TimeLockBridge.isAvailable()) {
      TimeLockBridge.fetchFocusSessionHistory(30)
        .then(setFocusHistory)
        .catch(() => {});
    }
  }, [updateRules]);

  const triggerEmergencyBreak = useCallback(async () => {
    if (!TimeLockBridge.isAvailable()) {
      return;
    }
    const res = await TimeLockBridge.triggerEmergencyBreak();
    if (res.granted) {
      Alert.alert(
        'Emergency Break Active',
        'All distractions are paused for 5 minutes.',
      );
      await refreshAll();
    } else {
      Alert.alert('Unavailable', res.reason);
    }
  }, [refreshAll]);

  useEffect(() => {
    refreshAll();
    refreshInstalledApps(false);
    ensureServiceStarted();

    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') {
        refreshAll();
      }
    });

    const nativeSub = TimeLockBridge.subscribe('onRulesSynced', () => {
      TimeLockBridge.getSyncedRules()
        .then(snap => setNativeSnapshot(snap))
        .catch(() => {});
    });

    const permSub = TimeLockBridge.subscribe('onPermissionsUpdated', () => {
      refreshAll();
    });

    const pomoSub = TimeLockBridge.subscribe('onPomodoroStateChanged', () => {
      refreshAll();
    });

    return () => {
      sub.remove();
      nativeSub.remove();
      permSub.remove();
      pomoSub.remove();
    };
  }, [ensureServiceStarted, refreshAll, refreshInstalledApps]);

  const value = useMemo<TimeLockContextValue>(
    () => ({
      rules,
      installedApps,
      appIconMap,
      todayUsage,
      weeklyUsage,
      noisyApps,
      timeline,
      focusHistory,
      permissions,
      nativeSnapshot,
      oemHealth,
      loadingApps,
      refreshing,
      updateRules,
      refreshAll,
      refreshInstalledApps,
      startPomodoro,
      stopPomodoro,
      triggerEmergencyBreak,
      ensureServiceStarted,
    }),
    [
      rules,
      installedApps,
      appIconMap,
      todayUsage,
      weeklyUsage,
      noisyApps,
      timeline,
      focusHistory,
      permissions,
      nativeSnapshot,
      oemHealth,
      loadingApps,
      refreshing,
      updateRules,
      refreshAll,
      refreshInstalledApps,
      startPomodoro,
      stopPomodoro,
      triggerEmergencyBreak,
      ensureServiceStarted,
    ],
  );

  return (
    <TimeLockContext.Provider value={value}>{children}</TimeLockContext.Provider>
  );
};

export function useTimeLock(): TimeLockContextValue {
  const ctx = useContext(TimeLockContext);
  if (!ctx) {
    throw new Error('useTimeLock must be used inside TimeLockProvider');
  }
  return ctx;
}
