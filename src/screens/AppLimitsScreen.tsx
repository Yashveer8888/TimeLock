import React, { useCallback, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { AppIcon } from '../components/common/AppIcon';
import { GlassCard } from '../components/common/GlassCard';
import { PrimaryButton } from '../components/common/PrimaryButton';
import { useTimeLock } from '../context/TimeLockContext';
import { COLORS, RADII, SPACING } from '../theme/colors';
import type { AppGroupRule, AppLimitRule, InstalledApp } from '../types/timelock';
import {
  formatDurationMs,
  formatMinutesCompact,
  formatNextSundayUnlockCountdown,
  isSundayPre4AmWindow,
} from '../utils/formatters';

const CAP_PRESETS = [15, 30, 45, 60, 90, 120];
const GROUP_CAP_PRESETS = [15, 30, 45, 60, 90, 120];

function getProgressBucketStyle(pct: number) {
  if (pct <= 0) {
    return styles.pct0;
  }
  if (pct <= 10) {
    return styles.pct10;
  }
  if (pct <= 20) {
    return styles.pct20;
  }
  if (pct <= 30) {
    return styles.pct30;
  }
  if (pct <= 40) {
    return styles.pct40;
  }
  if (pct <= 50) {
    return styles.pct50;
  }
  if (pct <= 60) {
    return styles.pct60;
  }
  if (pct <= 70) {
    return styles.pct70;
  }
  if (pct <= 80) {
    return styles.pct80;
  }
  if (pct <= 90) {
    return styles.pct90;
  }
  return styles.pct100;
}

const AppListSeparator = () => <View style={styles.listSeparator} />;

interface AppLimitRowProps {
  app: InstalledApp;
  rule: AppLimitRule | undefined;
  usedMs: number;
  isWhitelisted: boolean;
  canAddWhitelist: boolean;
  isQuotaLockedToday: boolean;
  onToggleWhitelist: (pkg: string) => void;
  onPressLimit: (app: InstalledApp) => void;
}

const AppLimitRow: React.FC<AppLimitRowProps> = React.memo(({
  app,
  rule,
  usedMs,
  isWhitelisted,
  canAddWhitelist,
  isQuotaLockedToday,
  onToggleWhitelist,
  onPressLimit,
}) => (
  <View style={styles.appRow}>
    <AppIcon iconBase64={app.iconBase64} appName={app.appName} />
    <View style={styles.appInfo}>
      <Text style={styles.appName} numberOfLines={1}>
        {app.appName}
      </Text>
      <Text style={styles.appMeta} numberOfLines={1}>
        Used today: {formatDurationMs(usedMs)}
        {rule
          ? ` • Cap ${rule.dailyLimitMinutes}m${
              isQuotaLockedToday ? ' • QUOTA REACHED' : ''
            }`
          : ''}
      </Text>
    </View>

    <Pressable
      onPress={() => onToggleWhitelist(app.packageName)}
      style={[
        styles.miniBadge,
        isWhitelisted && styles.miniBadgeWhitelisted,
        !isWhitelisted && !canAddWhitelist && styles.miniBadgeLocked,
      ]}>
      <Text
        style={[
          styles.miniBadgeText,
          isWhitelisted && styles.miniBadgeTextWhitelisted,
          !isWhitelisted && !canAddWhitelist && styles.miniBadgeTextLocked,
        ]}>
        {isWhitelisted ? 'Allowed' : canAddWhitelist ? '+Allow' : '+Allow 🔒'}
      </Text>
    </Pressable>

    <PrimaryButton
      label={
        rule
          ? isQuotaLockedToday
            ? `${rule.dailyLimitMinutes}m 🔒`
            : `${rule.dailyLimitMinutes}m`
          : 'Limit'
      }
      compact
      variant={isQuotaLockedToday ? 'danger' : rule ? 'primary' : 'secondary'}
      onPress={() => onPressLimit(app)}
    />
  </View>
));

export const AppLimitsScreen: React.FC = React.memo(() => {
  const {
    rules,
    nativeSnapshot,
    installedApps,
    todayUsage,
    loadingApps,
    refreshInstalledApps,
    updateRules,
  } = useTimeLock();

  const [search, setSearch] = useState('');
  const [filterMode, setFilterMode] = useState<'all' | 'limited' | 'whitelist'>(
    'all',
  );
  const [editingApp, setEditingApp] = useState<InstalledApp | null>(null);
  const [limitInput, setLimitInput] = useState('30');
  const [firstTimeLimitConfirm, setFirstTimeLimitConfirm] = useState<{
    app: InstalledApp;
    minutes: number;
  } | null>(null);

  const [groupModalOpen, setGroupModalOpen] = useState(false);
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [groupName, setGroupName] = useState('Social Media Bundle');
  const [groupMinutes, setGroupMinutes] = useState('45');
  const [groupSelectedPkgs, setGroupSelectedPkgs] = useState<string[]>([]);
  const [groupSearch, setGroupSearch] = useState('');

  const sundayWindowOpen =
    nativeSnapshot.sundayEditWindowOpen ??
    (isSundayPre4AmWindow() && !nativeSnapshot.timeTamperActive);
  const sundayCountdownLabel = formatNextSundayUnlockCountdown();

  const appMap = useMemo(() => {
    const map = new Map<string, InstalledApp>();
    installedApps.forEach(a => map.set(a.packageName, a));
    return map;
  }, [installedApps]);

  const usageMap = useMemo(() => {
    const map = new Map<string, number>();
    todayUsage.apps.forEach(a => map.set(a.packageName, a.totalTimeMs));
    return map;
  }, [todayUsage.apps]);

  const limitMap = useMemo(() => {
    const map = new Map<string, AppLimitRule>();
    rules.appLimits.forEach(l => map.set(l.packageName, l));
    return map;
  }, [rules.appLimits]);

  const whitelistSet = useMemo(
    () => new Set(rules.whitelist.whitelistedPackages),
    [rules.whitelist.whitelistedPackages],
  );

  const filteredApps = useMemo(() => {
    const q = search.trim().toLowerCase();
    return installedApps.filter(app => {
      if (
        q &&
        !app.appName.toLowerCase().includes(q) &&
        !app.packageName.toLowerCase().includes(q)
      ) {
        return false;
      }
      if (filterMode === 'limited') {
        return limitMap.has(app.packageName);
      }
      if (filterMode === 'whitelist') {
        return whitelistSet.has(app.packageName);
      }
      return true;
    });
  }, [filterMode, installedApps, limitMap, search, whitelistSet]);

  const filteredGroupApps = useMemo(() => {
    const q = groupSearch.trim().toLowerCase();
    const selectedSet = new Set(groupSelectedPkgs);
    return installedApps
      .filter(
        app =>
          !q ||
          app.appName.toLowerCase().includes(q) ||
          app.packageName.toLowerCase().includes(q),
      )
      .sort((a, b) => {
        const aSel = selectedSet.has(a.packageName) ? 0 : 1;
        const bSel = selectedSet.has(b.packageName) ? 0 : 1;
        if (aSel !== bSel) {
          return aSel - bSel;
        }
        return a.appName.localeCompare(b.appName);
      });
  }, [groupSearch, groupSelectedPkgs, installedApps]);

  const openLimitEditor = useCallback(
    (app: InstalledApp) => {
      const existing = limitMap.get(app.packageName);
      setEditingApp(app);
      setLimitInput(String(existing?.dailyLimitMinutes ?? 30));
    },
    [limitMap],
  );

  const isAppQuotaLockedToday = useCallback(
    (pkg: string): boolean => {
      const existing = limitMap.get(pkg);
      if (!existing || !existing.enabled || existing.dailyLimitMinutes <= 0) {
        return false;
      }
      const usedMs = usageMap.get(pkg) ?? 0;
      return usedMs >= existing.dailyLimitMinutes * 60_000;
    },
    [limitMap, usageMap],
  );

  const editingAppRule = editingApp ? limitMap.get(editingApp.packageName) : undefined;
  const isEditingAppLockedToday = editingApp
    ? isAppQuotaLockedToday(editingApp.packageName)
    : false;
  const isEditingAppSundayLocked = Boolean(editingAppRule && !sundayWindowOpen);

  const commitSaveAppLimit = useCallback(
    async (targetApp: InstalledApp, mins: number) => {
      await updateRules(prev => {
        const others = prev.appLimits.filter(
          l => l.packageName !== targetApp.packageName,
        );
        const nextRule: AppLimitRule = {
          packageName: targetApp.packageName,
          appName: targetApp.appName,
          dailyLimitMinutes: mins,
          mindfulFrictionEnabled: false,
          enabled: true,
        };
        return {
          ...prev,
          appLimits: [...others, nextRule],
        };
      });
    },
    [updateRules],
  );

  const saveAppLimit = async () => {
    if (!editingApp) {
      return;
    }
    const mins = Math.max(1, parseInt(limitInput, 10) || 30);
    const targetApp = editingApp;
    const existing = limitMap.get(targetApp.packageName);
    if (
      existing &&
      isAppQuotaLockedToday(targetApp.packageName) &&
      mins > existing.dailyLimitMinutes
    ) {
      Alert.alert(
        'Quota Reached Today',
        `${targetApp.appName} has already completed its ${existing.dailyLimitMinutes}m limit today. You cannot increase or remove this limit until tomorrow.`,
      );
      return;
    }
    if (existing && !sundayWindowOpen) {
      Alert.alert(
        'Sunday < 4 AM Update Lock',
        `${targetApp.appName}'s limit (${existing.dailyLimitMinutes}m) is locked. Saved limits can only be updated on Sunday before 4:00 AM. ${sundayCountdownLabel}`,
      );
      return;
    }
    if (!existing) {
      setEditingApp(null);
      setFirstTimeLimitConfirm({ app: targetApp, minutes: mins });
      return;
    }
    await commitSaveAppLimit(targetApp, mins);
    setEditingApp(null);
  };

  const removeAppLimit = async () => {
    if (!editingApp) {
      return;
    }
    const pkg = editingApp.packageName;
    if (isAppQuotaLockedToday(pkg)) {
      Alert.alert(
        'Locked Until Tomorrow',
        `${editingApp.appName} daily limit is already complete today and cannot be removed until midnight.`,
      );
      return;
    }
    if (limitMap.has(pkg) && !sundayWindowOpen) {
      Alert.alert(
        'Sunday < 4 AM Update Lock',
        `Saved app limits can only be removed on Sunday before 4:00 AM. ${sundayCountdownLabel}`,
      );
      return;
    }
    await updateRules(prev => ({
      ...prev,
      appLimits: prev.appLimits.filter(l => l.packageName !== pkg),
    }));
    setEditingApp(null);
  };

  const toggleWhitelistMode = useCallback(
    async (enabled: boolean) => {
      await updateRules(prev => ({
        ...prev,
        whitelist: {
          ...prev.whitelist,
          enabled,
        },
      }));
    },
    [updateRules],
  );

  const togglePackageInWhitelist = useCallback(
    async (pkg: string) => {
      if (isAppQuotaLockedToday(pkg)) {
        Alert.alert(
          'Quota Exhausted Today',
          'This app reached its daily time limit today and cannot be whitelisted until tomorrow.',
        );
        return;
      }
      if (!whitelistSet.has(pkg) && !sundayWindowOpen) {
        Alert.alert(
          'Sunday < 4 AM Update Lock',
          `Adding apps to your Whitelist is permitted only on Sunday morning before 4:00 AM. ${sundayCountdownLabel}`,
        );
        return;
      }
      await updateRules(prev => {
        const exists = prev.whitelist.whitelistedPackages.includes(pkg);
        const nextPkgs = exists
          ? prev.whitelist.whitelistedPackages.filter(p => p !== pkg)
          : [...prev.whitelist.whitelistedPackages, pkg];
        return {
          ...prev,
          whitelist: {
            ...prev.whitelist,
            whitelistedPackages: nextPkgs,
          },
        };
      });
    },
    [
      isAppQuotaLockedToday,
      sundayCountdownLabel,
      sundayWindowOpen,
      updateRules,
      whitelistSet,
    ],
  );

  const isGroupQuotaLockedToday = useCallback(
    (group: AppGroupRule): boolean => {
      if (!group.enabled || group.combinedDailyLimitMinutes <= 0) {
        return false;
      }
      const usedMs = group.packageNames.reduce(
        (acc, pkg) => acc + (usageMap.get(pkg) ?? 0),
        0,
      );
      return usedMs >= group.combinedDailyLimitMinutes * 60_000;
    },
    [usageMap],
  );

  const editingGroup = useMemo(
    () =>
      editingGroupId
        ? rules.appGroups.find(g => g.id === editingGroupId) ?? null
        : null,
    [editingGroupId, rules.appGroups],
  );
  const isEditingGroupQuotaLocked = editingGroup
    ? isGroupQuotaLockedToday(editingGroup)
    : false;
  const isEditingGroupSundayLocked = Boolean(editingGroup && !sundayWindowOpen);

  const toggleGroupPkg = (pkg: string) => {
    setGroupSelectedPkgs(prev =>
      prev.includes(pkg) ? prev.filter(p => p !== pkg) : [...prev, pkg],
    );
  };

  const openNewGroupModal = useCallback(() => {
    setEditingGroupId(null);
    setGroupName(
      rules.appGroups.length === 0
        ? 'Social Media Bundle'
        : `App Bundle ${rules.appGroups.length + 1}`,
    );
    setGroupMinutes('45');
    setGroupSearch('');
    setGroupSelectedPkgs([]);
    setGroupModalOpen(true);
  }, [rules.appGroups.length]);

  const openEditGroupModal = useCallback((group: AppGroupRule) => {
    setEditingGroupId(group.id);
    setGroupName(group.name);
    setGroupMinutes(String(group.combinedDailyLimitMinutes));
    setGroupSearch('');
    setGroupSelectedPkgs(group.packageNames);
    setGroupModalOpen(true);
  }, []);

  const saveAppGroup = async () => {
    const name = groupName.trim() || 'App Bundle';
    const mins = Math.max(1, parseInt(groupMinutes, 10) || 45);
    if (groupSelectedPkgs.length === 0) {
      Alert.alert(
        'Select Apps',
        'Choose at least 1 app to include in this shared bundle.',
      );
      return;
    }
    if (editingGroup) {
      if (isGroupQuotaLockedToday(editingGroup)) {
        Alert.alert(
          'Bundle Quota Exhausted Today',
          `${editingGroup.name} has already reached its ${editingGroup.combinedDailyLimitMinutes}m shared quota today and cannot be modified until tomorrow.`,
        );
        return;
      }
      if (!sundayWindowOpen) {
        Alert.alert(
          'Sunday < 4 AM Update Lock',
          `Saved bundles can only be modified on Sunday before 4:00 AM. ${sundayCountdownLabel}`,
        );
        return;
      }
      await updateRules(prev => ({
        ...prev,
        appGroups: prev.appGroups.map(g =>
          g.id === editingGroup.id
            ? {
                ...g,
                name,
                packageNames: groupSelectedPkgs,
                combinedDailyLimitMinutes: mins,
              }
            : g,
        ),
      }));
    } else {
      const newGroup: AppGroupRule = {
        id: `grp_${Date.now()}`,
        name,
        packageNames: groupSelectedPkgs,
        combinedDailyLimitMinutes: mins,
        enabled: true,
      };
      await updateRules(prev => ({
        ...prev,
        appGroups: [...prev.appGroups, newGroup],
      }));
    }
    setEditingGroupId(null);
    setGroupSearch('');
    setGroupSelectedPkgs([]);
    setGroupModalOpen(false);
  };

  const toggleGroupEnabled = useCallback(
    async (group: AppGroupRule, nextEnabled: boolean) => {
      if (!nextEnabled && isGroupQuotaLockedToday(group)) {
        Alert.alert(
          'Bundle Quota Exhausted Today',
          `${group.name} (${group.combinedDailyLimitMinutes}m) is already used up today and cannot be paused until tomorrow.`,
        );
        return;
      }
      if (!sundayWindowOpen) {
        Alert.alert(
          'Sunday < 4 AM Update Lock',
          `Saved bundles can only be toggled on Sunday before 4:00 AM. ${sundayCountdownLabel}`,
        );
        return;
      }
      await updateRules(prev => ({
        ...prev,
        appGroups: prev.appGroups.map(g =>
          g.id === group.id ? { ...g, enabled: nextEnabled } : g,
        ),
      }));
    },
    [isGroupQuotaLockedToday, sundayCountdownLabel, sundayWindowOpen, updateRules],
  );

  const removeAppGroup = useCallback(
    async (group: AppGroupRule) => {
      if (isGroupQuotaLockedToday(group)) {
        Alert.alert(
          'Bundle Quota Exhausted Today',
          `${group.name} (${group.combinedDailyLimitMinutes}m) is already used up today and cannot be changed or removed until tomorrow.`,
        );
        return;
      }
      if (!sundayWindowOpen) {
        Alert.alert(
          'Sunday < 4 AM Update Lock',
          `Saved bundles can only be removed on Sunday before 4:00 AM. ${sundayCountdownLabel}`,
        );
        return;
      }
      await updateRules(prev => ({
        ...prev,
        appGroups: prev.appGroups.filter(g => g.id !== group.id),
      }));
    },
    [isGroupQuotaLockedToday, sundayCountdownLabel, sundayWindowOpen, updateRules],
  );

  const renderAppItem = useCallback(
    ({ item }: { item: InstalledApp }) => (
      <AppLimitRow
        app={item}
        rule={limitMap.get(item.packageName)}
        usedMs={usageMap.get(item.packageName) ?? 0}
        isWhitelisted={whitelistSet.has(item.packageName)}
        canAddWhitelist={sundayWindowOpen}
        isQuotaLockedToday={isAppQuotaLockedToday(item.packageName)}
        onToggleWhitelist={togglePackageInWhitelist}
        onPressLimit={openLimitEditor}
      />
    ),
    [
      isAppQuotaLockedToday,
      limitMap,
      openLimitEditor,
      sundayWindowOpen,
      togglePackageInWhitelist,
      usageMap,
      whitelistSet,
    ],
  );

  const listHeader = useMemo(
    () => (
      <View style={styles.headerStack}>
        {/* Weekly Sunday < 4 AM Rule Update Lock */}
        <GlassCard variant={sundayWindowOpen ? 'primary' : 'default'}>
          <Text style={styles.kicker}>WEEKLY RULE UPDATE WINDOW</Text>
          <Text style={styles.cardTitle}>
            {sundayWindowOpen
              ? 'Sunday Edit Window Open (00:00–03:59 AM)'
              : 'Existing Rules Locked Until Sunday < 4 AM'}
          </Text>
          <Text style={styles.cardDesc}>
            {sundayCountdownLabel}. You can always add new app limits or bundles; once a daily limit completes today, Anti-Uninstall Guard stays armed until Sunday before 4:00 AM.
          </Text>
        </GlassCard>

        {/* Study Whitelist Mode Toggle */}
        <GlassCard variant={rules.whitelist.enabled ? 'primary' : 'default'}>
          <View style={styles.rowBetween}>
            <View style={styles.flexOne}>
              <Text style={styles.kicker}>STUDY / WORK WHITELIST MODE</Text>
              <Text style={styles.cardTitle}>Block All Non-Essential Apps</Text>
              <Text style={styles.cardDesc}>
                Allows your {rules.whitelist.whitelistedPackages.length}{' '}
                whitelisted apps. Adding new apps to Whitelist is allowed only
                on Sunday before 4:00 AM.
              </Text>
            </View>
            <Switch
              value={rules.whitelist.enabled}
              onValueChange={toggleWhitelistMode}
              trackColor={{ false: COLORS.border, true: COLORS.primaryMuted }}
              thumbColor={
                rules.whitelist.enabled ? COLORS.primary : COLORS.textSecondary
              }
            />
          </View>
        </GlassCard>

        {/* Combined App Groups */}
        <GlassCard>
          <View style={styles.rowBetween}>
            <View style={styles.flexOne}>
              <Text style={styles.kicker}>COMBINED APP GROUPS</Text>
              <Text style={styles.cardTitle}>Shared Daily Bundles</Text>
              <Text style={styles.cardDesc}>
                Group distracting apps under one shared timer. Nothing is
                pre-selected by default.
              </Text>
            </View>
            <PrimaryButton
              label="+ New Bundle"
              compact
              onPress={openNewGroupModal}
            />
          </View>

          {rules.appGroups.length === 0 ? (
            <Text style={styles.emptyNote}>
              No combined bundles yet. Tap "+ New Bundle" to pick apps with icons and set a shared daily time limit.
            </Text>
          ) : (
            <View style={styles.groupList}>
              {rules.appGroups.map(group => {
                const usedMs = group.packageNames.reduce(
                  (acc, pkg) => acc + (usageMap.get(pkg) ?? 0),
                  0,
                );
                const pct =
                  group.combinedDailyLimitMinutes > 0
                    ? Math.min(
                        100,
                        Math.round(
                          (usedMs /
                            (group.combinedDailyLimitMinutes * 60_000)) *
                            100,
                        ),
                      )
                    : 0;
                const groupLocked = isGroupQuotaLockedToday(group);
                const previewApps = group.packageNames.slice(0, 5);
                const extraIcons = Math.max(0, group.packageNames.length - 5);
                const includedNames = group.packageNames
                  .slice(0, 3)
                  .map(
                    pkg =>
                      appMap.get(pkg)?.appName ?? pkg.split('.').pop() ?? pkg,
                  )
                  .join(', ');
                const extraNames = Math.max(0, group.packageNames.length - 3);
                return (
                  <View
                    key={group.id}
                    style={[
                      styles.groupItemCard,
                      groupLocked && styles.groupItemCardLocked,
                    ]}>
                    <View style={styles.groupTopRow}>
                      <View style={styles.flexOne}>
                        <View style={styles.groupTitleRow}>
                          <Text style={styles.groupName} numberOfLines={1}>
                            {group.name}
                          </Text>
                          <Text
                            style={[
                              styles.groupStatusBadge,
                              groupLocked
                                ? styles.groupStatusDanger
                                : group.enabled
                                ? styles.groupStatusActive
                                : styles.groupStatusPaused,
                            ]}>
                            {groupLocked
                              ? 'QUOTA REACHED'
                              : group.enabled
                              ? 'ACTIVE'
                              : 'PAUSED'}
                          </Text>
                        </View>
                        <Text style={styles.groupMeta}>
                          {group.packageNames.length}{' '}
                          {group.packageNames.length === 1 ? 'app' : 'apps'} •{' '}
                          {formatDurationMs(usedMs)} /{' '}
                          {formatMinutesCompact(group.combinedDailyLimitMinutes)}{' '}
                          ({pct}%)
                        </Text>
                      </View>
                      <Switch
                        value={group.enabled}
                        onValueChange={val => toggleGroupEnabled(group, val)}
                        trackColor={{
                          false: COLORS.border,
                          true: COLORS.primaryMuted,
                        }}
                        thumbColor={
                          group.enabled ? COLORS.primary : COLORS.textSecondary
                        }
                      />
                    </View>

                    {/* Bundle App Icons Row */}
                    <View style={styles.groupIconStrip}>
                      {previewApps.map(pkg => {
                        const resolved = appMap.get(pkg);
                        const label =
                          resolved?.appName ?? pkg.split('.').pop() ?? pkg;
                        return (
                          <View key={pkg} style={styles.groupIconWrap}>
                            <AppIcon
                              iconBase64={resolved?.iconBase64}
                              appName={label}
                              size={28}
                            />
                          </View>
                        );
                      })}
                      {extraIcons > 0 && (
                        <View style={styles.groupMoreIconsPill}>
                          <Text style={styles.groupMoreIconsText}>
                            +{extraIcons}
                          </Text>
                        </View>
                      )}
                      <Text style={styles.groupAppsInline} numberOfLines={1}>
                        {includedNames}
                        {extraNames > 0 ? ` +${extraNames}` : ''}
                      </Text>
                    </View>

                    {/* Shared Usage Progress Bar */}
                    <View style={styles.progressTrack}>
                      <View
                        style={[
                          styles.progressFill,
                          groupLocked && styles.progressFillDanger,
                          getProgressBucketStyle(pct),
                        ]}
                      />
                    </View>

                    {groupLocked ? (
                      <Text style={styles.lockedTodayTag}>
                        QUOTA COMPLETE • LOCKED TODAY & ANTI-UNINSTALL ARMED
                      </Text>
                    ) : !sundayWindowOpen ? (
                      <Text style={styles.lockedActionText}>
                        Edits & removal locked until Sunday {'<'} 4:00 AM
                      </Text>
                    ) : null}

                    <View style={styles.groupActionsRow}>
                      <Pressable
                        onPress={() => openEditGroupModal(group)}
                        style={styles.groupActionPill}>
                        <Text style={styles.editLink}>
                          {sundayWindowOpen && !groupLocked
                            ? 'Edit Bundle'
                            : 'View Bundle'}
                        </Text>
                      </Pressable>
                      <Pressable
                        onPress={() => removeAppGroup(group)}
                        style={[
                          styles.groupActionPill,
                          !groupLocked &&
                            sundayWindowOpen &&
                            styles.groupActionPillDanger,
                        ]}>
                        <Text
                          style={
                            groupLocked || !sundayWindowOpen
                              ? styles.lockedActionText
                              : styles.removeLink
                          }>
                          {groupLocked
                            ? 'Quota Locked'
                            : !sundayWindowOpen
                            ? 'Sun < 4 AM Only'
                            : 'Remove Bundle'}
                        </Text>
                      </Pressable>
                    </View>
                  </View>
                );
              })}
            </View>
          )}
        </GlassCard>

        {/* Search & Filter Installed Apps */}
        <View style={styles.searchSection}>
          <View style={styles.rowBetween}>
            <Text style={styles.sectionTitle}>
              Installed Apps ({filteredApps.length})
            </Text>
            <Pressable onPress={() => refreshInstalledApps(true)}>
              <Text style={styles.refreshLink}>Reload Icons</Text>
            </Pressable>
          </View>

          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder="Search apps by name or package..."
            placeholderTextColor={COLORS.textMuted}
            style={styles.searchInput}
          />

          <View style={styles.filterTabs}>
            {(['all', 'limited', 'whitelist'] as const).map(tab => (
              <Pressable
                key={tab}
                onPress={() => setFilterMode(tab)}
                style={[
                  styles.filterChip,
                  filterMode === tab && styles.filterChipActive,
                ]}>
                <Text
                  style={[
                    styles.filterChipText,
                    filterMode === tab && styles.filterChipTextActive,
                  ]}>
                  {tab === 'all'
                    ? 'All Apps'
                    : tab === 'limited'
                    ? `Limited (${rules.appLimits.length})`
                    : `Whitelisted (${rules.whitelist.whitelistedPackages.length})`}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>
      </View>
    ),
    [
      appMap,
      filterMode,
      filteredApps.length,
      isGroupQuotaLockedToday,
      openEditGroupModal,
      openNewGroupModal,
      refreshInstalledApps,
      removeAppGroup,
      rules.appGroups,
      rules.appLimits.length,
      rules.whitelist.enabled,
      rules.whitelist.whitelistedPackages.length,
      search,
      sundayCountdownLabel,
      sundayWindowOpen,
      toggleGroupEnabled,
      toggleWhitelistMode,
      usageMap,
    ],
  );

  return (
    <View style={styles.container}>
      <FlatList
        data={loadingApps && installedApps.length === 0 ? [] : filteredApps}
        keyExtractor={item => item.packageName}
        renderItem={renderAppItem}
        ListHeaderComponent={listHeader}
        ListEmptyComponent={
          loadingApps ? (
            <View style={styles.loadingBox}>
              <ActivityIndicator color={COLORS.primary} />
              <Text style={styles.emptyNote}>Loading installed apps...</Text>
            </View>
          ) : (
            <Text style={styles.emptyNote}>No apps match your filter.</Text>
          )
        }
        ItemSeparatorComponent={AppListSeparator}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        initialNumToRender={12}
        maxToRenderPerBatch={10}
        windowSize={7}
        removeClippedSubviews={Platform.OS === 'android'}
      />

      {/* Per-App Limit Modal */}
      <Modal
        visible={editingApp != null}
        transparent
        animationType="fade"
        onRequestClose={() => setEditingApp(null)}>
        <View style={styles.modalBackdrop}>
          <GlassCard variant="elevated" style={styles.modalCard}>
            <Text style={styles.modalTitle}>
              {editingApp?.appName} Daily Limit
            </Text>
            {isEditingAppLockedToday && editingAppRule && (
              <Text style={styles.lockedTodayBanner}>
                Daily {editingAppRule.dailyLimitMinutes}m quota reached today —
                you cannot remove or increase this limit until tomorrow.
              </Text>
            )}
            {!isEditingAppLockedToday &&
              isEditingAppSundayLocked &&
              editingAppRule && (
                <Text style={styles.lockedTodayBanner}>
                  Saved limit ({editingAppRule.dailyLimitMinutes}m) is locked.
                  Edits and removals are allowed only on Sunday morning before
                  4:00 AM ({sundayCountdownLabel}).
                </Text>
              )}

            <View style={styles.presetRow}>
              {CAP_PRESETS.map(mins => (
                <Pressable
                  key={mins}
                  onPress={() => setLimitInput(String(mins))}
                  style={[
                    styles.filterChip,
                    limitInput === String(mins) && styles.filterChipActive,
                  ]}>
                  <Text
                    style={[
                      styles.filterChipText,
                      limitInput === String(mins) &&
                        styles.filterChipTextActive,
                    ]}>
                    {mins}m
                  </Text>
                </Pressable>
              ))}
            </View>

            <Text style={styles.inputLabel}>Custom Daily Cap (minutes)</Text>
            <TextInput
              value={limitInput}
              onChangeText={setLimitInput}
              keyboardType="number-pad"
              style={styles.searchInput}
            />

            <Text style={styles.cardDesc}>
              Blocks this app with the full-screen focus shield as soon as its daily limit completes.
            </Text>

            <View style={styles.modalActions}>
              {editingApp &&
                limitMap.has(editingApp.packageName) &&
                !isEditingAppLockedToday &&
                !isEditingAppSundayLocked && (
                  <PrimaryButton
                    label="Remove"
                    compact
                    variant="danger"
                    onPress={removeAppLimit}
                  />
                )}
              <PrimaryButton
                label="Cancel"
                compact
                variant="secondary"
                onPress={() => setEditingApp(null)}
                style={styles.flexOne}
              />
              <PrimaryButton
                label="Save Limit"
                compact
                onPress={saveAppLimit}
                style={styles.flexOne}
              />
            </View>
          </GlassCard>
        </View>
      </Modal>

      {/* First-Time App Limit Sunday < 4 AM Warning Screen */}
      <Modal
        visible={firstTimeLimitConfirm != null}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (firstTimeLimitConfirm) {
            setEditingApp(firstTimeLimitConfirm.app);
            setLimitInput(String(firstTimeLimitConfirm.minutes));
          }
          setFirstTimeLimitConfirm(null);
        }}>
        <View style={styles.modalBackdrop}>
          <GlassCard variant="elevated" style={styles.noticeModalCard}>
            <Text style={styles.noticeLockBadge}>🔒 WEEKLY RULE LOCK NOTICE</Text>
            <Text style={styles.modalTitle}>
              Time Change Allowed Only Sunday Before 4:00 AM
            </Text>
            {firstTimeLimitConfirm && (
              <>
                <View style={styles.noticeAppSummaryRow}>
                  <AppIcon
                    iconBase64={firstTimeLimitConfirm.app.iconBase64}
                    appName={firstTimeLimitConfirm.app.appName}
                    size={40}
                  />
                  <View style={styles.flexOne}>
                    <Text style={styles.appName}>
                      {firstTimeLimitConfirm.app.appName}
                    </Text>
                    <Text style={styles.noticeSummaryHighlight}>
                      Daily Limit: {firstTimeLimitConfirm.minutes} minutes / day
                    </Text>
                  </View>
                </View>

                <Text style={styles.noticeBodyText}>
                  Once you set this limit, you can change or remove the time ONLY on Sunday morning before 4:00 AM (00:00–03:59 AM).
                </Text>
                <Text style={styles.noticeSubBodyText}>
                  When a daily limit finishes today, Anti-Uninstall Guard also locks uninstall and settings removal until Sunday before 4:00 AM. ({sundayCountdownLabel})
                </Text>

                <View style={styles.modalActions}>
                  <PrimaryButton
                    label="Change Time"
                    compact
                    variant="secondary"
                    onPress={() => {
                      const pending = firstTimeLimitConfirm;
                      setFirstTimeLimitConfirm(null);
                      setEditingApp(pending.app);
                      setLimitInput(String(pending.minutes));
                    }}
                    style={styles.flexOne}
                  />
                  <PrimaryButton
                    label="Confirm & Lock Limit"
                    compact
                    onPress={async () => {
                      const pending = firstTimeLimitConfirm;
                      setFirstTimeLimitConfirm(null);
                      await commitSaveAppLimit(pending.app, pending.minutes);
                    }}
                    style={styles.flexOne}
                  />
                </View>
              </>
            )}
          </GlassCard>
        </View>
      </Modal>

      {/* Combined App Group Modal */}
      <Modal
        visible={groupModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => {
          setGroupModalOpen(false);
          setEditingGroupId(null);
          setGroupSearch('');
        }}>
        <View style={styles.modalBackdrop}>
          <GlassCard variant="elevated" style={styles.groupModalCard}>
            <View style={styles.rowBetween}>
              <View style={styles.flexOne}>
                <Text style={styles.kicker}>SHARED DAILY BUNDLE</Text>
                <Text style={styles.modalTitle}>
                  {editingGroup
                    ? `Edit ${editingGroup.name}`
                    : 'Create Combined App Bundle'}
                </Text>
              </View>
              <Pressable
                onPress={() => {
                  setGroupModalOpen(false);
                  setEditingGroupId(null);
                  setGroupSearch('');
                }}
                style={styles.modalClosePill}>
                <Text style={styles.modalCloseText}>✕ Close</Text>
              </Pressable>
            </View>
            {isEditingGroupQuotaLocked && editingGroup && (
              <Text style={styles.lockedTodayBanner}>
                Shared {editingGroup.combinedDailyLimitMinutes}m quota reached
                today — this bundle cannot be changed until tomorrow.
              </Text>
            )}
            {!isEditingGroupQuotaLocked && isEditingGroupSundayLocked && (
              <Text style={styles.lockedTodayBanner}>
                Saved bundles can only be modified on Sunday before 4:00 AM (
                {sundayCountdownLabel}).
              </Text>
            )}
            <Text style={styles.inputLabel}>Bundle Name</Text>
            <TextInput
              value={groupName}
              onChangeText={setGroupName}
              placeholder="e.g. Social Media Bundle"
              placeholderTextColor={COLORS.textMuted}
              style={styles.searchInput}
            />
            <Text style={styles.inputLabel}>Combined Daily Time Limit</Text>
            <View style={styles.presetRow}>
              {GROUP_CAP_PRESETS.map(mins => (
                <Pressable
                  key={mins}
                  onPress={() => setGroupMinutes(String(mins))}
                  style={[
                    styles.filterChip,
                    groupMinutes === String(mins) && styles.filterChipActive,
                  ]}>
                  <Text
                    style={[
                      styles.filterChipText,
                      groupMinutes === String(mins) &&
                        styles.filterChipTextActive,
                    ]}>
                    {mins}m
                  </Text>
                </Pressable>
              ))}
            </View>
            <TextInput
              value={groupMinutes}
              onChangeText={setGroupMinutes}
              keyboardType="number-pad"
              placeholder="Custom daily minutes (e.g. 45)"
              placeholderTextColor={COLORS.textMuted}
              style={styles.searchInput}
            />
            <TextInput
              value={groupSearch}
              onChangeText={setGroupSearch}
              placeholder="Search apps by name or package..."
              placeholderTextColor={COLORS.textMuted}
              style={styles.searchInput}
            />
            <View style={styles.selectionSummaryRow}>
              <Text style={styles.inputLabel}>
                Pick Apps ({groupSelectedPkgs.length} selected)
              </Text>
              {groupSelectedPkgs.length > 0 && (
                <Pressable
                  onPress={() => setGroupSelectedPkgs([])}
                  style={styles.clearSelectionChip}>
                  <Text style={styles.clearSelectionText}>Clear All</Text>
                </Pressable>
              )}
            </View>
            <ScrollView
              style={styles.modalAppScroll}
              keyboardShouldPersistTaps="handled">
              {filteredGroupApps.map(app => {
                const selected = groupSelectedPkgs.includes(app.packageName);
                const appUsedToday = usageMap.get(app.packageName) ?? 0;
                return (
                  <Pressable
                    key={app.packageName}
                    onPress={() => toggleGroupPkg(app.packageName)}
                    style={[
                      styles.modalAppItem,
                      selected && styles.modalAppItemSelected,
                    ]}>
                    <AppIcon
                      iconBase64={app.iconBase64}
                      appName={app.appName}
                      size={36}
                    />
                    <View style={styles.modalAppInfo}>
                      <Text style={styles.appName} numberOfLines={1}>
                        {app.appName}
                      </Text>
                      <Text style={styles.appMeta} numberOfLines={1}>
                        Today: {formatDurationMs(appUsedToday)} • {app.category}
                      </Text>
                    </View>
                    <View
                      style={[
                        styles.modalSelectPill,
                        selected && styles.modalSelectPillActive,
                      ]}>
                      <Text
                        style={[
                          styles.modalSelectLabel,
                          selected && styles.modalSelectLabelActive,
                        ]}>
                        {selected ? '✓ Added' : '+ Select'}
                      </Text>
                    </View>
                  </Pressable>
                );
              })}
            </ScrollView>
            <View style={styles.modalActions}>
              <PrimaryButton
                label="Cancel"
                compact
                variant="secondary"
                onPress={() => {
                  setGroupModalOpen(false);
                  setEditingGroupId(null);
                  setGroupSearch('');
                }}
                style={styles.flexOne}
              />
              <PrimaryButton
                label={editingGroup ? 'Save Bundle' : 'Create Bundle'}
                compact
                onPress={saveAppGroup}
                style={styles.flexOne}
              />
            </View>
          </GlassCard>
        </View>
      </Modal>
    </View>
  );
});

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  content: {
    padding: SPACING.lg,
    paddingBottom: 32,
  },
  headerStack: {
    gap: SPACING.md,
    marginBottom: SPACING.md,
  },
  listSeparator: {
    height: SPACING.sm,
  },
  lockedTodayTag: {
    color: COLORS.danger,
    fontSize: 10,
    fontWeight: '800',
    marginTop: 4,
  },
  lockedTodayBanner: {
    color: COLORS.danger,
    fontSize: 12,
    fontWeight: '600',
    backgroundColor: COLORS.dangerMuted,
    borderRadius: RADII.sm,
    padding: SPACING.sm,
  },
  lockedActionText: {
    color: COLORS.textMuted,
    fontSize: 11,
    fontWeight: '700',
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
  cardDesc: {
    color: COLORS.textSecondary,
    fontSize: 12,
    lineHeight: 17,
    marginTop: 3,
  },
  emptyNote: {
    color: COLORS.textSecondary,
    fontSize: 12,
    marginTop: SPACING.sm,
  },
  groupList: {
    marginTop: SPACING.md,
    gap: SPACING.sm,
  },
  groupItemCard: {
    backgroundColor: COLORS.surfaceElevated,
    borderRadius: RADII.md,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: SPACING.md,
    gap: SPACING.sm,
  },
  groupItemCardLocked: {
    borderColor: COLORS.danger,
  },
  groupTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.md,
  },
  groupTitleRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
  },
  groupStatusBadge: {
    fontSize: 9,
    fontWeight: '800',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: RADII.pill,
    overflow: 'hidden',
  },
  groupStatusActive: {
    color: COLORS.primary,
    backgroundColor: COLORS.primaryMuted,
  },
  groupStatusPaused: {
    color: COLORS.textSecondary,
    backgroundColor: COLORS.surface,
  },
  groupStatusDanger: {
    color: COLORS.danger,
    backgroundColor: COLORS.dangerMuted,
  },
  groupIconStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  groupIconWrap: {
    borderRadius: RADII.sm,
    overflow: 'hidden',
  },
  groupMoreIconsPill: {
    height: 28,
    minWidth: 28,
    paddingHorizontal: 6,
    borderRadius: RADII.sm,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  groupMoreIconsText: {
    color: COLORS.textSecondary,
    fontSize: 11,
    fontWeight: '800',
  },
  groupAppsInline: {
    flex: 1,
    color: COLORS.textSecondary,
    fontSize: 11,
    marginLeft: 2,
  },
  progressTrack: {
    height: 6,
    borderRadius: RADII.pill,
    backgroundColor: COLORS.background,
    overflow: 'hidden',
  },
  progressFill: {
    height: 6,
    borderRadius: RADII.pill,
    backgroundColor: COLORS.primary,
  },
  progressFillDanger: {
    backgroundColor: COLORS.danger,
  },
  pct0: { width: '0%' },
  pct10: { width: '10%' },
  pct20: { width: '20%' },
  pct30: { width: '30%' },
  pct40: { width: '40%' },
  pct50: { width: '50%' },
  pct60: { width: '60%' },
  pct70: { width: '70%' },
  pct80: { width: '80%' },
  pct90: { width: '90%' },
  pct100: { width: '100%' },
  groupActionsRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: SPACING.sm,
    borderTopWidth: 1,
    borderTopColor: COLORS.borderSubtle,
    paddingTop: SPACING.xs,
  },
  groupActionPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: RADII.pill,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  groupActionPillDanger: {
    borderColor: COLORS.danger,
    backgroundColor: COLORS.dangerMuted,
  },
  editLink: {
    color: COLORS.primary,
    fontSize: 12,
    fontWeight: '700',
  },
  groupName: {
    color: COLORS.textPrimary,
    fontSize: 14,
    fontWeight: '700',
  },
  groupMeta: {
    color: COLORS.textSecondary,
    fontSize: 12,
    marginTop: 2,
  },
  removeLink: {
    color: COLORS.danger,
    fontSize: 12,
    fontWeight: '700',
  },
  searchSection: {
    gap: SPACING.sm,
  },
  sectionTitle: {
    color: COLORS.textPrimary,
    fontSize: 15,
    fontWeight: '700',
  },
  refreshLink: {
    color: COLORS.primary,
    fontSize: 12,
    fontWeight: '700',
  },
  searchInput: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADII.md,
    color: COLORS.textPrimary,
    paddingHorizontal: SPACING.md,
    paddingVertical: 10,
    fontSize: 14,
  },
  filterTabs: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.sm,
  },
  filterChip: {
    backgroundColor: COLORS.surface,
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
  filterChipText: {
    color: COLORS.textSecondary,
    fontSize: 12,
    fontWeight: '700',
  },
  filterChipTextActive: {
    color: COLORS.primary,
  },
  loadingBox: {
    paddingVertical: 30,
    alignItems: 'center',
    gap: 8,
  },
  appList: {
    gap: SPACING.sm,
  },
  appRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADII.md,
    padding: SPACING.md,
    gap: SPACING.sm,
  },
  appInfo: {
    flex: 1,
  },
  appName: {
    color: COLORS.textPrimary,
    fontSize: 14,
    fontWeight: '700',
  },
  appMeta: {
    color: COLORS.textSecondary,
    fontSize: 11,
    marginTop: 2,
  },
  miniBadge: {
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderRadius: RADII.sm,
    backgroundColor: COLORS.surfaceElevated,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  miniBadgeWhitelisted: {
    backgroundColor: COLORS.primaryMuted,
    borderColor: COLORS.primary,
  },
  miniBadgeLocked: {
    backgroundColor: COLORS.surface,
    borderColor: COLORS.borderSubtle,
    opacity: 0.75,
  },
  miniBadgeText: {
    color: COLORS.textSecondary,
    fontSize: 11,
    fontWeight: '700',
  },
  miniBadgeTextWhitelisted: {
    color: COLORS.primary,
  },
  miniBadgeTextLocked: {
    color: COLORS.textMuted,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.75)',
    justifyContent: 'center',
    padding: SPACING.lg,
  },
  modalCard: {
    gap: SPACING.md,
  },
  groupModalCard: {
    gap: SPACING.sm,
    maxHeight: '88%',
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
  noticeAppSummaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.md,
    backgroundColor: COLORS.surfaceElevated,
    borderRadius: RADII.md,
    padding: SPACING.md,
  },
  noticeSummaryHighlight: {
    color: COLORS.primary,
    fontSize: 13,
    fontWeight: '700',
    marginTop: 2,
  },
  noticeBodyText: {
    color: COLORS.textPrimary,
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '600',
  },
  noticeSubBodyText: {
    color: COLORS.textSecondary,
    fontSize: 12,
    lineHeight: 18,
  },
  modalClosePill: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: RADII.pill,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  modalCloseText: {
    color: COLORS.textSecondary,
    fontSize: 11,
    fontWeight: '700',
  },
  selectionSummaryRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  clearSelectionChip: {
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: RADII.pill,
    backgroundColor: COLORS.dangerMuted,
  },
  clearSelectionText: {
    color: COLORS.danger,
    fontSize: 11,
    fontWeight: '700',
  },
  modalTitle: {
    color: COLORS.textPrimary,
    fontSize: 18,
    fontWeight: '800',
  },
  presetRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.sm,
  },
  inputLabel: {
    color: COLORS.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  modalActions: {
    flexDirection: 'row',
    gap: SPACING.sm,
    marginTop: SPACING.xs,
  },
  modalAppScroll: {
    maxHeight: 260,
  },
  modalAppItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    paddingVertical: 10,
    paddingHorizontal: SPACING.md,
    borderRadius: RADII.md,
    borderWidth: 1,
    borderColor: COLORS.borderSubtle,
    backgroundColor: COLORS.surface,
    marginBottom: 8,
  },
  modalAppItemSelected: {
    borderColor: COLORS.primary,
    backgroundColor: COLORS.primaryMuted,
  },
  modalAppInfo: {
    flex: 1,
  },
  modalSelectPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: RADII.pill,
    backgroundColor: COLORS.surfaceElevated,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  modalSelectPillActive: {
    backgroundColor: COLORS.primary,
    borderColor: COLORS.primary,
  },
  modalSelectLabel: {
    color: COLORS.textSecondary,
    fontSize: 11,
    fontWeight: '700',
  },
  modalSelectLabelActive: {
    color: COLORS.background,
    fontWeight: '800',
  },
});
