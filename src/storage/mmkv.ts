import { createMMKV, type MMKV } from 'react-native-mmkv';
import { TimeLockBridge } from '../native/TimeLockBridge';
import type {
  InstalledApp,
  SyncRulesResult,
  TimeLockRulesBundle,
} from '../types/timelock';

export const mmkvStorage: MMKV = createMMKV({
  id: 'timelock-storage',
});

const STORAGE_KEYS = {
  RULES_BUNDLE: 'timelock.rules_bundle.v1',
  INSTALLED_APPS_CACHE: 'timelock.installed_apps_cache.v1',
  LAST_NATIVE_SYNC_MS: 'timelock.last_native_sync_ms.v1',
  ONBOARDING_COMPLETED: 'timelock.onboarding_completed.v1',
  CLEAN_TRIGGER_MIGRATION_V1: 'timelock.migration.clean_triggers.v1',
} as const;

export const DEFAULT_WHITELISTED_PACKAGES: string[] = [
  'com.google.android.dialer',
  'com.android.dialer',
  'com.google.android.apps.messaging',
  'com.android.mms',
  'com.google.android.calculator',
  'com.android.calculator2',
  'com.google.android.keep',
  'com.google.android.apps.docs',
  'com.adobe.reader',
];

export const DEFAULT_BLOCKED_DOMAINS: string[] = [
  'instagram.com',
  'tiktok.com',
  'facebook.com',
  'reddit.com',
  'x.com',
  'twitter.com',
  'youtube.com/shorts',
  'twitch.tv',
];

export const DEFAULT_STUDY_KEYWORDS: string[] = [
  'lecture',
  'tutorial',
  'course',
  'math',
  'physics',
  'chemistry',
  'coding',
  'programming',
  'algorithm',
  'engineering',
  'science',
  'exam',
  'revision',
  'ncert',
  'gate',
  'jee',
  'neet',
  'upsc',
];

export function createDefaultRulesBundle(): TimeLockRulesBundle {
  return {
    appLimits: [],
    appGroups: [],
    schedules: [],
    whitelist: {
      enabled: false,
      whitelistedPackages: [...DEFAULT_WHITELISTED_PACKAGES],
    },
    bedtime: {
      enabled: false,
      sleepHour: 23,
      sleepMinute: 0,
      wakeHour: 7,
      wakeMinute: 0,
      windDownMinutesBeforeSleep: 60,
      windUpMinutesAfterWake: 30,
      blockedPackages: [],
    },
    contentFilter: {
      blockReels: true,
      blockShorts: true,
      blockSpotlight: true,
      reelsLimitMinutes: 0,
      shortsLimitMinutes: 0,
      spotlightLimitMinutes: 0,
      youtubeStudyOnly: false,
      studyKeywords: [...DEFAULT_STUDY_KEYWORDS],
      whitelistedChannels: [],
      browserBlockerEnabled: false,
      blockedDomains: [...DEFAULT_BLOCKED_DOMAINS],
      blockedKeywords: ['casino', 'betting', 'nsfw', 'porn'],
      scrollRealityCheckMinutes: 0,
    },
    strictMode: {
      enabled: false,
      lockUntilEpochMs: 0,
      challengeType: 'cooldown_and_phrase',
      blockSplitScreen: true,
    },
    geofences: [],
    wifiTriggers: [],
    examCountdown: {
      title: '',
      targetEpochMs: 0,
    },
    dailyGoal: {
      targetMinutes: 240,
    },
    pomodoro: {
      active: false,
      focusMinutes: 25,
      breakMinutes: 5,
      isBreak: false,
      startedAtEpochMs: 0,
      endsAtEpochMs: 0,
      ambientSound: 'none',
      activityLabel: 'Study',
      blockNonEssential: true,
      blockedPackages: [],
    },
  };
}

function readJson<T>(key: string): T | null {
  const raw = mmkvStorage.getString(key);
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function writeJson<T>(key: string, value: T): void {
  mmkvStorage.set(key, JSON.stringify(value));
}

function migrateCleanTriggerDefaultsOnce(
  bundle: TimeLockRulesBundle,
  persistIfChanged: boolean,
): TimeLockRulesBundle {
  if (mmkvStorage.getBoolean(STORAGE_KEYS.CLEAN_TRIGGER_MIGRATION_V1)) {
    return bundle;
  }
  mmkvStorage.set(STORAGE_KEYS.CLEAN_TRIGGER_MIGRATION_V1, true);
  if (
    !bundle.contentFilter.browserBlockerEnabled &&
    bundle.contentFilter.scrollRealityCheckMinutes === 0
  ) {
    return bundle;
  }
  const migrated: TimeLockRulesBundle = {
    ...bundle,
    contentFilter: {
      ...bundle.contentFilter,
      browserBlockerEnabled: false,
      scrollRealityCheckMinutes: 0,
    },
  };
  if (persistIfChanged) {
    writeJson(STORAGE_KEYS.RULES_BUNDLE, migrated);
  }
  return migrated;
}

export const TimeLockStorage = {
  getRulesBundle(): TimeLockRulesBundle {
    const saved = readJson<Partial<TimeLockRulesBundle>>(STORAGE_KEYS.RULES_BUNDLE);
    const defaults = createDefaultRulesBundle();
    if (!saved) {
      return migrateCleanTriggerDefaultsOnce(defaults, false);
    }
    const merged: TimeLockRulesBundle = {
      ...defaults,
      ...saved,
      whitelist: { ...defaults.whitelist, ...saved.whitelist },
      bedtime: { ...defaults.bedtime, ...saved.bedtime },
      contentFilter: { ...defaults.contentFilter, ...saved.contentFilter },
      strictMode: { ...defaults.strictMode, ...saved.strictMode },
      examCountdown: { ...defaults.examCountdown, ...saved.examCountdown },
      dailyGoal: { ...defaults.dailyGoal, ...saved.dailyGoal },
      pomodoro: { ...defaults.pomodoro, ...saved.pomodoro },
    };
    return migrateCleanTriggerDefaultsOnce(merged, true);
  },

  async saveAndSyncRules(
    nextBundle: TimeLockRulesBundle,
  ): Promise<SyncRulesResult> {
    if (!TimeLockBridge.isAvailable()) {
      writeJson(STORAGE_KEYS.RULES_BUNDLE, nextBundle);
      return {
        success: true,
        strictModeRejected: false,
        reason: 'Saved locally (native bridge unavailable)',
        syncedAtMs: Date.now(),
        effectiveRulesJson: JSON.stringify(nextBundle),
      };
    }

    const syncResult = await TimeLockBridge.syncRulesToNative(nextBundle);
    if (syncResult.success) {
      writeJson(STORAGE_KEYS.RULES_BUNDLE, nextBundle);
      mmkvStorage.set(STORAGE_KEYS.LAST_NATIVE_SYNC_MS, syncResult.syncedAtMs);
    } else if (syncResult.strictModeRejected && syncResult.effectiveRulesJson) {
      // Reconcile MMKV back to the locked native ruleset if Strict Mode rejected a relaxation
      try {
        const effective = JSON.parse(
          syncResult.effectiveRulesJson,
        ) as TimeLockRulesBundle;
        writeJson(STORAGE_KEYS.RULES_BUNDLE, effective);
      } catch {
        // Keep existing MMKV snapshot if parsing fails
      }
    }
    return syncResult;
  },

  async hydrateFromNative(): Promise<TimeLockRulesBundle> {
    const localBundle = this.getRulesBundle();
    if (!TimeLockBridge.isAvailable()) {
      return localBundle;
    }
    const nativeSnapshot = await TimeLockBridge.getSyncedRules();
    if (nativeSnapshot.lastSyncedAtMs > 0 && nativeSnapshot.rulesJson) {
      try {
        const parsed = JSON.parse(nativeSnapshot.rulesJson) as TimeLockRulesBundle;
        const migrated = migrateCleanTriggerDefaultsOnce(parsed, true);
        writeJson(STORAGE_KEYS.RULES_BUNDLE, migrated);
        mmkvStorage.set(
          STORAGE_KEYS.LAST_NATIVE_SYNC_MS,
          nativeSnapshot.lastSyncedAtMs,
        );
        return migrated;
      } catch {
        return localBundle;
      }
    }
    // First run: push local default bundle into SharedPreferences
    await this.saveAndSyncRules(localBundle);
    return localBundle;
  },

  getCachedInstalledApps(): InstalledApp[] {
    return readJson<InstalledApp[]>(STORAGE_KEYS.INSTALLED_APPS_CACHE) ?? [];
  },

  setCachedInstalledApps(apps: InstalledApp[]): void {
    writeJson(STORAGE_KEYS.INSTALLED_APPS_CACHE, apps);
  },

  isOnboardingCompleted(): boolean {
    return mmkvStorage.getBoolean(STORAGE_KEYS.ONBOARDING_COMPLETED) ?? false;
  },

  setOnboardingCompleted(completed: boolean): void {
    mmkvStorage.set(STORAGE_KEYS.ONBOARDING_COMPLETED, completed);
  },

  getLastNativeSyncMs(): number {
    return mmkvStorage.getNumber(STORAGE_KEYS.LAST_NATIVE_SYNC_MS) ?? 0;
  },

  clearNonStrictCaches(): void {
    mmkvStorage.remove(STORAGE_KEYS.INSTALLED_APPS_CACHE);
  },
};
