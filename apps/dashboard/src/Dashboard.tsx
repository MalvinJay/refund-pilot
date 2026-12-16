import InboxOutlinedIcon from '@mui/icons-material/InboxOutlined';
import ReceiptLongOutlinedIcon from '@mui/icons-material/ReceiptLongOutlined';
import SettingsOutlinedIcon from '@mui/icons-material/SettingsOutlined';
import {
  AppBar, Box, Chip, Divider, Drawer, List, ListItemButton, ListItemIcon, ListItemText,
  Paper, Stack, Toolbar, Typography,
} from '@mui/material';

const drawerWidth = 248;

export function Dashboard() {
  return (
    <Box sx={{ display: 'flex', minHeight: '100vh' }}>
      <AppBar position="fixed" color="inherit" elevation={0} sx={{ borderBottom: 1, borderColor: 'divider', zIndex: (theme) => theme.zIndex.drawer + 1 }}>
        <Toolbar><Typography variant="h6" fontWeight={700}>RefundPilot</Typography><Box sx={{ flexGrow: 1 }} /><Chip label="Development" color="primary" size="small" /></Toolbar>
      </AppBar>
      <Drawer variant="permanent" sx={{ width: drawerWidth, '& .MuiDrawer-paper': { width: drawerWidth, boxSizing: 'border-box', pt: 8 } }}>
        <List>
          {[[<InboxOutlinedIcon />, 'Support inbox'], [<ReceiptLongOutlinedIcon />, 'Refund operations'], [<SettingsOutlinedIcon />, 'Settings']].map(([icon, label], index) => (
            <ListItemButton key={String(label)} selected={index === 0}><ListItemIcon>{icon}</ListItemIcon><ListItemText primary={label} /></ListItemButton>
          ))}
        </List>
      </Drawer>
      <Box component="main" sx={{ flexGrow: 1, p: 4, pt: 12 }}>
        <Stack spacing={3}>
          <Box><Typography variant="h4" fontWeight={700}>Support inbox</Typography><Typography color="text.secondary">A controlled workspace for reviewing refund requests.</Typography></Box>
          <Paper variant="outlined" sx={{ p: 3 }}><Typography variant="h6">No cases yet</Typography><Typography color="text.secondary" sx={{ mt: 1 }}>Gmail ingestion will create cases in a later milestone. This dashboard shell establishes the staff-facing navigation and visual system.</Typography><Divider sx={{ my: 2 }} /><Chip label="Financial actions remain unavailable" variant="outlined" /></Paper>
        </Stack>
      </Box>
    </Box>
  );
}
