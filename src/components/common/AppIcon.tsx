import React from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import { COLORS, RADII } from '../../theme/colors';

interface AppIconProps {
  iconBase64?: string;
  appName: string;
  size?: number;
}

export const AppIcon: React.FC<AppIconProps> = React.memo(({
  iconBase64,
  appName,
  size = 40,
}) => {
  if (iconBase64 && iconBase64.startsWith('data:image')) {
    return (
      <Image
        source={{ uri: iconBase64 }}
        fadeDuration={0}
        style={[
          styles.image,
          { width: size, height: size, borderRadius: Math.round(size * 0.25) },
        ]}
      />
    );
  }

  const initial = appName.trim().slice(0, 1).toUpperCase() || '?';
  return (
    <View
      style={[
        styles.fallback,
        {
          width: size,
          height: size,
          borderRadius: Math.round(size * 0.25),
        },
      ]}>
      <Text style={[styles.fallbackText, { fontSize: Math.round(size * 0.42) }]}>
        {initial}
      </Text>
    </View>
  );
});

const styles = StyleSheet.create({
  image: {
    backgroundColor: COLORS.surfaceElevated,
  },
  fallback: {
    backgroundColor: COLORS.surfaceElevated,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADII.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fallbackText: {
    color: COLORS.textPrimary,
    fontWeight: '700',
  },
});
