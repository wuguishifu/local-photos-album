import { useColorScheme } from 'react-native';

// The website's colors, from `apps/web/src/style.css`.
const light = {
  page: '#f7f8f6',
  surface: '#e6e9e5',
  line: '#d5dad4',
  text: '#1a211e',
  soft: '#5b6660',
  accent: '#2f5d50',
  onAccent: '#ffffff',
  error: '#a8321f',
};

const dark: typeof light = {
  page: '#121614',
  surface: '#1f2522',
  line: '#2d3531',
  text: '#e9eeea',
  soft: '#9aa69f',
  accent: '#9ccbb9',
  onAccent: '#10201a',
  error: '#ff9c87',
};

export const useColors = () => (useColorScheme() === 'dark' ? dark : light);
