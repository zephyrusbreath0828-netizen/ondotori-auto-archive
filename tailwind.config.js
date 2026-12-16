/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        paper: '#f6f4ee',
        card: '#ffffff',
        ink: {
          DEFAULT: '#15181a',
          soft: '#3f474c',
          mute: '#7b8388',
        },
        line: '#e3ded3',
        accent: {
          DEFAULT: '#b8451d',
          dark: '#963717',
          soft: '#f8ece6',
        },
        info: '#1f5f9e',
        ok: '#1f7a4d',
        warn: '#9a6700',
        err: '#b3261e',
      },
      fontFamily: {
        sans: [
          '"Helvetica Neue"',
          'Arial',
          '"Hiragino Kaku Gothic ProN"',
          '"Hiragino Sans"',
          '"Yu Gothic"',
          'Meiryo',
          'sans-serif',
        ],
        mono: ['"SF Mono"', 'Menlo', 'Consolas', '"Courier New"', 'monospace'],
      },
      boxShadow: {
        card: '0 1px 2px rgba(21, 24, 26, 0.04), 0 8px 24px -20px rgba(21, 24, 26, 0.35)',
      },
      letterSpacing: {
        tightest: '-0.035em',
      },
    },
  },
  plugins: [],
};
