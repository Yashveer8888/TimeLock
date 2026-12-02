import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { COLORS, RADII, SPACING } from '../../theme/colors';
import { PrimaryButton } from './PrimaryButton';

interface PermissionRowProps {
  title: string;
  description: string;
  granted: boolean;
  required?: boolean;
  actionLabel?: string;
  onPressGrant: () => void;
}

export const PermissionRow: React.FC<PermissionRowProps> = ({
  title,
  description,
  granted,
  required = true,
  actionLabel = 'Enable',
  onPressGrant,
}) => {
  return (
    <View style={styles.container}>
      <View style={styles.textColumn}>
        <View style={styles.titleRow}>
          <Text style={styles.title}>{title}</Text>
          <View
            style={[
              styles.badge,
              granted ? styles.badgeGranted : required ? styles.badgeMissing : styles.badgeOptional,
            ]}>
            <Text
              style={[
                styles.badgeText,
                granted
                  ? styles.badgeTextGranted
                  : required
                  ? styles.badgeTextMissing
                  : styles.badgeTextOptional,
              ]}>
              {granted ? 'ACTIVE' : required ? 'REQUIRED' : 'OPTIONAL'}
            </Text>
          </View>
        </View>
        <Text style={styles.description}>{description}</Text>
      </View>

      {!granted && (
        <PrimaryButton
          label={actionLabel}
          onPress={onPressGrant}
          compact
          variant={required ? 'primary' : 'secondary'}
          style={styles.button}
        />
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADII.md,
    padding: SPACING.md,
    gap: SPACING.md,
  },
  textColumn: {
    flex: 1,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    flexWrap: 'wrap',
  },
  title: {
    color: COLORS.textPrimary,
    fontSize: 14,
    fontWeight: '700',
  },
  badge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: RADII.pill,
  },
  badgeGranted: {
    backgroundColor: COLORS.primaryMuted,
  },
  badgeMissing: {
    backgroundColor: COLORS.dangerMuted,
  },
  badgeOptional: {
    backgroundColor: COLORS.surfaceElevated,
  },
  badgeText: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  badgeTextGranted: {
    color: COLORS.primary,
  },
  badgeTextMissing: {
    color: COLORS.danger,
  },
  badgeTextOptional: {
    color: COLORS.textSecondary,
  },
  description: {
    marginTop: 4,
    color: COLORS.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
  button: {
    minWidth: 74,
  },
});
