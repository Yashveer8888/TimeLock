import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, G } from 'react-native-svg';
import { COLORS } from '../../theme/colors';
import { formatCountdownClock } from '../../utils/formatters';

interface PomodoroRingProps {
  remainingMs: number;
  totalMs: number;
  isBreak: boolean;
  active: boolean;
}

export const PomodoroRing: React.FC<PomodoroRingProps> = ({
  remainingMs,
  totalMs,
  isBreak,
  active,
}) => {
  const size = 166;
  const strokeWidth = 10;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;

  const progress =
    totalMs > 0 ? Math.max(0, Math.min(1, remainingMs / totalMs)) : 1;
  const strokeDashoffset = circumference * (1 - progress);
  const ringColor = !active
    ? COLORS.border
    : isBreak
    ? COLORS.info
    : COLORS.primary;

  return (
    <View style={styles.wrapper}>
      <Svg width={size} height={size}>
        <G rotation="-90" origin={`${size / 2}, ${size / 2}`}>
          <Circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            stroke={COLORS.surfaceElevated}
            strokeWidth={strokeWidth}
            fill="transparent"
          />
          <Circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            stroke={ringColor}
            strokeWidth={strokeWidth}
            strokeDasharray={`${circumference} ${circumference}`}
            strokeDashoffset={strokeDashoffset}
            strokeLinecap="round"
            fill="transparent"
          />
        </G>
      </Svg>

      <View style={styles.centerContent}>
        <Text style={[styles.phaseText, { color: ringColor }]}>
          {!active ? 'READY' : isBreak ? 'BREAK' : 'DEEP WORK'}
        </Text>
        <Text style={styles.timeText}>
          {formatCountdownClock(active ? remainingMs : totalMs)}
        </Text>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  wrapper: {
    width: 166,
    height: 166,
    alignItems: 'center',
    justifyContent: 'center',
  },
  centerContent: {
    position: 'absolute',
    alignItems: 'center',
  },
  phaseText: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1.1,
  },
  timeText: {
    marginTop: 4,
    color: COLORS.textPrimary,
    fontSize: 30,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
});
