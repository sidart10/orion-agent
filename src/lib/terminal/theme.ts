/**
 * Terminal theme matching Orion dark aesthetic.
 *
 * Uses a dark background (#0D0D0D) with the Orion gold accent for cursor
 * and selection. ANSI palette adapted for comfortable contrast on a
 * near-black background.
 */

import type { ITheme } from '@xterm/xterm'

export const orionTerminalTheme: ITheme = {
  background: '#0D0D0D',
  foreground: '#D4D4D4',
  cursor: '#D4AF37',
  cursorAccent: '#0D0D0D',
  selectionBackground: 'rgba(212, 175, 55, 0.3)',
  selectionForeground: '#FFFFFF',

  // Standard ANSI colors
  black: '#1E1E1E',
  red: '#F44747',
  green: '#6A9955',
  yellow: '#D7BA7D',
  blue: '#569CD6',
  magenta: '#C586C0',
  cyan: '#4EC9B0',
  white: '#D4D4D4',

  // Bright ANSI colors
  brightBlack: '#808080',
  brightRed: '#F44747',
  brightGreen: '#6A9955',
  brightYellow: '#D4AF37',
  brightBlue: '#569CD6',
  brightMagenta: '#C586C0',
  brightCyan: '#4EC9B0',
  brightWhite: '#FFFFFF',
}
