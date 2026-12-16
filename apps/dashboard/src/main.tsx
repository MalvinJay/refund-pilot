import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { CssBaseline, ThemeProvider, createTheme } from '@mui/material';
import { Dashboard } from './Dashboard.js';

const theme = createTheme({
  palette: { mode: 'light', primary: { main: '#2457d6' }, background: { default: '#f7f8fc' } },
  shape: { borderRadius: 10 },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <Dashboard />
    </ThemeProvider>
  </StrictMode>,
);
