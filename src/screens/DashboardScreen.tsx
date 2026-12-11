import React, { useEffect, useState } from 'react';
import {
  Alert,
  Modal,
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
import { FocusTreeSvg } from '../components/focus/FocusTreeSvg';
import { PomodoroRing } from '../components/focus/PomodoroRing';
import { useTimeLock } from '../context/TimeLockContext';
import { COLORS, RADII, SPACING } from '../theme/colors';
import type { AmbientSoundType } from '../types/timelock';
import {
  formatCountdownClock,
  formatDurationMs,
  formatExamDaysLeft,
  formatMinutesCompact,
  formatMinutesToHHMM,
  formatTimestampClock,
  isSundayPre4AmWindow,
  parseHHMMToMinutes,
} from '../utils/formatters';

interface DashboardScreenProps {
  onOpenPermissions: () => void;
}

const POMODORO_PRESETS = [
  { label: '60 / 5', focus: 60, brk: 5 },
  { label: '90 / 10', focus: 90, brk: 10 },
  { label: '120 / 10', focus: 120, brk: 10 },
];

const FOCUS_ACTIVITY_SUGGESTIONS = [
  'Study',
  'Work',
  'Coding',
  'Exam Prep',
  'Reading',
  'Assignment',
];

const GOAL_QUICK_PRESETS = ['02:00', '04:00', '04:30', '06:00', '08:00'];

const AMBIENT_OPTIONS: { key: AmbientSoundType; label: string }[] = [
  { key: 'none', label: 'Silent' },
  { key: 'brown_noise', label: 'Brown Noise' },
  { key: 'rain', label: 'Rain' },
  { key: 'lofi', label: 'Lo-Fi' },
];

const LivePomodoroSection: React.FC<{
  active: boolean;
  isBreak: boolean;
  focusMinutes: number;
  breakMinutes: number;
  endsAtEpochMs: number;
}> = React.memo(({ active, isBreak, focusMinutes, breakMinutes, endsAtEpochMs }) => {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!active) {
      return;
    }
    const interval = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [active]);

  const totalMs = (active ? (isBreak ? breakMinutes : focusMinutes) : focusMinutes) * 60_000;
  const remainingMs = active ? Math.max(0, endsAtEpochMs - nowMs) : totalMs;

  return (
    <PomodoroRing
      remainingMs={remainingMs}
      totalMs={totalMs}
      isBreak={isBreak}
      active={active}
    />
  );
});

const LiveEmergencyDescription: React.FC<{
  emergencyBreakActive: boolean;
  emergencyBreakUntilMs: number;
  remainingToday: number;
}> = React.memo(({ emergencyBreakActive, emergencyBreakUntilMs, remainingToday }) => {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const isActive = emergencyBreakActive && emergencyBreakUntilMs > nowMs;

  useEffect(() => {
    if (!isActive) {
      return;
    }
    const interval = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [isActive]);

  return (
    <Text style={styles.emergencyDesc}>
      {isActive
        ? `Active now • resumes in ${formatCountdownClock(
            emergencyBreakUntilMs - nowMs,
          )}`
        : remainingToday > 0
        ? '1 emergency pause remaining today without breaking schedules.'
        : 'Daily 5-minute emergency break already used today.'}
    </Text>
  );
});

export const DashboardScreen: React.FC<DashboardScreenProps> = React.memo(({
  onOpenPermissions,
}) => {
  const {
    rules,
    todayUsage,
    focusHistory,
    permissions,
    nativeSnapshot,
    refreshing,
    refreshAll,
    updateRules,
    startPomodoro,
    stopPomodoro,
    triggerEmergencyBreak,
    ensureServiceStarted,
  } = useTimeLock();

  const [focusMinsInput, setFocusMinsInput] = useState('25');
  const [breakMinsInput, setBreakMinsInput] = useState('5');
  const [selectedSound, setSelectedSound] = useState<AmbientSoundType>(
    rules.pomodoro.ambientSound || 'brown_noise',
  );
  const [examModalVisible, setExamModalVisible] = useState(false);
  const [examTitleInput, setExamTitleInput] = useState(rules.examCountdown.title);
  const [examDaysInput, setExamDaysInput] = useState('30');

  const [goalModalVisible, setGoalModalVisible] = useState(false);
  const [goalInputHHMM, setGoalInputHHMM] = useState(() =>
    formatMinutesToHHMM(rules.dailyGoal.targetMinutes),
  );

  const [pomoPromptVisible, setPomoPromptVisible] = useState(false);
  const [pomoActivityInput, setPomoActivityInput] = useState(
    rules.pomodoro.activityLabel || 'Study',
  );
  const [pomoBlockNonEssential, setPomoBlockNonEssential] = useState(true);

  const missingCorePerms =
    !permissions.usageStats ||
    !permissions.overlay ||
    !permissions.accessibility ||
    !permissions.monitoringServiceRunning;

  const customFocusMins = Math.max(
    1,
    Math.min(360, parseInt(focusMinsInput.replace(/[^0-9]/g, ''), 10) || 25),
  );
  const customBreakMins = Math.max(
    1,
    Math.min(120, parseInt(breakMinsInput.replace(/[^0-9]/g, ''), 10) || 5),
  );
  const pomo = rules.pomodoro;

  const studyGoalMinutes = Math.max(1, rules.dailyGoal.targetMinutes);
  const studyMinutesToday = nativeSnapshot.studyMinutesToday;
  const goalProgress = Math.min(1, studyMinutesToday / studyGoalMinutes);

  const emergencyActive = nativeSnapshot.emergencyBreakActive &&
    nativeSnapshot.emergencyBreakUntilMs > Date.now();

  const saveExamCountdown = async () => {
    const trimmed = examTitleInput.trim();
    const days = Math.max(1, parseInt(examDaysInput, 10) || 30);
    await updateRules(prev => ({
      ...prev,
      examCountdown: {
        title: trimmed,
        targetEpochMs: trimmed ? Date.now() + days * 86_400_000 : 0,
      },
    }));
    setExamModalVisible(false);
  };

  const sundayWindowOpen =
    nativeSnapshot.sundayEditWindowOpen ??
    (isSundayPre4AmWindow() && !nativeSnapshot.timeTamperActive);
  const isGoalLocked =
    !sundayWindowOpen &&
    (nativeSnapshot.goalConfigured ?? rules.dailyGoal.targetMinutes !== 240);

  const openGoalModal = () => {
    if (isGoalLocked) {
      Alert.alert(
        'Goal Locked Until Sunday',
        'Once set, Daily Study Goal can only be updated on Sunday morning before 4:00 AM.',
      );
      return;
    }
    setGoalInputHHMM(formatMinutesToHHMM(rules.dailyGoal.targetMinutes));
    setGoalModalVisible(true);
  };

  const saveDailyStudyGoal = async () => {
    const parsedMinutes = parseHHMMToMinutes(goalInputHHMM);
    if (parsedMinutes === null) {
      Alert.alert(
        'Invalid Time Format',
        'Please enter daily study goal in HH:MM format (for example 04:30 for 4h 30m, up to 24:00).',
      );
      return;
    }
    await updateRules(prev => ({
      ...prev,
      dailyGoal: { targetMinutes: parsedMinutes },
    }));
    setGoalModalVisible(false);
  };

  const openStartPomodoroPrompt = () => {
    setPomoActivityInput(rules.pomodoro.activityLabel || 'Study');
    setPomoBlockNonEssential(rules.pomodoro.blockNonEssential ?? true);
    setPomoPromptVisible(true);
  };

  const confirmStartPomodoro = async () => {
    const focusMin = parseInt(focusMinsInput.replace(/[^0-9]/g, ''), 10);
    const brkMin = parseInt(breakMinsInput.replace(/[^0-9]/g, ''), 10);
    if (!focusMin || focusMin < 1 || focusMin > 360) {
      Alert.alert(
        'Invalid Focus Duration',
        'Enter Focus time between 1 and 360 minutes.',
      );
      return;
    }
    const validBreak = Number.isFinite(brkMin) && brkMin >= 1 && brkMin <= 120 ? brkMin : 5;
    const cleanActivity = pomoActivityInput.trim() || 'Study';
    setPomoPromptVisible(false);
    await startPomodoro(
      focusMin,
      validBreak,
      selectedSound,
      cleanActivity,
      pomoBlockNonEssential,
    );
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
      {/* Header & Live Shield Status */}
      <View style={styles.headerRow}>
        <View>
          <Text style={styles.brand}>TimeLock</Text>
          <Text style={styles.subtitle}>
            {nativeSnapshot.strictModeLocked
              ? 'Strict Mode Locked • Anti-Bypass Active'
              : nativeSnapshot.uninstallGuardArmed
              ? 'Uninstall Guard Active until Sunday < 4 AM'
              : permissions.monitoringServiceRunning
              ? 'Real-time Shield Active'
              : 'Protection Paused'}
          </Text>
        </View>
        <Pressable
          onPress={onOpenPermissions}
          style={[
            styles.healthChip,
            missingCorePerms ? styles.healthChipWarn : styles.healthChipOk,
          ]}>
          <View
            style={[
              styles.healthDot,
              {
                backgroundColor: missingCorePerms
                  ? COLORS.warning
                  : COLORS.primary,
              },
            ]}
          />
          <Text style={styles.healthChipText}>
            {missingCorePerms ? 'Setup Shield' : 'Health OK'}
          </Text>
        </Pressable>
      </View>

      {missingCorePerms && (
        <GlassCard variant="danger" style={styles.bannerCard}>
          <Text style={styles.bannerTitle}>Action Needed to Enforce Blocks</Text>
          <Text style={styles.bannerDesc}>
            Enable Usage Access, Display Over Apps, Accessibility, and start the
            foreground guard so blocked apps stay locked.
          </Text>
          <View style={styles.bannerActions}>
            <PrimaryButton
              label="Open Shield Setup"
              compact
              onPress={onOpenPermissions}
              style={styles.flexOne}
            />
            {permissions.usageStats && permissions.overlay && (
              <PrimaryButton
                label="Start Service"
                compact
                variant="secondary"
                onPress={ensureServiceStarted}
                style={styles.flexOne}
              />
            )}
          </View>
        </GlassCard>
      )}

      {nativeSnapshot.activeContextReason !== '' && (
        <GlassCard variant="primary" style={styles.contextBanner}>
          <Text style={styles.contextBadge}>CONTEXT AUTO-BLOCK ACTIVE</Text>
          <Text style={styles.contextReason}>
            {nativeSnapshot.activeContextReason}
          </Text>
        </GlassCard>
      )}

      {/* Exam / Goal Countdown Card */}
      <GlassCard>
        <View style={styles.cardHeaderRow}>
          <View style={styles.flexOne}>
            <Text style={styles.cardKicker}>TARGET EXAM / GOAL</Text>
            <Text style={styles.examTitle}>
              {rules.examCountdown.title || 'Set an Exam or Deadline'}
            </Text>
          </View>
          <View style={styles.examRight}>
            <Text style={styles.examCountdownText}>
              {formatExamDaysLeft(rules.examCountdown.targetEpochMs)}
            </Text>
            <Pressable
              onPress={() => {
                setExamTitleInput(rules.examCountdown.title);
                setExamModalVisible(true);
              }}>
              <Text style={styles.editLink}>Edit</Text>
            </Pressable>
          </View>
        </View>
      </GlassCard>

      {/* Quick Telemetry Row */}
      <View style={styles.metricsGrid}>
        <GlassCard style={styles.metricBox}>
          <Text style={styles.metricLabel}>Screen Time</Text>
          <Text style={styles.metricValue}>
            {formatDurationMs(todayUsage.totalScreenTimeMs)}
          </Text>
        </GlassCard>
        <GlassCard style={styles.metricBox}>
          <Text style={styles.metricLabel}>Unlocks Today</Text>
          <Text style={styles.metricValue}>{todayUsage.unlockCount}</Text>
        </GlassCard>
        <GlassCard style={styles.metricBox}>
          <Text style={styles.metricLabel}>App Caps</Text>
          <Text style={styles.metricValue}>
            {rules.appLimits.filter(l => l.enabled).length}
          </Text>
        </GlassCard>
      </View>

      {/* Pomodoro & Deep Work Timer + Ambient Audio */}
      <GlassCard>
        <View style={styles.cardHeaderRow}>
          <View>
            <Text style={styles.cardKicker}>DEEP WORK POMODORO</Text>
            <Text style={styles.cardTitle}>Focus Session & Ambient Audio</Text>
          </View>
        </View>

        <View style={styles.pomoCenter}>
          <LivePomodoroSection
            active={pomo.active}
            isBreak={pomo.isBreak}
            focusMinutes={pomo.active ? pomo.focusMinutes : customFocusMins}
            breakMinutes={pomo.active ? pomo.breakMinutes : customBreakMins}
            endsAtEpochMs={pomo.endsAtEpochMs}
          />
        </View>

        {!pomo.active && (
          <>
            <View style={styles.chipRow}>
              {POMODORO_PRESETS.map(item => {
                const isSelected =
                  customFocusMins === item.focus && customBreakMins === item.brk;
                return (
                  <Pressable
                    key={item.label}
                    onPress={() => {
                      setFocusMinsInput(String(item.focus));
                      setBreakMinsInput(String(item.brk));
                    }}
                    style={[
                      styles.choiceChip,
                      isSelected && styles.choiceChipActive,
                    ]}>
                    <Text
                      style={[
                        styles.choiceChipText,
                        isSelected && styles.choiceChipTextActive,
                      ]}>
                      {item.label} min
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <View style={styles.pomoTimeInputsRow}>
              <View style={styles.flexOne}>
                <Text style={styles.subLabel}>Focus Time (min)</Text>
                <TextInput
                  value={focusMinsInput}
                  onChangeText={setFocusMinsInput}
                  keyboardType="number-pad"
                  placeholder="25"
                  placeholderTextColor={COLORS.textMuted}
                  maxLength={3}
                  style={styles.input}
                />
              </View>
              <View style={styles.flexOne}>
                <Text style={styles.subLabel}>Break Time (min)</Text>
                <TextInput
                  value={breakMinsInput}
                  onChangeText={setBreakMinsInput}
                  keyboardType="number-pad"
                  placeholder="5"
                  placeholderTextColor={COLORS.textMuted}
                  maxLength={3}
                  style={styles.input}
                />
              </View>
            </View>

            <Text style={styles.subLabel}>Offline Ambient Sound</Text>
            <View style={styles.chipRow}>
              {AMBIENT_OPTIONS.map(opt => (
                <Pressable
                  key={opt.key}
                  onPress={() => setSelectedSound(opt.key)}
                  style={[
                    styles.choiceChip,
                    selectedSound === opt.key && styles.choiceChipActive,
                  ]}>
                  <Text
                    style={[
                      styles.choiceChipText,
                      selectedSound === opt.key && styles.choiceChipTextActive,
                    ]}>
                    {opt.label}
                  </Text>
                </Pressable>
              ))}
            </View>
          </>
        )}

        {pomo.active && (
          <View style={styles.pomoActiveBanner}>
            <Text style={styles.pomoActiveTitle}>
              Focusing on: {pomo.activityLabel || 'Study'}
            </Text>
            <Text style={styles.pomoActiveSub}>
              {(pomo.blockNonEssential ?? true)
                ? 'Only Phone, Contacts, Notes, Calculator, PDF Reader & WhatsApp open'
                : 'Blocking limited apps only'}
            </Text>
          </View>
        )}

        <View style={styles.pomoActions}>
          {pomo.active ? (
            <PrimaryButton
              label="End Focus Session"
              variant="danger"
              onPress={stopPomodoro}
            />
          ) : (
            <PrimaryButton
              label={`Start ${customFocusMins}m Deep Work`}
              onPress={openStartPomodoroPrompt}
            />
          )}
        </View>
      </GlassCard>

      {/* Daily Study Goal & Focus Tree */}
      <GlassCard>
        <View style={styles.studyRow}>
          <FocusTreeSvg
            progressRatio={goalProgress}
            streakDays={nativeSnapshot.studyStreakDays}
          />
          <View style={styles.studyDetails}>
            <Text style={styles.cardKicker}>DAILY STUDY GOAL</Text>
            <Text style={styles.studyFraction}>
              {formatMinutesCompact(studyMinutesToday)} /{' '}
              {formatMinutesCompact(studyGoalMinutes)}
            </Text>
            <Text style={styles.studyHint}>
              Completed Pomodoro cycles & scheduled study sessions automatically
              grow your streak tree.
            </Text>
            <View style={styles.progressTrack}>
              <View
                style={[
                  styles.progressFill,
                  { width: `${Math.round(goalProgress * 100)}%` },
                ]}
              />
            </View>
            <PrimaryButton
              label={`Goal: ${formatMinutesToHHMM(studyGoalMinutes)} (Type HH:MM)`}
              compact
              variant="secondary"
              onPress={openGoalModal}
              style={styles.goalButton}
            />
          </View>
        </View>
      </GlassCard>

      {/* Quick 5-Minute Emergency Break */}
      <GlassCard variant={emergencyActive ? 'primary' : 'default'}>
        <View style={styles.cardHeaderRow}>
          <View style={styles.flexOne}>
            <Text style={styles.cardKicker}>URGENT OTP / PAYMENT PAUSE</Text>
            <Text style={styles.cardTitle}>5-Min Emergency Break</Text>
            <LiveEmergencyDescription
              emergencyBreakActive={nativeSnapshot.emergencyBreakActive}
              emergencyBreakUntilMs={nativeSnapshot.emergencyBreakUntilMs}
              remainingToday={nativeSnapshot.remainingEmergencyBreaksToday}
            />
          </View>
          <PrimaryButton
            label={emergencyActive ? 'Active' : 'Use 5m'}
            compact
            variant={
              nativeSnapshot.remainingEmergencyBreaksToday > 0 && !emergencyActive
                ? 'danger'
                : 'secondary'
            }
            disabled={
              emergencyActive ||
              nativeSnapshot.remainingEmergencyBreaksToday <= 0
            }
            onPress={triggerEmergencyBreak}
          />
        </View>
      </GlassCard>

      {/* Recent Deep Work Focus History */}
      <GlassCard>
        <View style={styles.cardHeaderRow}>
          <View style={styles.flexOne}>
            <Text style={styles.cardKicker}>FOCUS LOG</Text>
            <Text style={styles.cardTitle}>Recent Focus History</Text>
          </View>
          <Text style={styles.historyCountText}>
            {focusHistory.length} logged
          </Text>
        </View>
        {focusHistory.length === 0 ? (
          <Text style={styles.emptyHistoryText}>
            No focus sessions recorded yet. Start a Deep Work session and tell
            TimeLock what you are studying or working on.
          </Text>
        ) : (
          <View style={styles.historyList}>
            {focusHistory.slice(0, 5).map(entry => (
              <View key={entry.id} style={styles.historyRow}>
                <View style={styles.flexOne}>
                  <Text style={styles.historyLabel}>{entry.activityLabel}</Text>
                  <Text style={styles.historyMeta}>
                    {entry.dateKey} • {formatTimestampClock(entry.startedAtMs)} –{' '}
                    {formatTimestampClock(entry.endedAtMs)} • {entry.focusMode}
                  </Text>
                </View>
                <View style={styles.historyRight}>
                  <Text style={styles.historyDuration}>
                    {entry.durationMinutes}m
                  </Text>
                  <Text
                    style={
                      entry.completed
                        ? styles.historyStatusDone
                        : styles.historyStatusEarly
                    }>
                    {entry.completed ? 'DONE' : 'STOPPED'}
                  </Text>
                </View>
              </View>
            ))}
          </View>
        )}
      </GlassCard>

      {/* Daily Study Goal HH:MM Modal */}
      <Modal
        visible={goalModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setGoalModalVisible(false)}>
        <View style={styles.modalBackdrop}>
          <GlassCard variant="elevated" style={styles.modalCard}>
            <Text style={styles.modalTitle}>Set Daily Study Goal (HH:MM)</Text>
            <Text style={styles.modalLabel}>
              Type your daily target in HH:MM (e.g., 04:30 for 4h 30m)
            </Text>
            <TextInput
              value={goalInputHHMM}
              onChangeText={setGoalInputHHMM}
              placeholder="04:30"
              placeholderTextColor={COLORS.textMuted}
              keyboardType="numbers-and-punctuation"
              maxLength={5}
              style={styles.input}
            />
            <View style={styles.chipRow}>
              {GOAL_QUICK_PRESETS.map(presetHHMM => (
                <Pressable
                  key={presetHHMM}
                  onPress={() => setGoalInputHHMM(presetHHMM)}
                  style={[
                    styles.choiceChip,
                    goalInputHHMM === presetHHMM && styles.choiceChipActive,
                  ]}>
                  <Text
                    style={[
                      styles.choiceChipText,
                      goalInputHHMM === presetHHMM &&
                        styles.choiceChipTextActive,
                    ]}>
                    {presetHHMM}
                  </Text>
                </Pressable>
              ))}
            </View>
            <View style={styles.modalActions}>
              <PrimaryButton
                label="Cancel"
                variant="secondary"
                compact
                onPress={() => setGoalModalVisible(false)}
                style={styles.flexOne}
              />
              <PrimaryButton
                label="Save Goal"
                compact
                onPress={saveDailyStudyGoal}
                style={styles.flexOne}
              />
            </View>
          </GlassCard>
        </View>
      </Modal>

      {/* Deep Work Activity Prompt Modal */}
      <Modal
        visible={pomoPromptVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setPomoPromptVisible(false)}>
        <View style={styles.modalBackdrop}>
          <GlassCard variant="elevated" style={styles.modalCard}>
            <Text style={styles.modalTitle}>What are you focusing on?</Text>
            <Text style={styles.modalLabel}>
              Pick duration & tag this session for your history
            </Text>
            <View style={styles.pomoTimeInputsRow}>
              <View style={styles.flexOne}>
                <Text style={styles.modalLabel}>Focus (min)</Text>
                <TextInput
                  value={focusMinsInput}
                  onChangeText={setFocusMinsInput}
                  keyboardType="number-pad"
                  placeholder="25"
                  placeholderTextColor={COLORS.textMuted}
                  maxLength={3}
                  style={styles.input}
                />
              </View>
              <View style={styles.flexOne}>
                <Text style={styles.modalLabel}>Break (min)</Text>
                <TextInput
                  value={breakMinsInput}
                  onChangeText={setBreakMinsInput}
                  keyboardType="number-pad"
                  placeholder="5"
                  placeholderTextColor={COLORS.textMuted}
                  maxLength={3}
                  style={styles.input}
                />
              </View>
            </View>
            <View style={styles.chipRow}>
              {FOCUS_ACTIVITY_SUGGESTIONS.map(tag => (
                <Pressable
                  key={tag}
                  onPress={() => setPomoActivityInput(tag)}
                  style={[
                    styles.choiceChip,
                    pomoActivityInput.trim() === tag && styles.choiceChipActive,
                  ]}>
                  <Text
                    style={[
                      styles.choiceChipText,
                      pomoActivityInput.trim() === tag &&
                        styles.choiceChipTextActive,
                    ]}>
                    {tag}
                  </Text>
                </Pressable>
              ))}
            </View>
            <TextInput
              value={pomoActivityInput}
              onChangeText={setPomoActivityInput}
              placeholder="e.g., Study Maths, Coding Project, Exam Prep"
              placeholderTextColor={COLORS.textMuted}
              style={styles.input}
            />
            <View style={styles.promptSwitchRow}>
              <View style={styles.flexOne}>
                <Text style={styles.promptSwitchTitle}>
                  Block All Non-Essential Apps
                </Text>
                <Text style={styles.promptSwitchDesc}>
                  Blocks all other apps automatically; allows only Phone,
                  Contacts, Notes, Calculator, PDF Reader & WhatsApp.
                </Text>
              </View>
              <Switch
                value={pomoBlockNonEssential}
                onValueChange={setPomoBlockNonEssential}
                trackColor={{ false: COLORS.border, true: COLORS.primaryMuted }}
                thumbColor={
                  pomoBlockNonEssential ? COLORS.primary : COLORS.textSecondary
                }
              />
            </View>
            <View style={styles.modalActions}>
              <PrimaryButton
                label="Cancel"
                variant="secondary"
                compact
                onPress={() => setPomoPromptVisible(false)}
                style={styles.flexOne}
              />
              <PrimaryButton
                label="Start Focus"
                compact
                onPress={confirmStartPomodoro}
                style={styles.flexOne}
              />
            </View>
          </GlassCard>
        </View>
      </Modal>

      {/* Exam Countdown Modal */}
      <Modal
        visible={examModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setExamModalVisible(false)}>
        <View style={styles.modalBackdrop}>
          <GlassCard variant="elevated" style={styles.modalCard}>
            <Text style={styles.modalTitle}>Set Target Exam / Goal</Text>
            <Text style={styles.modalLabel}>Goal Name</Text>
            <TextInput
              value={examTitleInput}
              onChangeText={setExamTitleInput}
              placeholder="e.g., GATE CS 2027, Semester Finals"
              placeholderTextColor={COLORS.textMuted}
              style={styles.input}
            />
            <Text style={styles.modalLabel}>Days Until Target</Text>
            <TextInput
              value={examDaysInput}
              onChangeText={setExamDaysInput}
              keyboardType="number-pad"
              placeholder="30"
              placeholderTextColor={COLORS.textMuted}
              style={styles.input}
            />
            <View style={styles.modalActions}>
              <PrimaryButton
                label="Cancel"
                variant="secondary"
                compact
                onPress={() => setExamModalVisible(false)}
                style={styles.flexOne}
              />
              <PrimaryButton
                label="Save Goal"
                compact
                onPress={saveExamCountdown}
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
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  brand: {
    color: COLORS.textPrimary,
    fontSize: 26,
    fontWeight: '800',
    letterSpacing: -0.4,
  },
  subtitle: {
    color: COLORS.textSecondary,
    fontSize: 12,
    marginTop: 2,
  },
  healthChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: RADII.pill,
    borderWidth: 1,
  },
  healthChipOk: {
    backgroundColor: COLORS.primaryMuted,
    borderColor: 'rgba(29, 185, 84, 0.45)',
  },
  healthChipWarn: {
    backgroundColor: COLORS.warningMuted,
    borderColor: 'rgba(245, 158, 11, 0.45)',
  },
  healthDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  healthChipText: {
    color: COLORS.textPrimary,
    fontSize: 12,
    fontWeight: '700',
  },
  bannerCard: {
    gap: SPACING.sm,
  },
  bannerTitle: {
    color: COLORS.danger,
    fontSize: 15,
    fontWeight: '700',
  },
  bannerDesc: {
    color: COLORS.textSecondary,
    fontSize: 12,
    lineHeight: 18,
  },
  bannerActions: {
    flexDirection: 'row',
    gap: SPACING.sm,
    marginTop: 4,
  },
  contextBanner: {
    paddingVertical: SPACING.md,
  },
  contextBadge: {
    color: COLORS.primary,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1,
  },
  contextReason: {
    color: COLORS.textPrimary,
    fontSize: 14,
    fontWeight: '700',
    marginTop: 2,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: SPACING.md,
  },
  cardKicker: {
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
  examTitle: {
    color: COLORS.textPrimary,
    fontSize: 16,
    fontWeight: '700',
    marginTop: 3,
  },
  examRight: {
    alignItems: 'flex-end',
  },
  examCountdownText: {
    color: COLORS.primary,
    fontSize: 16,
    fontWeight: '800',
  },
  editLink: {
    color: COLORS.textSecondary,
    fontSize: 12,
    marginTop: 4,
    textDecorationLine: 'underline',
  },
  metricsGrid: {
    flexDirection: 'row',
    gap: SPACING.sm,
  },
  metricBox: {
    flex: 1,
    padding: SPACING.md,
    alignItems: 'center',
  },
  metricLabel: {
    color: COLORS.textSecondary,
    fontSize: 11,
    fontWeight: '600',
  },
  metricValue: {
    color: COLORS.textPrimary,
    fontSize: 18,
    fontWeight: '800',
    marginTop: 4,
  },
  pomoCenter: {
    alignItems: 'center',
    marginVertical: SPACING.lg,
  },
  subLabel: {
    color: COLORS.textSecondary,
    fontSize: 12,
    fontWeight: '600',
    marginTop: SPACING.md,
    marginBottom: 6,
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.sm,
  },
  choiceChip: {
    backgroundColor: COLORS.surfaceElevated,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADII.pill,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  choiceChipActive: {
    backgroundColor: COLORS.primaryMuted,
    borderColor: COLORS.primary,
  },
  choiceChipText: {
    color: COLORS.textSecondary,
    fontSize: 12,
    fontWeight: '700',
  },
  choiceChipTextActive: {
    color: COLORS.primary,
  },
  pomoActions: {
    marginTop: SPACING.lg,
  },
  studyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.lg,
  },
  studyDetails: {
    flex: 1,
    gap: 6,
  },
  studyFraction: {
    color: COLORS.textPrimary,
    fontSize: 20,
    fontWeight: '800',
  },
  studyHint: {
    color: COLORS.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
  progressTrack: {
    height: 7,
    backgroundColor: COLORS.surfaceElevated,
    borderRadius: RADII.pill,
    overflow: 'hidden',
    marginTop: 2,
  },
  progressFill: {
    height: '100%',
    backgroundColor: COLORS.primary,
    borderRadius: RADII.pill,
  },
  goalButton: {
    marginTop: 4,
  },
  emergencyDesc: {
    color: COLORS.textSecondary,
    fontSize: 12,
    marginTop: 4,
  },
  flexOne: {
    flex: 1,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.72)',
    justifyContent: 'center',
    padding: SPACING.xl,
  },
  modalCard: {
    gap: SPACING.sm,
  },
  modalTitle: {
    color: COLORS.textPrimary,
    fontSize: 18,
    fontWeight: '800',
    marginBottom: 4,
  },
  modalLabel: {
    color: COLORS.textSecondary,
    fontSize: 12,
    fontWeight: '600',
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
  modalActions: {
    flexDirection: 'row',
    gap: SPACING.sm,
    marginTop: SPACING.sm,
  },
  pomoActiveBanner: {
    backgroundColor: COLORS.primaryMuted,
    borderRadius: RADII.md,
    borderWidth: 1,
    borderColor: 'rgba(29, 185, 84, 0.35)',
    padding: SPACING.md,
    marginTop: SPACING.sm,
  },
  pomoActiveTitle: {
    color: COLORS.textPrimary,
    fontSize: 13,
    fontWeight: '700',
  },
  pomoActiveSub: {
    color: COLORS.primary,
    fontSize: 11,
    fontWeight: '600',
    marginTop: 2,
  },
  historyCountText: {
    color: COLORS.textMuted,
    fontSize: 12,
    fontWeight: '700',
  },
  emptyHistoryText: {
    color: COLORS.textSecondary,
    fontSize: 12,
    lineHeight: 17,
    marginTop: SPACING.sm,
  },
  historyList: {
    marginTop: SPACING.md,
    gap: SPACING.sm,
  },
  historyRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: SPACING.sm,
    backgroundColor: COLORS.surfaceElevated,
    borderRadius: RADII.md,
    padding: SPACING.md,
  },
  historyLabel: {
    color: COLORS.textPrimary,
    fontSize: 14,
    fontWeight: '700',
  },
  historyMeta: {
    color: COLORS.textSecondary,
    fontSize: 11,
    marginTop: 2,
  },
  historyRight: {
    alignItems: 'flex-end',
  },
  historyDuration: {
    color: COLORS.primary,
    fontSize: 13,
    fontWeight: '800',
  },
  historyStatusDone: {
    color: COLORS.primary,
    fontSize: 10,
    fontWeight: '800',
    marginTop: 2,
  },
  historyStatusEarly: {
    color: COLORS.textMuted,
    fontSize: 10,
    fontWeight: '700',
    marginTop: 2,
  },
  promptSwitchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.md,
    backgroundColor: COLORS.surfaceElevated,
    borderRadius: RADII.md,
    padding: SPACING.md,
    marginTop: 4,
  },
  promptSwitchTitle: {
    color: COLORS.textPrimary,
    fontSize: 13,
    fontWeight: '700',
  },
  promptSwitchDesc: {
    color: COLORS.textSecondary,
    fontSize: 11,
    lineHeight: 16,
    marginTop: 2,
  },
  pomoTimeInputsRow: {
    flexDirection: 'row',
    gap: SPACING.sm,
    marginTop: 4,
  },
});
