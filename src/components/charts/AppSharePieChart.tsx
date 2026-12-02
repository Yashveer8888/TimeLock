import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, G, Text as SvgText } from 'react-native-svg';
import { COLORS, SPACING } from '../../theme/colors';
import type { AppUsageEntry } from '../../types/timelock';
import { formatDurationMs } from '../../utils/formatters';

interface AppSharePieChartProps {
  apps: AppUsageEntry[];
  totalMs: number;
  centerLabel?: string;
}

const SLICE_PALETTE = [
  '#1DB954',
  '#38BDF8',
  '#F59E0B',
  '#FF4D4D',
  '#A78BFA',
  '#6B7280',
];

export const AppSharePieChart: React.FC<AppSharePieChartProps> = React.memo(({
  apps,
  totalMs,
  centerLabel = 'Screen',
}) => {
  const top = apps.slice(0, 5);
  const topSum = top.reduce((acc, item) => acc + item.totalTimeMs, 0);
  const otherMs = Math.max(0, totalMs - topSum);

  const segments = [
    ...top.map((item, idx) => ({
      key: item.packageName,
      label: item.appName,
      valueMs: item.totalTimeMs,
      color: SLICE_PALETTE[idx % SLICE_PALETTE.length],
    })),
    ...(otherMs > 0
      ? [
          {
            key: '__other__',
            label: 'Other Apps',
            valueMs: otherMs,
            color: SLICE_PALETTE[5],
          },
        ]
      : []),
  ].filter(s => s.valueMs > 0);

  if (segments.length === 0 || totalMs <= 0) {
    return (
      <View style={styles.emptyBox}>
        <Text style={styles.emptyText}>No app usage breakdown today</Text>
      </View>
    );
  }

  const size = 148;
  const strokeWidth = 22;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;

  let cumulativePercent = 0;

  return (
    <View style={styles.row}>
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
          {segments.map(seg => {
            const fraction = seg.valueMs / totalMs;
            const dashLength = Math.max(0, fraction * circumference - 2);
            const dashOffset = -cumulativePercent * circumference;
            cumulativePercent += fraction;

            return (
              <Circle
                key={seg.key}
                cx={size / 2}
                cy={size / 2}
                r={radius}
                stroke={seg.color}
                strokeWidth={strokeWidth}
                strokeDasharray={`${dashLength} ${circumference}`}
                strokeDashoffset={dashOffset}
                strokeLinecap="butt"
                fill="transparent"
              />
            );
          })}
        </G>
        <SvgText
          x={size / 2}
          y={size / 2 - 2}
          fontSize="14"
          fontWeight="700"
          fill={COLORS.textPrimary}
          textAnchor="middle">
          {formatDurationMs(totalMs)}
        </SvgText>
        <SvgText
          x={size / 2}
          y={size / 2 + 14}
          fontSize="10"
          fill={COLORS.textSecondary}
          textAnchor="middle">
          {centerLabel}
        </SvgText>
      </Svg>

      <View style={styles.legend}>
        {segments.map(seg => {
          const pct = Math.round((seg.valueMs / totalMs) * 100);
          return (
            <View key={seg.key} style={styles.legendRow}>
              <View style={[styles.dot, { backgroundColor: seg.color }]} />
              <Text style={styles.legendLabel} numberOfLines={1}>
                {seg.label}
              </Text>
              <Text style={styles.legendPct}>{pct}%</Text>
            </View>
          );
        })}
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.lg,
  },
  legend: {
    flex: 1,
    gap: 8,
  },
  legendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  dot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  legendLabel: {
    flex: 1,
    color: COLORS.textPrimary,
    fontSize: 12,
    fontWeight: '600',
  },
  legendPct: {
    color: COLORS.textSecondary,
    fontSize: 12,
    fontWeight: '600',
  },
  emptyBox: {
    height: 130,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyText: {
    color: COLORS.textSecondary,
    fontSize: 13,
  },
});
