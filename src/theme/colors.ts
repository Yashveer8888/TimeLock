/**
 * Strict Dark Mode design tokens for TimeLock.
 */
export const COLORS = {
  background: '#0D0F12',
  surface: '#161A20',
  surfaceElevated: '#1F252E',
  surfaceMuted: '#12151A',
  border: '#262C36',
  borderSubtle: '#1D222A',

  primary: '#1DB954',
  primaryMuted: 'rgba(29, 185, 84, 0.16)',
  primaryPressed: '#179E46',

  danger: '#FF4D4D',
  dangerMuted: 'rgba(255, 77, 77, 0.16)',

  warning: '#F59E0B',
  warningMuted: 'rgba(245, 158, 11, 0.16)',

  info: '#38BDF8',
  infoMuted: 'rgba(56, 189, 248, 0.16)',

  textPrimary: '#F3F4F6',
  textSecondary: '#9CA3AF',
  textMuted: '#6B7280',
  textInverse: '#090B0E',
} as const;

export const SPACING = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
} as const;

export const RADII = {
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  pill: 999,
} as const;
