import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { CssBaseline, ThemeProvider, createTheme } from '@mui/material';
import { Dashboard } from './Dashboard.js';

const theme = createTheme({
  palette: {
    mode: 'light',
    primary: { main: '#21436b', dark: '#173451', light: '#e7eef6' },
    secondary: { main: '#0f766e', dark: '#115e59', light: '#ccfbf1' },
    success: { main: '#16815d' },
    warning: { main: '#b7791f' },
    info: { main: '#376b9a' },
    background: { default: '#f4f6f9', paper: '#ffffff' },
    text: { primary: '#17283c', secondary: '#627186' },
    divider: '#e2e7ee',
  },
  shape: { borderRadius: 10 },
  typography: {
    fontFamily:
      'Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
    button: { textTransform: 'none', fontWeight: 700 },
    h4: { fontWeight: 750 },
  },
  components: {
    MuiButton: { styleOverrides: { root: { borderRadius: 9, minHeight: 38, paddingInline: 15 } } },
    MuiChip: { styleOverrides: { root: { borderRadius: 8 } } },
    MuiPaper: { styleOverrides: { rounded: { backgroundImage: 'none' } } },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <Dashboard />
    </ThemeProvider>
  </StrictMode>,
);
