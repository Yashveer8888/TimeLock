export type AppCategory =
  | 'social'
  | 'video'
  | 'game'
  | 'productivity'
  | 'browser'
  | 'news'
  | 'audio'
  | 'other';

export interface InstalledApp {
  packageName: string;
  appName: string;
  isSystemApp: boolean;
  category: AppCategory | string;
  iconBase64: string;
}

export interface AppUsageEntry {
  packageName: string;
  appName: string;
  totalTimeMs: number;
  sessionCount: number;
  iconBase64: string;
}

export interface AppSessionEvent {
  packageName: string;
  appName: string;
  startTimeMs: number;
  endTimeMs: number;
  durationMs: number;
}

export interface DailyUsageStats {
  startTimeMs: number;
  endTimeMs: number;
  totalScreenTimeMs: number;
  unlockCount: number;
  apps: AppUsageEntry[];
  sessions: AppSessionEvent[];
  unlockTimestamps: number[];
}

export interface WeeklyTopAppSummary {
  packageName: string;
  appName: string;
  totalTimeMs: number;
}

export interface WeeklyUsageDay {
  dateKey: string;
  dayLabel: string;
  dayOfMonth?: string;
  dateStartMs: number;
  totalTimeMs: number;
  unlockCount: number;
  topApps: WeeklyTopAppSummary[];
}

export interface UnlockCountSummary {
  count: number;
  queryEventsCount: number;
  receiverCount: number;
  lastUnlockMs: number;
  dateKey: string;
}

export interface AppLimitRule {
  packageName: string;
  appName: string;
  dailyLimitMinutes: number;
  mindfulFrictionEnabled: boolean;
  enabled: boolean;
}

export interface AppGroupRule {
  id: string;
  name: string;
  packageNames: string[];
  combinedDailyLimitMinutes: number;
  enabled: boolean;
}

export type DayOfWeek = 1 | 2 | 3 | 4 | 5 | 6 | 7; // 1 = Sun ... 7 = Sat (Calendar.DAY_OF_WEEK)

export interface StudyScheduleRule {
  id: string;
  name: string;
  daysOfWeek: DayOfWeek[];
  startHour: number;
  startMinute: number;
  endHour: number;
  endMinute: number;
  mode: 'block_selected' | 'whitelist_only';
  blockedPackages: string[];
  whitelistedPackages: string[];
  enabled: boolean;
}

export interface WhitelistModeConfig {
  enabled: boolean;
  whitelistedPackages: string[];
}

export interface BedtimeConfig {
  enabled: boolean;
  sleepHour: number;
  sleepMinute: number;
  wakeHour: number;
  wakeMinute: number;
  windDownMinutesBeforeSleep: number;
  windUpMinutesAfterWake: number;
  blockedPackages: string[];
}

export interface ContentFilterConfig {
  blockReels: boolean;
  blockShorts: boolean;
  blockSpotlight: boolean;
  reelsLimitMinutes?: number;
  shortsLimitMinutes?: number;
  spotlightLimitMinutes?: number;
  reelsRuleCommitted?: boolean;
  shortsRuleCommitted?: boolean;
  spotlightRuleCommitted?: boolean;
  youtubeStudyOnly: boolean;
  studyKeywords: string[];
  whitelistedChannels: string[];
  browserBlockerEnabled: boolean;
  blockedDomains: string[];
  blockedKeywords: string[];
  scrollRealityCheckMinutes: number;
}

export type StrictChallengeType = 'cooldown_15m' | 'random_phrase' | 'cooldown_and_phrase';

export interface StrictModeConfig {
  enabled: boolean;
  lockUntilEpochMs: number;
  challengeType: StrictChallengeType;
  blockSplitScreen: boolean;
}

export interface GeofenceTriggerConfig {
  id: string;
  label: string;
  latitude: number;
  longitude: number;
  radiusMeters: number;
  scheduleProfileId: string;
  enabled: boolean;
}

export interface WifiTriggerConfig {
  id: string;
  label: string;
  ssid: string;
  scheduleProfileId: string;
  enabled: boolean;
}

export interface ExamCountdownConfig {
  title: string;
  targetEpochMs: number;
}

export interface DailyStudyGoalConfig {
  targetMinutes: number;
}

export type AmbientSoundType = 'none' | 'brown_noise' | 'rain' | 'lofi';

export interface PomodoroState {
  active: boolean;
  focusMinutes: number;
  breakMinutes: number;
  isBreak: boolean;
  startedAtEpochMs?: number;
  endsAtEpochMs: number;
  ambientSound: AmbientSoundType;
  activityLabel?: string;
  blockNonEssential?: boolean;
  blockedPackages: string[];
}

export interface TimeLockRulesBundle {
  appLimits: AppLimitRule[];
  appGroups: AppGroupRule[];
  schedules: StudyScheduleRule[];
  whitelist: WhitelistModeConfig;
  bedtime: BedtimeConfig;
  contentFilter: ContentFilterConfig;
  strictMode: StrictModeConfig;
  geofences: GeofenceTriggerConfig[];
  wifiTriggers: WifiTriggerConfig[];
  examCountdown: ExamCountdownConfig;
  dailyGoal: DailyStudyGoalConfig;
  pomodoro: PomodoroState;
}

export interface SyncRulesResult {
  success: boolean;
  strictModeRejected: boolean;
  reason: string;
  syncedAtMs: number;
  effectiveRulesJson: string;
}

export interface NativeRulesSnapshot {
  rulesJson: string;
  lastSyncedAtMs: number;
  strictModeLocked: boolean;
  strictLockUntilMs: number;
  emergencyBreakActive: boolean;
  emergencyBreakUntilMs: number;
  remainingEmergencyBreaksToday: number;
  activeContextProfileId: string;
  activeContextReason: string;
  studyMinutesToday: number;
  studyStreakDays: number;
  timeTamperActive: boolean;
  reelsUsedSeconds?: number;
  shortsUsedSeconds?: number;
  spotlightUsedSeconds?: number;
  sundayEditWindowOpen?: boolean;
  uninstallGuardArmed?: boolean;
  bedtimeConfigured?: boolean;
  bedtimeTimesConfigured?: boolean;
  reelsConfigured?: boolean;
  shortsConfigured?: boolean;
  spotlightConfigured?: boolean;
  goalConfigured?: boolean;
}

export interface TemporarySessionResult {
  granted: boolean;
  packageName: string;
  expiresAtMs: number;
}

export interface EmergencyBreakResult {
  granted: boolean;
  expiresAtMs: number;
  remainingToday: number;
  reason: string;
}

export interface StrictUnlockResult {
  unlocked: boolean;
  cooldownUntilMs: number;
  reason: string;
}

export interface PermissionStatus {
  usageStats: boolean;
  overlay: boolean;
  accessibility: boolean;
  notificationListener: boolean;
  deviceAdmin: boolean;
  batteryOptimizationIgnored: boolean;
  postNotifications: boolean;
  fineLocation: boolean;
  backgroundLocation: boolean;
  monitoringServiceRunning: boolean;
  manufacturer: string;
}

export type PermissionSettingsType =
  | 'usage_stats'
  | 'overlay'
  | 'accessibility'
  | 'notification_listener'
  | 'device_admin'
  | 'battery_optimization'
  | 'app_details';

export interface NativeConstants {
  manufacturer: string;
  model: string;
  sdkInt: number;
  packageName: string;
  rulesUpdatedAction: string;
}

export interface NoisyAppEntry {
  packageName: string;
  appName: string;
  count: number;
  lastPostedMs: number;
  iconBase64: string;
}

export type TimelineEventType =
  | 'UNLOCK'
  | 'BLOCKED'
  | 'MINDFUL_SESSION'
  | 'EMERGENCY_BREAK'
  | 'STUDY_BLOCK'
  | 'POMODORO_FOCUS'
  | 'CONTEXT_TRIGGER'
  | 'TAMPER_DETECTED'
  | 'BOOT_RESTART'
  | 'STRICT_GUARD';

export interface ActivityTimelineEntry {
  id: number;
  dateKey: string;
  timestampMs: number;
  eventType: TimelineEventType | string;
  packageName: string;
  title: string;
  detail: string;
  durationMs: number;
}

export interface OemBatteryHealth {
  manufacturer: string;
  brandDisplayName: string;
  isAggressiveOem: boolean;
  batteryOptimizationIgnored: boolean;
  autostartAvailable: boolean;
  recommendedSteps: string[];
}

export interface FocusSessionHistoryEntry {
  id: number;
  dateKey: string;
  startedAtMs: number;
  endedAtMs: number;
  durationMinutes: number;
  activityLabel: string;
  completed: boolean;
  focusMode: string;
}

export type TimeLockNativeEventMap = {
  onRulesSynced: [{ syncedAtMs: number }];
  onAppBlocked: [{ packageName: string; reason: string; timestampMs: number }];
  onScrollWarningTriggered: [{ packageName: string; continuousMinutes: number }];
  onPomodoroStateChanged: [{ active: boolean; isBreak: boolean; endsAtEpochMs: number }];
  onPermissionsUpdated: [{ deviceAdmin: boolean }];
};
