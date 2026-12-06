/**
 * Minimal design tokens. This is a foundation placeholder, not the final
 * LearnEN visual design — feature phases extend it deliberately.
 */
export const colors = {
  light: {
    background: '#ffffff',
    surface: '#f2f4f7',
    text: '#101828',
    textMuted: '#475467',
    primary: '#175cd3',
    success: '#067647',
    danger: '#b42318',
    dangerSurface: '#fef3f2',
    border: '#d0d5dd',
  },
  dark: {
    background: '#101828',
    surface: '#1d2939',
    text: '#f9fafb',
    textMuted: '#98a2b3',
    primary: '#84adff',
    success: '#32d583',
    danger: '#f97066',
    dangerSurface: '#3a1d1b',
    border: '#344054',
  },
} as const;

export const spacing = {
  xs: 4,
  sm: 8,
  md: 16,
  lg: 24,
  xl: 32,
} as const;

export const fontSizes = {
  sm: 14,
  md: 16,
  lg: 20,
  xl: 28,
} as const;

export const radii = {
  sm: 6,
  md: 12,
  lg: 16,
} as const;
