import {
  NativeEventEmitter,
  NativeModules,
  Platform,
  type EventSubscription,
} from 'react-native';
import type {
  ActivityTimelineEntry,
  DailyUsageStats,
  EmergencyBreakResult,
  FocusSessionHistoryEntry,
  InstalledApp,
  NativeConstants,
  NativeRulesSnapshot,
  NoisyAppEntry,
  OemBatteryHealth,
  PermissionSettingsType,
  PermissionStatus,
  StrictUnlockResult,
  SyncRulesResult,
  TemporarySessionResult,
  TimeLockNativeEventMap,
  TimeLockRulesBundle,
  UnlockCountSummary,
  WeeklyUsageDay,
} from '../types/timelock';

interface UsageAndStatsNativeSpec {
  getInstalledApps(
    includeSystemApps: boolean,
    includeIcons: boolean,
  ): Promise<InstalledApp[]>;
  getDailyUsageStats(
    startTimeMs: number,
    endTimeMs: number,
  ): Promise<DailyUsageStats>;
  getWeeklyUsageStats(days: number): Promise<WeeklyUsageDay[]>;
  getUsageDayRange(startDateMs: number, daysCount: number): Promise<WeeklyUsageDay[]>;
  getUnlockCountToday(): Promise<UnlockCountSummary>;
  syncRulesToNative(rulesJson: string): Promise<SyncRulesResult>;
  getSyncedRules(): Promise<NativeRulesSnapshot>;
  grantTemporaryAppSession(
    packageName: string,
    durationMinutes: number,
  ): Promise<TemporarySessionResult>;
  triggerEmergencyBreak(): Promise<EmergencyBreakResult>;
  requestStrictModeEmergencyUnlock(
    challengePassed: boolean,
  ): Promise<StrictUnlockResult>;
  getPermissionStatus(): Promise<PermissionStatus>;
  openPermissionSettings(permissionType: PermissionSettingsType): Promise<boolean>;
  startMonitoringService(): Promise<boolean>;
  stopMonitoringService(): Promise<boolean>;
  getNoisyAppsToday(): Promise<NoisyAppEntry[]>;
  getNoisyAppsForDate(dateKey: string): Promise<NoisyAppEntry[]>;
  getActivityTimelineToday(limit: number): Promise<ActivityTimelineEntry[]>;
  getActivityTimelineForDate(
    dateKey: string,
    limit: number,
  ): Promise<ActivityTimelineEntry[]>;
  logFocusSession(
    startedAtMs: number,
    endedAtMs: number,
    durationMinutes: number,
    activityLabel: string,
    completed: boolean,
    focusMode: string,
  ): Promise<boolean>;
  getFocusSessionHistory(days: number): Promise<FocusSessionHistoryEntry[]>;
  getOemBatteryHealth(): Promise<OemBatteryHealth>;
  openOemAutostartSettings(): Promise<boolean>;
  openUnrestrictedBatterySettings(): Promise<boolean>;
  getCurrentWifiSsid(): Promise<string>;
  syncContextTriggers(): Promise<boolean>;
  addListener(eventName: string): void;
  removeListeners(count: number): void;
  getConstants(): NativeConstants;
}

const NativeUsageAndStatsModule = NativeModules.UsageAndStatsModule as
  | UsageAndStatsNativeSpec
  | undefined;

function requireAndroidNativeModule(): UsageAndStatsNativeSpec {
  if (Platform.OS !== 'android') {
    throw new Error('TimeLock native usage and blocker engine supports Android only.');
  }
  if (!NativeUsageAndStatsModule) {
    throw new Error(
      'Native module UsageAndStatsModule is not linked. Ensure TimeLockPackage is registered in MainApplication.',
    );
  }
  return NativeUsageAndStatsModule;
}

const nativeEmitter =
  Platform.OS === 'android' && NativeUsageAndStatsModule
    ? new NativeEventEmitter<TimeLockNativeEventMap>(NativeUsageAndStatsModule)
    : null;

export const TimeLockBridge = {
  isAvailable(): boolean {
    return Platform.OS === 'android' && NativeUsageAndStatsModule != null;
  },

  getNativeConstants(): NativeConstants | null {
    if (!this.isAvailable()) {
      return null;
    }
    return requireAndroidNativeModule().getConstants();
  },

  async fetchInstalledApps(
    includeSystemApps = false,
    includeIcons = true,
  ): Promise<InstalledApp[]> {
    return requireAndroidNativeModule().getInstalledApps(
      includeSystemApps,
      includeIcons,
    );
  },

  async fetchDailyUsageStats(
    startTimeMs: number,
    endTimeMs: number = Date.now(),
  ): Promise<DailyUsageStats> {
    return requireAndroidNativeModule().getDailyUsageStats(startTimeMs, endTimeMs);
  },

  async fetchTodayUsageStats(): Promise<DailyUsageStats> {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    return requireAndroidNativeModule().getDailyUsageStats(
      start.getTime(),
      Date.now(),
    );
  },

  async fetchWeeklyUsageStats(days = 7): Promise<WeeklyUsageDay[]> {
    return requireAndroidNativeModule().getWeeklyUsageStats(days);
  },

  async fetchUnlockCountToday(): Promise<UnlockCountSummary> {
    return requireAndroidNativeModule().getUnlockCountToday();
  },

  async syncRulesToNative(
    bundle: TimeLockRulesBundle,
  ): Promise<SyncRulesResult> {
    return requireAndroidNativeModule().syncRulesToNative(JSON.stringify(bundle));
  },

  async getSyncedRules(): Promise<NativeRulesSnapshot> {
    return requireAndroidNativeModule().getSyncedRules();
  },

  async grantTemporaryAppSession(
    packageName: string,
    durationMinutes: 5 | 10 | 15,
  ): Promise<TemporarySessionResult> {
    return requireAndroidNativeModule().grantTemporaryAppSession(
      packageName,
      durationMinutes,
    );
  },

  async triggerEmergencyBreak(): Promise<EmergencyBreakResult> {
    return requireAndroidNativeModule().triggerEmergencyBreak();
  },

  async requestStrictModeEmergencyUnlock(
    challengePassed: boolean,
  ): Promise<StrictUnlockResult> {
    return requireAndroidNativeModule().requestStrictModeEmergencyUnlock(
      challengePassed,
    );
  },

  async getPermissionStatus(): Promise<PermissionStatus> {
    return requireAndroidNativeModule().getPermissionStatus();
  },

  async openPermissionSettings(
    permissionType: PermissionSettingsType,
  ): Promise<boolean> {
    return requireAndroidNativeModule().openPermissionSettings(permissionType);
  },

  async startMonitoringService(): Promise<boolean> {
    return requireAndroidNativeModule().startMonitoringService();
  },

  async stopMonitoringService(): Promise<boolean> {
    return requireAndroidNativeModule().stopMonitoringService();
  },

  async fetchNoisyAppsToday(): Promise<NoisyAppEntry[]> {
    return requireAndroidNativeModule().getNoisyAppsToday();
  },

  async fetchNoisyAppsForDate(dateKey: string): Promise<NoisyAppEntry[]> {
    return requireAndroidNativeModule().getNoisyAppsForDate(dateKey);
  },

  async fetchActivityTimelineToday(limit = 150): Promise<ActivityTimelineEntry[]> {
    return requireAndroidNativeModule().getActivityTimelineToday(limit);
  },

  async fetchActivityTimelineForDate(
    dateKey: string,
    limit = 150,
  ): Promise<ActivityTimelineEntry[]> {
    return requireAndroidNativeModule().getActivityTimelineForDate(dateKey, limit);
  },

  async fetchUsageDayRange(
    startDateMs: number,
    daysCount: number,
  ): Promise<WeeklyUsageDay[]> {
    return requireAndroidNativeModule().getUsageDayRange(startDateMs, daysCount);
  },

  async logFocusSession(
    startedAtMs: number,
    endedAtMs: number,
    durationMinutes: number,
    activityLabel: string,
    completed: boolean,
    focusMode: string,
  ): Promise<boolean> {
    return requireAndroidNativeModule().logFocusSession(
      startedAtMs,
      endedAtMs,
      durationMinutes,
      activityLabel,
      completed,
      focusMode,
    );
  },

  async fetchFocusSessionHistory(days = 30): Promise<FocusSessionHistoryEntry[]> {
    return requireAndroidNativeModule().getFocusSessionHistory(days);
  },

  async getOemBatteryHealth(): Promise<OemBatteryHealth> {
    return requireAndroidNativeModule().getOemBatteryHealth();
  },

  async openOemAutostartSettings(): Promise<boolean> {
    return requireAndroidNativeModule().openOemAutostartSettings();
  },

  async openUnrestrictedBatterySettings(): Promise<boolean> {
    return requireAndroidNativeModule().openUnrestrictedBatterySettings();
  },

  async getCurrentWifiSsid(): Promise<string> {
    return requireAndroidNativeModule().getCurrentWifiSsid();
  },

  async syncContextTriggers(): Promise<boolean> {
    return requireAndroidNativeModule().syncContextTriggers();
  },

  subscribe<K extends keyof TimeLockNativeEventMap>(
    event: K,
    listener: (...args: TimeLockNativeEventMap[K]) => void,
  ): EventSubscription {
    if (!nativeEmitter) {
      return { remove: () => {} };
    }
    return nativeEmitter.addListener(event, listener);
  },
};
