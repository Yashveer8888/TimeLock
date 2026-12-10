import { TimeLockStorage, createDefaultRulesBundle } from '../src/storage/mmkv';

describe('TimeLockStorage', () => {
  it('creates valid default rules bundle and persists updates to MMKV', async () => {
    const defaults = createDefaultRulesBundle();
    expect(defaults.contentFilter.blockReels).toBe(true);
    expect(defaults.contentFilter.blockShorts).toBe(true);
    expect(defaults.contentFilter.browserBlockerEnabled).toBe(false);
    expect(defaults.contentFilter.scrollRealityCheckMinutes).toBe(0);

    const updated = {
      ...defaults,
      appLimits: [
        {
          packageName: 'com.instagram.android',
          appName: 'Instagram',
          dailyLimitMinutes: 30,
          mindfulFrictionEnabled: true,
          enabled: true,
        },
      ],
      examCountdown: {
        title: 'GATE CS 2027',
        targetEpochMs: Date.now() + 86_400_000 * 30,
      },
    };

    const syncRes = await TimeLockStorage.saveAndSyncRules(updated);
    expect(syncRes.success).toBe(true);

    const loaded = TimeLockStorage.getRulesBundle();
    expect(loaded.appLimits).toHaveLength(1);
    expect(loaded.appLimits[0].dailyLimitMinutes).toBe(30);
    expect(loaded.examCountdown.title).toBe('GATE CS 2027');
  });
});
