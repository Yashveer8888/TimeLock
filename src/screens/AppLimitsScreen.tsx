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

const AppListSeparator = () => <View style={styles.listSeparator} />;

interface AppLimitRowProps {
  app: InstalledApp;
  rule: AppLimitRule | undefined;
  usedMs: number;
  isWhitelisted: boolean;
  isQuotaLockedToday: boolean;
  onToggleWhitelist: (pkg: string) => void;
  onPressLimit: (app: InstalledApp) => void;
}

const AppLimitRow: React.FC<AppLimitRowProps> = React.memo(({
  app,
  rule,
  usedMs,
  isWhitelisted,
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
      ]}>
      <Text
        style={[
          styles.miniBadgeText,
          isWhitelisted && styles.miniBadgeTextWhitelisted,
        ]}>
        {isWhitelisted ? 'Allowed' : '+Allow'}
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

  const appNameMap = useMemo(() => {
    const map = new Map<string, string>();
    installedApps.forEach(a => map.set(a.packageName, a.appName));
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
    [isAppQuotaLockedToday, updateRules],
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
    const suggested = installedApps
      .filter(a => a.category === 'social' || a.category === 'video')
      .map(a => a.packageName);
    setGroupSelectedPkgs(suggested);
    setGroupModalOpen(true);
  }, [installedApps, rules.appGroups.length]);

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
        isQuotaLockedToday={isAppQuotaLockedToday(item.packageName)}
        onToggleWhitelist={togglePackageInWhitelist}
        onPressLimit={openLimitEditor}
      />
    ),
    [
      isAppQuotaLockedToday,
      limitMap,
      openLimitEditor,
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
                Allows only Phone, Notes, Calculator, PDF Reader, and your{' '}
                {rules.whitelist.whitelistedPackages.length} whitelisted apps.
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
            </View>
            <PrimaryButton
              label="+ New Bundle"
              compact
              onPress={openNewGroupModal}
            />
          </View>

          {rules.appGroups.length === 0 ? (
            <Text style={styles.emptyNote}>
              No combined bundles yet (e.g., cap Instagram + YouTube + Snapchat at
              45m total).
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
                const includedNames = group.packageNames
                  .slice(0, 3)
                  .map(
                    pkg => appNameMap.get(pkg) ?? pkg.split('.').pop() ?? pkg,
                  )
                  .join(', ');
                const extraCount = Math.max(0, group.packageNames.length - 3);
                return (
                  <View key={group.id} style={styles.groupItemColumn}>
                    <View style={styles.groupTopRow}>
                      <View style={styles.flexOne}>
                        <Text style={styles.groupName}>{group.name}</Text>
                        <Text style={styles.groupMeta}>
                          {group.packageNames.length} apps •{' '}
                          {formatDurationMs(usedMs)} /{' '}
                          {formatMinutesCompact(group.combinedDailyLimitMinutes)}{' '}
                          ({pct}%)
                        </Text>
                        <Text style={styles.groupAppsPreview} numberOfLines={2}>
                          Apps: {includedNames}
                          {extraCount > 0 ? ` +${extraCount} more` : ''}
                        </Text>
                        {groupLocked ? (
                          <Text style={styles.lockedTodayTag}>
                            QUOTA REACHED • LOCKED TODAY & ANTI-UNINSTALL ARMED
                          </Text>
                        ) : !group.enabled ? (
                          <Text style={styles.lockedActionText}>
                            PAUSED •{' '}
                            {sundayWindowOpen
                              ? 'Editable now'
                              : 'Locked until Sun < 4 AM'}
                          </Text>
                        ) : !sundayWindowOpen ? (
                          <Text style={styles.lockedActionText}>
                            ACTIVE • Edits locked until Sunday {'<'} 4 AM
                          </Text>
                        ) : null}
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
                    <View style={styles.groupActionsRow}>
                      <Pressable onPress={() => openEditGroupModal(group)}>
                        <Text style={styles.editLink}>
                          {sundayWindowOpen && !groupLocked
                            ? 'Edit Bundle'
                            : 'Inspect Bundle'}
                        </Text>
                      </Pressable>
                      <Pressable onPress={() => removeAppGroup(group)}>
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
                            : 'Remove'}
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
      appNameMap,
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
            <Text style={styles.modalTitle}>
              {editingGroup
                ? `Edit ${editingGroup.name}`
                : 'Create Combined App Bundle'}
            </Text>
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
            <TextInput
              value={groupName}
              onChangeText={setGroupName}
              placeholder="Bundle Name"
              placeholderTextColor={COLORS.textMuted}
              style={styles.searchInput}
            />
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
              placeholder="Combined Daily Minutes"
              placeholderTextColor={COLORS.textMuted}
              style={styles.searchInput}
            />
            <TextInput
              value={groupSearch}
              onChangeText={setGroupSearch}
              placeholder="Search any installed app..."
              placeholderTextColor={COLORS.textMuted}
              style={styles.searchInput}
            />
            <Text style={styles.inputLabel}>
              Select Apps ({groupSelectedPkgs.length} selected of{' '}
              {installedApps.length})
            </Text>
            <ScrollView style={styles.modalAppScroll}>
              {filteredGroupApps.map(app => {
                const selected = groupSelectedPkgs.includes(app.packageName);
                return (
                  <Pressable
                    key={app.packageName}
                    onPress={() => toggleGroupPkg(app.packageName)}
                    style={[
                      styles.modalAppItem,
                      selected && styles.modalAppItemSelected,
                    ]}>
                    <Text style={styles.appName} numberOfLines={1}>
                      {app.appName}
                    </Text>
                    <Text
                      style={[
                        styles.modalSelectLabel,
                        selected && styles.modalSelectLabelActive,
                      ]}>
                      {selected ? 'Selected' : 'Tap'}
                    </Text>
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
  groupItemColumn: {
    backgroundColor: COLORS.surfaceElevated,
    borderRadius: RADII.md,
    padding: SPACING.md,
    gap: SPACING.sm,
  },
  groupTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.md,
  },
  groupAppsPreview: {
    color: COLORS.textMuted,
    fontSize: 11,
    marginTop: 2,
  },
  groupActionsRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    borderTopWidth: 1,
    borderTopColor: COLORS.borderSubtle,
    paddingTop: SPACING.xs,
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
  miniBadgeText: {
    color: COLORS.textSecondary,
    fontSize: 11,
    fontWeight: '700',
  },
  miniBadgeTextWhitelisted: {
    color: COLORS.primary,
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
    maxHeight: '85%',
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
    maxHeight: 240,
  },
  modalAppItem: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 10,
    paddingHorizontal: SPACING.md,
    borderRadius: RADII.sm,
    borderWidth: 1,
    borderColor: COLORS.borderSubtle,
    marginBottom: 6,
  },
  modalAppItemSelected: {
    borderColor: COLORS.primary,
    backgroundColor: COLORS.primaryMuted,
  },
  modalSelectLabel: {
    color: COLORS.textMuted,
    fontWeight: '700',
  },
  modalSelectLabelActive: {
    color: COLORS.primary,
  },
});
