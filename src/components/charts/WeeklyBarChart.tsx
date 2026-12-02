import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import Svg, { Line, Rect, Text as SvgText } from 'react-native-svg';
import { COLORS, SPACING } from '../../theme/colors';
import type { WeeklyUsageDay } from '../../types/timelock';
import { formatDurationMs } from '../../utils/formatters';

interface WeeklyBarChartProps {
  days: WeeklyUsageDay[];
  width?: number;
  height?: number;
  selectedDateKey?: string;
  onSelectDay?: (day: WeeklyUsageDay) => void;
}

export const WeeklyBarChart: React.FC<WeeklyBarChartProps> = ({
  days,
  width = 320,
  height = 175,
  selectedDateKey,
  onSelectDay,
}) => {
  if (days.length === 0) {
    return (
      <View style={styles.emptyBox}>
        <Text style={styles.emptyText}>No usage records yet</Text>
      </View>
    );
  }

  const isCompactMonth = days.length > 10;
  const chartWidth = isCompactMonth ? Math.max(width, days.length * 36) : width;
  const paddingTop = 20;
  const paddingBottom = 28;
  const paddingHorizontal = 12;
  const chartHeight = height - paddingTop - paddingBottom;
  const usableWidth = chartWidth - paddingHorizontal * 2;
  const maxMs = Math.max(60 * 60_000, ...days.map(d => d.totalTimeMs));
  const slotWidth = usableWidth / days.length;
  const barWidth = isCompactMonth
    ? Math.min(20, Math.max(12, slotWidth * 0.56))
    : Math.min(26, Math.max(12, slotWidth * 0.52));

  const svgContent = (
    <Svg width={chartWidth} height={height}>
      {[0.25, 0.5, 0.75, 1].map(ratio => {
        const y = paddingTop + chartHeight * (1 - ratio);
        return (
          <Line
            key={ratio}
            x1={paddingHorizontal}
            y1={y}
            x2={chartWidth - paddingHorizontal}
            y2={y}
            stroke={COLORS.borderSubtle}
            strokeDasharray="3,4"
            strokeWidth={1}
          />
        );
      })}

      {days.map((day, idx) => {
        const ratio = Math.min(1, day.totalTimeMs / maxMs);
        const barHeight = Math.max(4, ratio * chartHeight);
        const slotX = paddingHorizontal + idx * slotWidth;
        const x = slotX + (slotWidth - barWidth) / 2;
        const y = paddingTop + chartHeight - barHeight;
        const isSelected = selectedDateKey ? day.dateKey === selectedDateKey : false;
        const isLast = idx === days.length - 1;
        const isHighlighted = isSelected || (!selectedDateKey && isLast);
        const fill = isHighlighted ? COLORS.primary : '#2A6B4A';
        const bottomLabel = isCompactMonth
          ? day.dayOfMonth || day.dateKey.slice(-2)
          : day.dayLabel;

        return (
          <React.Fragment key={day.dateKey}>
            <Rect
              x={x}
              y={y}
              width={barWidth}
              height={barHeight}
              rx={6}
              ry={6}
              fill={fill}
              stroke={isSelected ? COLORS.textPrimary : 'transparent'}
              strokeWidth={isSelected ? 1.2 : 0}
            />
            {day.totalTimeMs > 0 && (
              <SvgText
                x={x + barWidth / 2}
                y={Math.max(12, y - 5)}
                fontSize={isCompactMonth ? '8' : '9'}
                fill={isHighlighted ? COLORS.textPrimary : COLORS.textSecondary}
                textAnchor="middle">
                {formatDurationMs(day.totalTimeMs).split(' ')[0]}
              </SvgText>
            )}
            <SvgText
              x={x + barWidth / 2}
              y={height - 8}
              fontSize={isCompactMonth ? '10' : '11'}
              fontWeight={isHighlighted ? '700' : '500'}
              fill={isHighlighted ? COLORS.primary : COLORS.textSecondary}
              textAnchor="middle">
              {bottomLabel}
            </SvgText>
            {onSelectDay && (
              <Rect
                x={slotX}
                y={0}
                width={slotWidth}
                height={height}
                fill="transparent"
                onPress={() => onSelectDay(day)}
              />
            )}
          </React.Fragment>
        );
      })}
    </Svg>
  );

  return (
    <View style={styles.container}>
      {isCompactMonth ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          {svgContent}
        </ScrollView>
      ) : (
        svgContent
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    alignItems: 'center',
    paddingVertical: SPACING.xs,
  },
  emptyBox: {
    height: 140,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyText: {
    color: COLORS.textSecondary,
    fontSize: 13,
  },
});
