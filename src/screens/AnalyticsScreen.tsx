import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Dimensions,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { AppSharePieChart } from '../components/charts/AppSharePieChart';
import { WeeklyBarChart } from '../components/charts/WeeklyBarChart';
import { AppIcon } from '../components/common/AppIcon';
import { GlassCard } from '../components/common/GlassCard';
import { PrimaryButton } from '../components/common/PrimaryButton';
import { useTimeLock } from '../context/TimeLockContext';
import { TimeLockBridge } from '../native/TimeLockBridge';
import { COLORS, RADII, SPACING } from '../theme/colors';
import type {
  ActivityTimelineEntry,
  DailyUsageStats,
  NoisyAppEntry,
  WeeklyUsageDay,
} from '../types/timelock';
import {
  formatDateHeader,
  formatDurationMs,
  formatTimestampClock,
  toLocalDateKey,
} from '../utils/formatters';

type AnalyticsPeriod = 'day' | 'week' | 'month';

interface CombinedTimelineRow {
  key: string;
  timestampMs: number;
  title: string;
  detail: string;
  badge: string;
  badgeColor: string;
}

function startOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function addDays(date: Date, delta: number): Date {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate() + delta);
  return next;
}

const EMPTY_NOISY_LIST: NoisyAppEntry[] = [];
const EMPTY_TIMELINE_LIST: ActivityTimelineEntry[] = [];

export const AnalyticsScreen: React.FC = React.memo(() => {
  const {
    todayUsage,
    weeklyUsage,
    noisyApps,
    timeline,
    focusHistory,
    appIconMap,
    permissions,
    refreshing,
    refreshAll,
  } = useTimeLock();

  const chartWidth = useMemo(
    () => Math.max(260, Dimensions.get('window').width - 72),
    [],
  );

  const [period, setPeriod] = useState<AnalyticsPeriod>('day');
  const [selectedDay, setSelectedDay] = useState<Date>(() =>
    startOfLocalDay(new Date()),
  );
  const [rangeAnchorDay, setRangeAnchorDay] = useState<Date>(() =>
    startOfLocalDay(new Date()),
  );
  const [monthAnchor, setMonthAnchor] = useState<Date>(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });

  const [loadingPeriodData, setLoadingPeriodData] = useState(false);
  const [customDayUsage, setCustomDayUsage] = useState<DailyUsageStats | null>(
    null,
  );
  const [customDayNoisy, setCustomDayNoisy] = useState<NoisyAppEntry[] | null>(
    null,
  );
  const [customDayTimeline, setCustomDayTimeline] = useState<
    ActivityTimelineEntry[] | null
  >(null);
  const [rangeDays, setRangeDays] = useState<WeeklyUsageDay[]>(weeklyUsage);
  const [highlightedDateKey, setHighlightedDateKey] = useState<string>(() =>
    toLocalDateKey(new Date()),
  );
  const [timelineFilter, setTimelineFilter] = useState<'all' | 'blocks' | 'apps'>(
    'all',
  );

  const todayMidnight = useMemo(() => startOfLocalDay(new Date()), []);
  const todayDateKey = useMemo(() => toLocalDateKey(todayMidnight), [todayMidnight]);
  const selectedDateKey = useMemo(() => toLocalDateKey(selectedDay), [selectedDay]);
  const isViewingToday = selectedDateKey === todayDateKey;

  const isCurrentWeekWindow =
    toLocalDateKey(rangeAnchorDay) === todayDateKey;
  const isCurrentMonth =
    monthAnchor.getFullYear() === todayMidnight.getFullYear() &&
    monthAnchor.getMonth() === todayMidnight.getMonth();

  const loadDayDetails = useCallback(async () => {
    if (isViewingToday) {
      setCustomDayUsage(null);
      setCustomDayNoisy(null);
      setCustomDayTimeline(null);
      return;
    }
    if (!TimeLockBridge.isAvailable()) {
      return;
    }
    setLoadingPeriodData(true);
    try {
      const dayStartMs = selectedDay.getTime();
      const dayEndMs = addDays(selectedDay, 1).getTime() - 1;
      const dateKey = toLocalDateKey(selectedDay);
      const [usageRes, noisyRes, timelineRes] = await Promise.all([
        permissions.usageStats
          ? TimeLockBridge.fetchDailyUsageStats(dayStartMs, dayEndMs)
          : Promise.resolve(null),
        TimeLockBridge.fetchNoisyAppsForDate(dateKey).catch(() => []),
        TimeLockBridge.fetchActivityTimelineForDate(dateKey, 150).catch(() => []),
      ]);
      setCustomDayUsage(usageRes);
      setCustomDayNoisy(noisyRes);
      setCustomDayTimeline(timelineRes);
    } finally {
      setLoadingPeriodData(false);
    }
  }, [isViewingToday, permissions.usageStats, selectedDay]);

  const loadRangeData = useCallback(async () => {
    if (!TimeLockBridge.isAvailable() || !permissions.usageStats) {
      return;
    }
    if (period === 'week') {
      if (isCurrentWeekWindow && weeklyUsage.length > 0) {
        setRangeDays(weeklyUsage);
        return;
      }
      setLoadingPeriodData(true);
      try {
        const startMs = addDays(rangeAnchorDay, -6).getTime();
        const days = await TimeLockBridge.fetchUsageDayRange(startMs, 7);
        setRangeDays(days);
        if (days.length > 0) {
          setHighlightedDateKey(days[days.length - 1].dateKey);
        }
      } finally {
        setLoadingPeriodData(false);
      }
    } else if (period === 'month') {
      setLoadingPeriodData(true);
      try {
        const year = monthAnchor.getFullYear();
        const month = monthAnchor.getMonth();
        const monthStart = new Date(year, month, 1);
        const daysInMonth = isCurrentMonth
          ? todayMidnight.getDate()
          : new Date(year, month + 1, 0).getDate();
        const days = await TimeLockBridge.fetchUsageDayRange(
          monthStart.getTime(),
          Math.max(1, daysInMonth),
        );
        setRangeDays(days);
        if (days.length > 0) {
          setHighlightedDateKey(days[days.length - 1].dateKey);
        }
      } finally {
        setLoadingPeriodData(false);
      }
    }
  }, [
    isCurrentMonth,
    isCurrentWeekWindow,
    monthAnchor,
    period,
    permissions.usageStats,
    rangeAnchorDay,
    todayMidnight,
    weeklyUsage,
  ]);

  useEffect(() => {
    if (period === 'day') {
      loadDayDetails();
    } else {
      loadRangeData();
    }
  }, [loadDayDetails, loadRangeData, period]);

  const activeDayUsage = useMemo<DailyUsageStats>(
    () =>
      isViewingToday
        ? todayUsage
        : customDayUsage ?? {
            startTimeMs: selectedDay.getTime(),
            endTimeMs: addDays(selectedDay, 1).getTime() - 1,
            totalScreenTimeMs: 0,
            unlockCount: 0,
            apps: [],
            sessions: [],
            unlockTimestamps: [],
          },
    [customDayUsage, isViewingToday, selectedDay, todayUsage],
  );
  const activeDayNoisy = useMemo(
    () => (isViewingToday ? noisyApps : customDayNoisy ?? EMPTY_NOISY_LIST),
    [customDayNoisy, isViewingToday, noisyApps],
  );
  const activeDayTimeline = useMemo(
    () =>
      isViewingToday ? timeline : customDayTimeline ?? EMPTY_TIMELINE_LIST,
    [customDayTimeline, isViewingToday, timeline],
  );

  const totalNotificationsForDay = useMemo(
    () => activeDayNoisy.reduce((sum, item) => sum + item.count, 0),
    [activeDayNoisy],
  );

  const rangeDateKeys = useMemo(
    () => new Set(rangeDays.map(d => d.dateKey)),
    [rangeDays],
  );

  const rangeAggregate = useMemo(() => {
    const totalScreenTimeMs = rangeDays.reduce((s, d) => s + d.totalTimeMs, 0);
    const totalUnlocks = rangeDays.reduce((s, d) => s + d.unlockCount, 0);
    const activeDaysCount = rangeDays.filter(d => d.totalTimeMs > 0).length;
    const avgScreenTimeMs =
      activeDaysCount > 0
        ? Math.round(totalScreenTimeMs / activeDaysCount)
        : 0;
    const appTotals = new Map<string, { packageName: string; appName: string; totalTimeMs: number }>();
    for (const day of rangeDays) {
      for (const app of day.topApps) {
        const existing = appTotals.get(app.packageName);
        if (existing) {
          existing.totalTimeMs += app.totalTimeMs;
        } else {
          appTotals.set(app.packageName, { ...app });
        }
      }
    }
    const topApps = [...appTotals.values()].sort(
      (a, b) => b.totalTimeMs - a.totalTimeMs,
    );
    return {
      totalScreenTimeMs,
      totalUnlocks,
      avgScreenTimeMs,
      topApps,
    };
  }, [rangeDays]);

  const visibleFocusSessions = useMemo(() => {
    if (period === 'day') {
      return focusHistory.filter(f => f.dateKey === selectedDateKey);
    }
    if (rangeDateKeys.size === 0) {
      return focusHistory.slice(0, 15);
    }
    return focusHistory.filter(f => rangeDateKeys.has(f.dateKey));
  }, [focusHistory, period, rangeDateKeys, selectedDateKey]);

  const highlightedRangeDay = useMemo(
    () =>
      rangeDays.find(d => d.dateKey === highlightedDateKey) ??
      rangeDays[rangeDays.length - 1] ??
      null,
    [highlightedDateKey, rangeDays],
  );

  const inspectDateKeyInDayMode = (dateKey: string) => {
    const parts = dateKey.split('-').map(Number);
    if (parts.length === 3 && parts.every(n => !Number.isNaN(n))) {
      setSelectedDay(new Date(parts[0], parts[1] - 1, parts[2]));
      setPeriod('day');
    }
  };

  const navigatePrev = () => {
    if (period === 'day') {
      setSelectedDay(prev => addDays(prev, -1));
    } else if (period === 'week') {
      setRangeAnchorDay(prev => addDays(prev, -7));
    } else {
      setMonthAnchor(
        prev => new Date(prev.getFullYear(), prev.getMonth() - 1, 1),
      );
    }
  };

  const navigateNext = () => {
    if (period === 'day') {
      if (isViewingToday) {
        return;
      }
      const next = addDays(selectedDay, 1);
      setSelectedDay(next > todayMidnight ? todayMidnight : next);
    } else if (period === 'week') {
      if (isCurrentWeekWindow) {
        return;
      }
      const next = addDays(rangeAnchorDay, 7);
      setRangeAnchorDay(next > todayMidnight ? todayMidnight : next);
    } else {
      if (isCurrentMonth) {
        return;
      }
      setMonthAnchor(
        prev => new Date(prev.getFullYear(), prev.getMonth() + 1, 1),
      );
    }
  };

  const periodNavigatorLabel = useMemo(() => {
    if (period === 'day') {
      return formatDateHeader(selectedDay);
    }
    if (period === 'week') {
      const start = addDays(rangeAnchorDay, -6);
      const sLabel = start.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
      });
      const eLabel = rangeAnchorDay.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
      });
      return `${sLabel} – ${eLabel}`;
    }
    return monthAnchor.toLocaleDateString('en-US', {
      month: 'long',
      year: 'numeric',
    });
  }, [monthAnchor, period, rangeAnchorDay, selectedDay]);

  const combinedTimeline = useMemo<CombinedTimelineRow[]>(() => {
    const dbRows: CombinedTimelineRow[] = activeDayTimeline.map(item => {
      let badgeColor: string = COLORS.primary;
      if (item.eventType === 'BLOCKED' || item.eventType === 'TAMPER_DETECTED') {
        badgeColor = COLORS.danger;
      } else if (item.eventType === 'UNLOCK') {
        badgeColor = COLORS.info;
      } else if (item.eventType === 'EMERGENCY_BREAK') {
        badgeColor = COLORS.warning;
      }
      return {
        key: `db_${item.id}`,
        timestampMs: item.timestampMs,
        title: item.title,
        detail: item.detail,
        badge: item.eventType.replace('_', ' '),
        badgeColor,
      };
    });

    const sessionRows: CombinedTimelineRow[] = activeDayUsage.sessions
      .slice(-40)
      .map((s, idx) => ({
        key: `sess_${s.packageName}_${s.startTimeMs}_${idx}`,
        timestampMs: s.startTimeMs,
        title: s.appName,
        detail: `Foreground session • ${formatDurationMs(s.durationMs)}`,
        badge: 'SESSION',
        badgeColor: COLORS.textSecondary,
      }));

    const merged = [...dbRows, ...sessionRows].sort(
      (a, b) => b.timestampMs - a.timestampMs,
    );

    if (timelineFilter === 'blocks') {
      return merged.filter(
        r => r.badge !== 'SESSION' && r.badge !== 'UNLOCK',
      );
    }
    if (timelineFilter === 'apps') {
      return merged.filter(r => r.badge === 'SESSION');
    }
    return merged.slice(0, 60);
  }, [activeDayTimeline, activeDayUsage.sessions, timelineFilter]);

  const handleRefresh = async () => {
    await refreshAll();
    if (period === 'day') {
      await loadDayDetails();
    } else {
      await loadRangeData();
    }
  };

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={handleRefresh}
          tintColor={COLORS.primary}
        />
      }>
      {/* Period Switcher: Day | Week | Month */}
      <View style={styles.periodBar}>
        {(['day', 'week', 'month'] as const).map(tab => (
          <Pressable
            key={tab}
            onPress={() => setPeriod(tab)}
            style={[
              styles.periodTab,
              period === tab && styles.periodTabActive,
            ]}>
            <Text
              style={[
                styles.periodTabText,
                period === tab && styles.periodTabTextActive,
              ]}>
              {tab === 'day' ? 'Day' : tab === 'week' ? 'Week' : 'Month'}
            </Text>
          </Pressable>
        ))}
      </View>

      {!permissions.usageStats && (
        <GlassCard variant="danger">
          <View style={styles.rowBetween}>
            <View style={styles.flexOne}>
              <Text style={styles.kicker}>PERMISSION REQUIRED</Text>
              <Text style={styles.cardTitle}>Usage Access Needed</Text>
              <Text style={styles.mutedSmall}>
                Grant Usage Access so TimeLock can read your daily, weekly, and
                monthly app screen time accurately.
              </Text>
            </View>
            <PrimaryButton
              label="Grant"
              compact
              onPress={async () => {
                await TimeLockBridge.openPermissionSettings('usage_stats');
                await refreshAll();
              }}
            />
          </View>
        </GlassCard>
      )}

      {/* Date / Period Navigator */}
      <GlassCard style={styles.navCard}>
        <View style={styles.navRow}>
          <Pressable onPress={navigatePrev} style={styles.navBtn}>
            <Text style={styles.navBtnText}>‹ Prev</Text>
          </Pressable>
          <View style={styles.navCenter}>
            <Text style={styles.navTitle}>{periodNavigatorLabel}</Text>
            {loadingPeriodData && (
              <ActivityIndicator size="small" color={COLORS.primary} />
            )}
          </View>
          <Pressable
            onPress={navigateNext}
            disabled={
              (period === 'day' && isViewingToday) ||
              (period === 'week' && isCurrentWeekWindow) ||
              (period === 'month' && isCurrentMonth)
            }
            style={[
              styles.navBtn,
              ((period === 'day' && isViewingToday) ||
                (period === 'week' && isCurrentWeekWindow) ||
                (period === 'month' && isCurrentMonth)) &&
                styles.navBtnDisabled,
            ]}>
            <Text style={styles.navBtnText}>Next ›</Text>
          </Pressable>
        </View>
      </GlassCard>

      {period === 'day' ? (
        <>
          {/* Day KPI Cards */}
          <View style={styles.kpiRow}>
            <GlassCard style={styles.kpiCard}>
              <Text style={styles.kpiLabel}>Screen Time</Text>
              <Text style={styles.kpiValue}>
                {formatDurationMs(activeDayUsage.totalScreenTimeMs)}
              </Text>
            </GlassCard>
            <GlassCard style={styles.kpiCard}>
              <Text style={styles.kpiLabel}>Unlocks</Text>
              <Text style={styles.kpiValue}>{activeDayUsage.unlockCount}</Text>
            </GlassCard>
            <GlassCard style={styles.kpiCard}>
              <Text style={styles.kpiLabel}>Alerts</Text>
              <Text style={styles.kpiValue}>{totalNotificationsForDay}</Text>
            </GlassCard>
          </View>

          {/* Day App Share Donut Chart */}
          <GlassCard>
            <Text style={styles.kicker}>USAGE BREAKDOWN</Text>
            <Text style={styles.cardTitle}>
              Top Apps • {formatDateHeader(selectedDay)}
            </Text>
            <View style={styles.chartGap}>
              <AppSharePieChart
                apps={activeDayUsage.apps}
                totalMs={activeDayUsage.totalScreenTimeMs}
                centerLabel={isViewingToday ? 'Today' : selectedDateKey.slice(5)}
              />
            </View>

            <View style={styles.appRows}>
              {activeDayUsage.apps.slice(0, 8).map(app => {
                const pct =
                  activeDayUsage.totalScreenTimeMs > 0
                    ? Math.round(
                        (app.totalTimeMs / activeDayUsage.totalScreenTimeMs) * 100,
                      )
                    : 0;
                return (
                  <View key={app.packageName} style={styles.appRow}>
                    <AppIcon
                      iconBase64={
                        app.iconBase64 || appIconMap.get(app.packageName)
                      }
                      appName={app.appName}
                      size={34}
                    />
                    <View style={styles.appCol}>
                      <View style={styles.rowBetween}>
                        <Text style={styles.appName} numberOfLines={1}>
                          {app.appName}
                        </Text>
                        <Text style={styles.appDuration}>
                          {formatDurationMs(app.totalTimeMs)} ({pct}%)
                        </Text>
                      </View>
                      <View style={styles.barTrack}>
                        <View
                          style={[
                            styles.barFill,
                            { width: `${Math.max(4, pct)}%` },
                          ]}
                        />
                      </View>
                    </View>
                  </View>
                );
              })}
            </View>
          </GlassCard>

          {/* Day Focus History */}
          <GlassCard>
            <Text style={styles.kicker}>STUDY & WORK LOG</Text>
            <Text style={styles.cardTitle}>Focus Sessions This Day</Text>
            {visibleFocusSessions.length === 0 ? (
              <Text style={styles.emptyText}>
                No Deep Work sessions logged on {selectedDateKey}.
              </Text>
            ) : (
              <View style={styles.focusList}>
                {visibleFocusSessions.map(item => (
                  <View key={item.id} style={styles.noisyRow}>
                    <View style={styles.flexOne}>
                      <Text style={styles.appName}>{item.activityLabel}</Text>
                      <Text style={styles.mutedSmall}>
                        {formatTimestampClock(item.startedAtMs)} –{' '}
                        {formatTimestampClock(item.endedAtMs)} • {item.focusMode}
                      </Text>
                    </View>
                    <View style={styles.countBadge}>
                      <Text style={styles.countBadgeText}>
                        {item.durationMinutes}m
                      </Text>
                    </View>
                  </View>
                ))}
              </View>
            )}
          </GlassCard>

          {/* Pinpoint Noisy Apps */}
          <GlassCard>
            <View style={styles.rowBetween}>
              <View style={styles.flexOne}>
                <Text style={styles.kicker}>PINPOINT NOISY APPS</Text>
                <Text style={styles.cardTitle}>Notification Culprits</Text>
              </View>
              {!permissions.notificationListener && (
                <PrimaryButton
                  label="Grant Access"
                  compact
                  onPress={() =>
                    TimeLockBridge.openPermissionSettings('notification_listener')
                  }
                />
              )}
            </View>

            {activeDayNoisy.length === 0 ? (
              <Text style={styles.emptyText}>
                {permissions.notificationListener
                  ? `No distracting notifications logged on ${selectedDateKey}.`
                  : 'Enable Notification Access to track which apps interrupt you most.'}
              </Text>
            ) : (
              <View style={styles.noisyList}>
                {activeDayNoisy.slice(0, 8).map((item, idx) => (
                  <View key={item.packageName} style={styles.noisyRow}>
                    <AppIcon
                      iconBase64={
                        item.iconBase64 || appIconMap.get(item.packageName)
                      }
                      appName={item.appName}
                      size={32}
                    />
                    <View style={styles.flexOne}>
                      <Text style={styles.appName} numberOfLines={1}>
                        {item.appName}
                      </Text>
                      <Text style={styles.mutedSmall}>
                        Last ping {formatTimestampClock(item.lastPostedMs)}
                      </Text>
                    </View>
                    <View
                      style={[
                        styles.countBadge,
                        idx === 0 && styles.countBadgeTop,
                      ]}>
                      <Text
                        style={[
                          styles.countBadgeText,
                          idx === 0 && styles.countBadgeTextTop,
                        ]}>
                        {item.count} alerts
                      </Text>
                    </View>
                  </View>
                ))}
              </View>
            )}
          </GlassCard>

          {/* Daily Activity & Unlock Timeline */}
          <GlassCard>
            <Text style={styles.kicker}>ACTIVITY & UNLOCK TIMELINE</Text>
            <Text style={styles.cardTitle}>Chronological Log</Text>

            <View style={styles.filterRow}>
              {(['all', 'blocks', 'apps'] as const).map(tab => (
                <Pressable
                  key={tab}
                  onPress={() => setTimelineFilter(tab)}
                  style={[
                    styles.filterChip,
                    timelineFilter === tab && styles.filterChipActive,
                  ]}>
                  <Text
                    style={[
                      styles.filterText,
                      timelineFilter === tab && styles.filterTextActive,
                    ]}>
                    {tab === 'all'
                      ? 'All Events'
                      : tab === 'blocks'
                      ? 'Blocks & Focus'
                      : 'App Sessions'}
                  </Text>
                </Pressable>
              ))}
            </View>

            {combinedTimeline.length === 0 ? (
              <Text style={styles.emptyText}>
                No activity events recorded on {selectedDateKey}.
              </Text>
            ) : (
              <View style={styles.timelineList}>
                {combinedTimeline.map(row => (
                  <View key={row.key} style={styles.timelineRow}>
                    <Text style={styles.timelineClock}>
                      {formatTimestampClock(row.timestampMs)}
                    </Text>
                    <View
                      style={[
                        styles.timelineDot,
                        { backgroundColor: row.badgeColor },
                      ]}
                    />
                    <View style={styles.flexOne}>
                      <View style={styles.rowBetween}>
                        <Text style={styles.timelineTitle} numberOfLines={1}>
                          {row.title}
                        </Text>
                        <Text
                          style={[
                            styles.timelineBadge,
                            { color: row.badgeColor },
                          ]}>
                          {row.badge}
                        </Text>
                      </View>
                      <Text style={styles.timelineDetail} numberOfLines={2}>
                        {row.detail}
                      </Text>
                    </View>
                  </View>
                ))}
              </View>
            )}
          </GlassCard>
        </>
      ) : (
        <>
          {/* Week / Month Aggregate KPIs */}
          <View style={styles.kpiRow}>
            <GlassCard style={styles.kpiCard}>
              <Text style={styles.kpiLabel}>Total Screen</Text>
              <Text style={styles.kpiValue}>
                {formatDurationMs(rangeAggregate.totalScreenTimeMs)}
              </Text>
            </GlassCard>
            <GlassCard style={styles.kpiCard}>
              <Text style={styles.kpiLabel}>Daily Avg</Text>
              <Text style={styles.kpiValue}>
                {formatDurationMs(rangeAggregate.avgScreenTimeMs)}
              </Text>
            </GlassCard>
            <GlassCard style={styles.kpiCard}>
              <Text style={styles.kpiLabel}>Unlocks</Text>
              <Text style={styles.kpiValue}>
                {rangeAggregate.totalUnlocks}
              </Text>
            </GlassCard>
          </View>

          {/* Interactive Week / Month Trend Chart */}
          <GlassCard>
            <Text style={styles.kicker}>
              {period === 'week' ? '7-DAY TREND' : 'MONTHLY TREND'}
            </Text>
            <Text style={styles.cardTitle}>
              Daily Screen Time (Tap a Bar to Inspect Day)
            </Text>
            <WeeklyBarChart
              days={rangeDays}
              width={chartWidth}
              selectedDateKey={highlightedRangeDay?.dateKey}
              onSelectDay={day => setHighlightedDateKey(day.dateKey)}
            />
            {highlightedRangeDay && (
              <View style={styles.selectedDayCallout}>
                <View style={styles.flexOne}>
                  <Text style={styles.selectedDayTitle}>
                    {highlightedRangeDay.dateKey} •{' '}
                    {formatDurationMs(highlightedRangeDay.totalTimeMs)}
                  </Text>
                  <Text style={styles.mutedSmall}>
                    {highlightedRangeDay.unlockCount} unlocks •{' '}
                    {highlightedRangeDay.topApps
                      .slice(0, 2)
                      .map(a => a.appName)
                      .join(', ') || 'No app activity'}
                  </Text>
                </View>
                <PrimaryButton
                  label="Inspect Day"
                  compact
                  onPress={() =>
                    inspectDateKeyInDayMode(highlightedRangeDay.dateKey)
                  }
                />
              </View>
            )}
          </GlassCard>

          {/* Top Apps Across Period */}
          <GlassCard>
            <Text style={styles.kicker}>PERIOD APP TOTALS</Text>
            <Text style={styles.cardTitle}>
              Most Used Apps ({period === 'week' ? 'Week' : 'Month'})
            </Text>
            {rangeAggregate.topApps.length === 0 ? (
              <Text style={styles.emptyText}>
                No app usage recorded in this period.
              </Text>
            ) : (
              <View style={styles.appRows}>
                {rangeAggregate.topApps.slice(0, 8).map(app => {
                  const pct =
                    rangeAggregate.totalScreenTimeMs > 0
                      ? Math.round(
                          (app.totalTimeMs / rangeAggregate.totalScreenTimeMs) *
                            100,
                        )
                      : 0;
                  return (
                    <View key={app.packageName} style={styles.appRow}>
                      <AppIcon
                        iconBase64={appIconMap.get(app.packageName)}
                        appName={app.appName}
                        size={32}
                      />
                      <View style={styles.appCol}>
                        <View style={styles.rowBetween}>
                          <Text style={styles.appName} numberOfLines={1}>
                            {app.appName}
                          </Text>
                          <Text style={styles.appDuration}>
                            {formatDurationMs(app.totalTimeMs)} ({pct}%)
                          </Text>
                        </View>
                        <View style={styles.barTrack}>
                          <View
                            style={[
                              styles.barFill,
                              { width: `${Math.max(4, pct)}%` },
                            ]}
                          />
                        </View>
                      </View>
                    </View>
                  );
                })}
              </View>
            )}
          </GlassCard>

          {/* Day-by-Day Breakdown */}
          <GlassCard>
            <Text style={styles.kicker}>DAY-BY-DAY BREAKDOWN</Text>
            <Text style={styles.cardTitle}>
              Tap Any Day for Full Timeline & Apps
            </Text>
            <View style={styles.dayList}>
              {[...rangeDays].reverse().map(day => (
                <Pressable
                  key={day.dateKey}
                  onPress={() => inspectDateKeyInDayMode(day.dateKey)}
                  style={styles.dayBreakdownRow}>
                  <View style={styles.flexOne}>
                    <Text style={styles.appName}>
                      {day.dayLabel} • {day.dateKey}
                    </Text>
                    <Text style={styles.mutedSmall} numberOfLines={1}>
                      {day.topApps
                        .slice(0, 3)
                        .map(
                          a => `${a.appName} (${formatDurationMs(a.totalTimeMs)})`,
                        )
                        .join(' • ') || 'No usage recorded'}
                    </Text>
                  </View>
                  <View style={styles.dayRight}>
                    <Text style={styles.dayTimeText}>
                      {formatDurationMs(day.totalTimeMs)}
                    </Text>
                    <Text style={styles.dayInspectLink}>
                      {day.unlockCount} unlocks ›
                    </Text>
                  </View>
                </Pressable>
              ))}
            </View>
          </GlassCard>

          {/* Focus Sessions in Range */}
          <GlassCard>
            <Text style={styles.kicker}>FOCUS SESSIONS</Text>
            <Text style={styles.cardTitle}>
              Study & Work History ({visibleFocusSessions.length})
            </Text>
            {visibleFocusSessions.length === 0 ? (
              <Text style={styles.emptyText}>
                No Deep Work sessions logged during this{' '}
                {period === 'week' ? 'week' : 'month'}.
              </Text>
            ) : (
              <View style={styles.focusList}>
                {visibleFocusSessions.slice(0, 20).map(item => (
                  <View key={item.id} style={styles.noisyRow}>
                    <View style={styles.flexOne}>
                      <Text style={styles.appName}>{item.activityLabel}</Text>
                      <Text style={styles.mutedSmall}>
                        {item.dateKey} • {formatTimestampClock(item.startedAtMs)} –{' '}
                        {formatTimestampClock(item.endedAtMs)}
                      </Text>
                    </View>
                    <View style={styles.countBadge}>
                      <Text style={styles.countBadgeText}>
                        {item.durationMinutes}m
                      </Text>
                    </View>
                  </View>
                ))}
              </View>
            )}
          </GlassCard>
        </>
      )}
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
  kpiRow: {
    flexDirection: 'row',
    gap: SPACING.sm,
  },
  kpiCard: {
    flex: 1,
    padding: SPACING.md,
    alignItems: 'center',
  },
  kpiLabel: {
    color: COLORS.textSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
  kpiValue: {
    color: COLORS.textPrimary,
    fontSize: 18,
    fontWeight: '800',
    marginTop: 4,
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
  chartGap: {
    marginTop: SPACING.md,
    marginBottom: SPACING.md,
  },
  appRows: {
    gap: SPACING.sm,
    marginTop: SPACING.xs,
  },
  appRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
  },
  appCol: {
    flex: 1,
    gap: 5,
  },
  rowBetween: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: SPACING.sm,
  },
  flexOne: {
    flex: 1,
  },
  appName: {
    color: COLORS.textPrimary,
    fontSize: 13,
    fontWeight: '700',
    flex: 1,
  },
  appDuration: {
    color: COLORS.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  barTrack: {
    height: 6,
    backgroundColor: COLORS.surfaceElevated,
    borderRadius: RADII.pill,
    overflow: 'hidden',
  },
  barFill: {
    height: '100%',
    backgroundColor: COLORS.primary,
    borderRadius: RADII.pill,
  },
  emptyText: {
    color: COLORS.textSecondary,
    fontSize: 12,
    marginTop: SPACING.md,
  },
  noisyList: {
    marginTop: SPACING.md,
    gap: SPACING.sm,
  },
  noisyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    backgroundColor: COLORS.surfaceElevated,
    padding: SPACING.sm,
    borderRadius: RADII.md,
  },
  mutedSmall: {
    color: COLORS.textSecondary,
    fontSize: 11,
    marginTop: 1,
  },
  countBadge: {
    backgroundColor: COLORS.warningMuted,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: RADII.pill,
  },
  countBadgeTop: {
    backgroundColor: COLORS.dangerMuted,
  },
  countBadgeText: {
    color: COLORS.warning,
    fontSize: 11,
    fontWeight: '800',
  },
  countBadgeTextTop: {
    color: COLORS.danger,
  },
  filterRow: {
    flexDirection: 'row',
    gap: SPACING.sm,
    marginTop: SPACING.md,
    marginBottom: SPACING.sm,
  },
  filterChip: {
    backgroundColor: COLORS.surfaceElevated,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADII.pill,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  filterChipActive: {
    backgroundColor: COLORS.primaryMuted,
    borderColor: COLORS.primary,
  },
  filterText: {
    color: COLORS.textSecondary,
    fontSize: 11,
    fontWeight: '700',
  },
  filterTextActive: {
    color: COLORS.primary,
  },
  timelineList: {
    gap: SPACING.sm,
    marginTop: SPACING.xs,
  },
  timelineRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: SPACING.sm,
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.borderSubtle,
  },
  timelineClock: {
    color: COLORS.textMuted,
    fontSize: 11,
    fontWeight: '600',
    width: 62,
    marginTop: 2,
  },
  timelineDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    marginTop: 6,
  },
  timelineTitle: {
    color: COLORS.textPrimary,
    fontSize: 13,
    fontWeight: '700',
    flex: 1,
  },
  timelineBadge: {
    fontSize: 10,
    fontWeight: '800',
  },
  timelineDetail: {
    color: COLORS.textSecondary,
    fontSize: 12,
    marginTop: 2,
  },
  periodBar: {
    flexDirection: 'row',
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADII.lg,
    padding: 4,
    gap: 4,
  },
  periodTab: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: RADII.md,
    alignItems: 'center',
  },
  periodTabActive: {
    backgroundColor: COLORS.primaryMuted,
    borderWidth: 1,
    borderColor: COLORS.primary,
  },
  periodTabText: {
    color: COLORS.textSecondary,
    fontSize: 13,
    fontWeight: '700',
  },
  periodTabTextActive: {
    color: COLORS.primary,
  },
  navCard: {
    paddingVertical: SPACING.sm,
    paddingHorizontal: SPACING.md,
  },
  navRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACING.sm,
  },
  navBtn: {
    backgroundColor: COLORS.surfaceElevated,
    borderRadius: RADII.pill,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  navBtnDisabled: {
    opacity: 0.4,
  },
  navBtnText: {
    color: COLORS.textPrimary,
    fontSize: 12,
    fontWeight: '700',
  },
  navCenter: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  navTitle: {
    color: COLORS.textPrimary,
    fontSize: 14,
    fontWeight: '800',
  },
  focusList: {
    marginTop: SPACING.md,
    gap: SPACING.sm,
  },
  selectedDayCallout: {
    marginTop: SPACING.sm,
    backgroundColor: COLORS.surfaceElevated,
    borderRadius: RADII.md,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: SPACING.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
  },
  selectedDayTitle: {
    color: COLORS.textPrimary,
    fontSize: 13,
    fontWeight: '800',
  },
  dayList: {
    marginTop: SPACING.md,
    gap: SPACING.sm,
  },
  dayBreakdownRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACING.sm,
    backgroundColor: COLORS.surfaceElevated,
    borderRadius: RADII.md,
    padding: SPACING.md,
  },
  dayRight: {
    alignItems: 'flex-end',
  },
  dayTimeText: {
    color: COLORS.primary,
    fontSize: 14,
    fontWeight: '800',
  },
  dayInspectLink: {
    color: COLORS.textSecondary,
    fontSize: 11,
    fontWeight: '600',
    marginTop: 2,
  },
});
