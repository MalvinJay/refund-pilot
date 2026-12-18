import InboxOutlinedIcon from '@mui/icons-material/InboxOutlined';
import ReceiptLongOutlinedIcon from '@mui/icons-material/ReceiptLongOutlined';
import SettingsOutlinedIcon from '@mui/icons-material/SettingsOutlined';
import { useEffect, useState } from 'react';
import {
  Alert, AppBar, Box, Chip, CircularProgress, Divider, Drawer, List, ListItemButton, ListItemIcon, ListItemText,
  Paper, Stack, Table, TableBody, TableCell, TableHead, TableRow, Toolbar, Typography,
} from '@mui/material';

const drawerWidth = 248;
type CaseRow = { id: string; subject: string; status: string; createdAt: string; emailMessages: { sender: string; receivedAt: string }[]; emailAnalyses: { status: string; extraction: unknown }[] };
type CaseDetail = Omit<CaseRow, 'emailMessages'> & { emailMessages: { id: string; sender: string; subject: string; bodyText: string; receivedAt: string; analyses: { status: string; extraction: unknown }[] }[]; customer: { email: string; displayName: string | null; transactions: { providerReference: string; status: string; amountMinor: number; currency: string; purchasedAt: string }[] } | null; evaluations: { outcome: string; reasonCodes: string[]; createdAt: string; policyVersion: { version: number; policy: { name: string } } }[] };

export function Dashboard() {
  const [cases, setCases] = useState<CaseRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [detail, setDetail] = useState<CaseDetail | null>(null);
  const [detailError, setDetailError] = useState('');
  useEffect(() => {
    let active = true;
    fetch('/api/v1/cases').then(async (response) => {
      if (!response.ok) throw new Error(`Could not load cases (${response.status})`);
      return response.json() as Promise<{ cases: CaseRow[] }>;
    }).then(({ cases: rows }) => { if (active) setCases(rows); })
      .catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : 'Could not load cases'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!selectedId) { setDetail(null); return; }
    let active = true;
    setDetail(null); setDetailError('');
    fetch(`/api/v1/cases/${encodeURIComponent(selectedId)}`).then(async (response) => {
      if (!response.ok) throw new Error(`Could not load case details (${response.status})`);
      return response.json() as Promise<{ case: CaseDetail }>;
    }).then(({ case: item }) => { if (active) setDetail(item); })
      .catch((reason: unknown) => { if (active) setDetailError(reason instanceof Error ? reason.message : 'Could not load case details'); });
    return () => { active = false; };
  }, [selectedId]);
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
          <Paper variant="outlined" sx={{ p: 3 }}>
            <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 2 }}><Typography variant="h6">Cases</Typography><Chip label={`${cases.length} shown`} size="small" /></Stack>
            {loading ? <Box sx={{ display: 'flex', justifyContent: 'center', p: 5 }}><CircularProgress /></Box>
              : error ? <Alert severity="error">{error}</Alert>
                : cases.length === 0 ? <Alert severity="info">No support cases have been received yet.</Alert>
                  : <Table size="small"><TableHead><TableRow><TableCell>Subject</TableCell><TableCell>From</TableCell><TableCell>Status</TableCell><TableCell>Analysis</TableCell><TableCell>Received</TableCell></TableRow></TableHead><TableBody>{cases.map((item) => <TableRow key={item.id} hover selected={item.id === selectedId} onClick={() => setSelectedId(item.id)} sx={{ cursor: 'pointer' }}><TableCell>{item.subject}</TableCell><TableCell>{item.emailMessages[0]?.sender ?? '—'}</TableCell><TableCell><Chip size="small" label={item.status.replaceAll('_', ' ')} /></TableCell><TableCell>{item.emailAnalyses[0]?.status ?? 'Pending'}</TableCell><TableCell>{new Date(item.emailMessages[0]?.receivedAt ?? item.createdAt).toLocaleString()}</TableCell></TableRow>)}</TableBody></Table>}
            {selectedId && <Box sx={{ mt: 3, pt: 3, borderTop: 1, borderColor: 'divider' }}>
              <Typography variant="h6" sx={{ mb: 2 }}>Case investigation</Typography>
              {detailError ? <Alert severity="error">{detailError}</Alert> : !detail ? <CircularProgress size={24} /> : <Stack spacing={2}>
                <Stack direction="row" spacing={1}><Chip label={detail.status.replaceAll('_', ' ')} /><Chip label={detail.emailMessages[0]?.analyses[0]?.status ?? 'Analysis pending'} variant="outlined" /></Stack>
                <Box><Typography variant="subtitle2">Customer</Typography><Typography>{detail.customer?.displayName ?? 'No matched customer'}{detail.customer ? ` · ${detail.customer.email}` : ''}</Typography></Box>
                <Box><Typography variant="subtitle2">Transactions</Typography>{detail.customer?.transactions.length ? detail.customer.transactions.map((tx) => <Typography key={tx.providerReference}>{tx.providerReference} · {tx.status} · {(tx.amountMinor / 100).toFixed(2)} {tx.currency} · {new Date(tx.purchasedAt).toLocaleDateString()}</Typography>) : <Typography color="text.secondary">No verified transactions linked.</Typography>}</Box>
                <Box><Typography variant="subtitle2">Refund request extraction</Typography><pre style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{JSON.stringify(detail.emailMessages[0]?.analyses[0]?.extraction ?? {}, null, 2)}</pre></Box>
                <Box><Typography variant="subtitle2">Policy evaluations</Typography>{detail.evaluations.length ? detail.evaluations.map((evaluation) => <Typography key={`${evaluation.createdAt}-${evaluation.outcome}`}>{evaluation.policyVersion.policy.name} v{evaluation.policyVersion.version}: {evaluation.outcome} {evaluation.reasonCodes.join(', ')}</Typography>) : <Typography color="text.secondary">No evaluation recorded; customer and transaction evidence is required first.</Typography>}</Box>
                <Box><Typography variant="subtitle2">Customer email</Typography>{detail.emailMessages.map((message) => <Paper key={message.id} variant="outlined" sx={{ p: 2, mt: 1 }}><Typography variant="caption">{message.sender} · {new Date(message.receivedAt).toLocaleString()}</Typography><Typography fontWeight={600}>{message.subject}</Typography><Typography sx={{ whiteSpace: 'pre-wrap', mt: 1 }}>{message.bodyText}</Typography></Paper>)}</Box>
              </Stack>}
            </Box>}
            <Divider sx={{ my: 2 }} /><Chip label="Financial actions remain unavailable" variant="outlined" />
          </Paper>
        </Stack>
      </Box>
    </Box>
  );
}
