import React from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { COLORS, RADII, SPACING } from '../../theme/colors';

interface GlassCardProps {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  variant?: 'default' | 'danger' | 'primary' | 'elevated';
}

export const GlassCard: React.FC<GlassCardProps> = React.memo(({
  children,
  style,
  variant = 'default',
}) => {
  return (
    <View
      style={[
        styles.card,
        variant === 'elevated' && styles.elevated,
        variant === 'danger' && styles.danger,
        variant === 'primary' && styles.primary,
        style,
      ]}>
      {children}
    </View>
  );
});

const styles = StyleSheet.create({
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: RADII.lg,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: SPACING.lg,
  },
  elevated: {
    backgroundColor: COLORS.surfaceElevated,
  },
  danger: {
    borderColor: 'rgba(255, 77, 77, 0.45)',
    backgroundColor: 'rgba(255, 77, 77, 0.08)',
  },
  primary: {
    borderColor: 'rgba(29, 185, 84, 0.45)',
    backgroundColor: 'rgba(29, 185, 84, 0.08)',
  },
});
