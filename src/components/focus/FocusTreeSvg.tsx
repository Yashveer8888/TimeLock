import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Ellipse, Path, Rect } from 'react-native-svg';
import { COLORS, SPACING } from '../../theme/colors';

interface FocusTreeSvgProps {
  progressRatio: number; // 0..1 of daily study goal
  streakDays: number;
}

export const FocusTreeSvg: React.FC<FocusTreeSvgProps> = ({
  progressRatio,
  streakDays,
}) => {
  const clamped = Math.max(0, Math.min(1, progressRatio));
  const stage =
    clamped >= 0.9
      ? 'Full Focus Canopy'
      : clamped >= 0.5
      ? 'Growing Focus Tree'
      : clamped >= 0.15
      ? 'Sprouting Sapling'
      : 'Plant Today’s Seed';

  const canopyScale = 0.45 + clamped * 0.65;

  return (
    <View style={styles.container}>
      <Svg width={92} height={92} viewBox="0 0 100 100">
        {/* Ground shadow */}
        <Ellipse cx={50} cy={88} rx={30} ry={6} fill="#1F252E" />
        {/* Trunk */}
        <Rect x={46} y={54} width={8} height={34} rx={3} fill="#7C5A3C" />
        {/* Left & Right Branches */}
        {clamped >= 0.25 && (
          <Path
            d="M50 68 L36 56 M50 62 L64 52"
            stroke="#7C5A3C"
            strokeWidth={4}
            strokeLinecap="round"
          />
        )}
        {/* Canopy layers scaled by progress */}
        <Circle
          cx={50}
          cy={46}
          r={18 * canopyScale}
          fill="#15803D"
          opacity={0.9}
        />
        {clamped >= 0.2 && (
          <>
            <Circle
              cx={36}
              cy={50}
              r={13 * canopyScale}
              fill={COLORS.primary}
              opacity={0.88}
            />
            <Circle
              cx={64}
              cy={50}
              r={13 * canopyScale}
              fill={COLORS.primary}
              opacity={0.88}
            />
          </>
        )}
        {clamped >= 0.5 && (
          <Circle
            cx={50}
            cy={31}
            r={14 * canopyScale}
            fill="#22C55E"
            opacity={0.95}
          />
        )}
        {/* Streak golden firefly dots when goal is healthy */}
        {streakDays > 0 && (
          <>
            <Circle cx={28} cy={32} r={2.2} fill="#F59E0B" />
            <Circle cx={72} cy={36} r={2.2} fill="#F59E0B" />
          </>
        )}
      </Svg>
      <Text style={styles.stageLabel}>{stage}</Text>
      <Text style={styles.streakLabel}>
        {streakDays} day{streakDays === 1 ? '' : 's'} streak
      </Text>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    alignItems: 'center',
    gap: 2,
  },
  stageLabel: {
    marginTop: SPACING.xs,
    color: COLORS.textPrimary,
    fontSize: 12,
    fontWeight: '700',
  },
  streakLabel: {
    color: COLORS.primary,
    fontSize: 11,
    fontWeight: '600',
  },
});
