import ArrowForwardRoundedIcon from '@mui/icons-material/ArrowForwardRounded';
import CloseRoundedIcon from '@mui/icons-material/CloseRounded';
import FactCheckOutlinedIcon from '@mui/icons-material/FactCheckOutlined';
import InboxOutlinedIcon from '@mui/icons-material/InboxOutlined';
import MarkEmailReadOutlinedIcon from '@mui/icons-material/MarkEmailReadOutlined';
import PersonOutlineRoundedIcon from '@mui/icons-material/PersonOutlineRounded';
import ReceiptLongOutlinedIcon from '@mui/icons-material/ReceiptLongOutlined';
import RefreshRoundedIcon from '@mui/icons-material/RefreshRounded';
import SearchRoundedIcon from '@mui/icons-material/SearchRounded';
import SettingsOutlinedIcon from '@mui/icons-material/SettingsOutlined';
import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  AppBar,
  Avatar,
  Box,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  Dialog,
  DialogContent,
  DialogTitle,
  Divider,
  Drawer,
  FormControlLabel,
  IconButton,
  InputAdornment,
  List,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Paper,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TablePagination,
  TableRow,
  TextField,
  Toolbar,
  Tooltip,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';

const drawerWidth = 236;
const rowsPerPageOptions = [8, 15, 25];

declare global {
  interface Window {
    google?: {
      accounts: {
        id: {
          initialize(options: {
            client_id: string;
            callback: (response: { credential: string }) => void;
          }): void;
          renderButton(
            element: HTMLElement,
            options: { theme: string; size: string; text: string; shape?: string; width?: number },
          ): void;
        };
      };
    };
  }
}

type CaseRow = {
  id: string;
  subject: string;
  status: string;
  createdAt: string;
  emailMessages: { sender: string; receivedAt: string }[];
  emailAnalyses: { status: string; extraction: { intent?: string } }[];
  evaluations: { outcome: string; reasonCodes: string[] }[];
};

type CaseDetail = Omit<CaseRow, 'emailMessages' | 'evaluations'> & {
  version: number;
  emailMessages: {
    id: string;
    sender: string;
    subject: string;
    bodyText: string;
    receivedAt: string;
    analyses: { status: string; extraction: Record<string, unknown> }[];
  }[];
  customer: {
    id: string;
    email: string;
    displayName: string | null;
    transactions: {
      id: string;
      providerReference: string;
      status: string;
      amountMinor: number;
      currency: string;
      purchasedAt: string;
      productCode: string | null;
    }[];
  } | null;
  evaluations: {
    id: string;
    outcome: string;
    reasonCodes: string[];
    evaluatedAmountMinor: number | null;
    currency: string | null;
    evidence: Record<string, unknown>;
    createdAt: string;
    policyVersion: { version: number; policy: { name: string } };
  }[];
  approvals: {
    id: string;
    decision: string;
    amountMinor: number;
    currency: string;
    reason: string | null;
    customerIdentityVerified: boolean;
    createdAt: string;
    expiresAt: string;
    approver: { email: string; displayName: string };
    refundOperation: {
      id: string;
      amountMinor: number;
      currency: string;
      status: string;
      lastProviderStatus: string | null;
      attemptCount: number;
      nextAttemptAt: string;
      lastErrorCode: string | null;
      createdAt: string;
      updatedAt: string;
    } | null;
  }[];
  audits: {
    id: string;
    action: string;
    actorId: string | null;
    metadata: Record<string, unknown>;
    createdAt: string;
  }[];
  notifications: {
    id: string;
    outcome: string;
    status: string;
    createdAt: string;
    sentAt: string | null;
  }[];
};

type StatusFilter = 'all' | 'pending' | 'review' | 'closed';

function statusColor(
  status: string,
): 'default' | 'primary' | 'success' | 'warning' | 'error' | 'info' {
  const normalized = status.toUpperCase();
  if (['APPROVED', 'COMPLETED', 'ELIGIBLE'].includes(normalized)) return 'success';
  if (['INELIGIBLE', 'REJECTED', 'FAILED'].includes(normalized)) return 'error';
  if (
    [
      'PENDING_APPROVAL',
      'MANUAL_REVIEW',
      'NEEDS_INFORMATION',
      'NEEDS_REVIEW',
      'NEEDS_ATTENTION',
    ].includes(normalized)
  )
    return 'warning';
  if (['ANALYZING', 'PROCESSING', 'PENDING_RECONCILIATION'].includes(normalized)) return 'info';
  return 'default';
}

function prettyLabel(value?: string | null): string {
  if (!value) return '—';
  return value
    .toLowerCase()
    .replaceAll('_', ' ')
    .replace(/^\w/, (char) => char.toUpperCase());
}

function decisionErrorMessage(code: string | undefined, status: number): string {
  if (code === 'refund_execution_not_ready')
    return 'Refund processing is temporarily unavailable. No approval was recorded. Please retry once the payment service is ready.';
  if (code === 'decision_reason_required')
    return 'Please enter a reason before rejecting this refund request.';
  if (code === 'explicit_confirmation_required')
    return 'Confirm the decision when prompted, then try again.';
  if (code === 'transaction_not_owned_by_case_customer')
    return 'The transaction could not be verified as belonging to this requester. Refresh the case and review the evidence.';
  if (code === 'transaction_has_active_approval')
    return 'This transaction already has a refund approved or in progress from another case. No second approval was recorded. Refresh the cases and check the existing refund status before taking further action.';
  if (code === 'refundable_balance_changed')
    return 'The refundable balance changed while you were reviewing this case. Refresh it to see the latest balance before deciding.';
  if (code === 'stale_case_version' || code === 'concurrent_case_update')
    return 'This case changed while you were reviewing it. Refresh the case and review the latest details before deciding.';
  if (code === 'case_not_pending_approval' || code === 'case_not_requestable')
    return 'This case is no longer awaiting your decision. Refresh it to see its current status.';
  if (code === 'policy_evaluation_is_stale' || code === 'policy_evaluation_not_eligible')
    return 'The policy result changed or is no longer eligible. Refresh the case and review the latest evaluation.';
  if (code === 'customer_identity_attestation_required')
    return 'Confirm that the requester’s identity was independently verified before approving this refund.';
  if (code === 'decision_amount_mismatch' || code === 'decision_currency_mismatch')
    return 'The approval details no longer match the case evaluation. Refresh the case and review the latest amount and currency.';
  return `Could not record the decision (${status}). Refresh the case and review its current evidence.`;
}

function refundOperationMessage(
  operation: CaseDetail['approvals'][number]['refundOperation'],
): string {
  if (!operation) return '';
  if (operation.status === 'CREATED') return 'Queued for automatic submission.';
  if (operation.status === 'PROCESSING')
    return `Paystack is processing it. Next automatic status check: ${new Date(operation.nextAttemptAt).toLocaleString()}.`;
  if (operation.status === 'PENDING_RECONCILIATION')
    return `Automatic reconciliation is scheduled for ${new Date(operation.nextAttemptAt).toLocaleString()} (attempt ${operation.attemptCount}).`;
  if (operation.status === 'NEEDS_ATTENTION')
    return 'Paystack needs additional information. This refund is saved for staff follow-up.';
  if (operation.status === 'FAILED')
    return 'Paystack rejected the refund. It will not be resubmitted automatically.';
  if (operation.status === 'COMPLETED') return 'Paystack confirms the refund was processed.';
  return '';
}

function formatMoney(minor: number | null | undefined, currency?: string | null): string {
  if (minor === null || minor === undefined) return 'Unverified';
  const code = currency?.trim() || 'GHS';
  return new Intl.NumberFormat('en-GH', { style: 'currency', currency: code }).format(minor / 100);
}

function DetailSection({
  icon,
  eyebrow,
  title,
  children,
  action,
}: {
  icon: React.ReactNode;
  eyebrow: string;
  title: string;
  children: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <Paper
      variant="outlined"
      sx={{ p: { xs: 2, sm: 2.5 }, borderRadius: 3, borderColor: 'divider' }}
    >
      <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 2 }}>
        <Stack direction="row" spacing={1.5} alignItems="center">
          <Avatar
            variant="rounded"
            sx={{ width: 36, height: 36, bgcolor: 'primary.light', color: 'primary.dark' }}
          >
            {icon}
          </Avatar>
          <Box>
            <Typography
              variant="overline"
              color="text.secondary"
              sx={{ lineHeight: 1.2, letterSpacing: '.11em' }}
            >
              {eyebrow}
            </Typography>
            <Typography variant="subtitle1" fontWeight={700} lineHeight={1.3}>
              {title}
            </Typography>
          </Box>
        </Stack>
        {action}
      </Stack>
      {children}
    </Paper>
  );
}

export function Dashboard() {
  const theme = useTheme();
  const fullScreenDialog = useMediaQuery(theme.breakpoints.down('md'));
  const [googleClientId, setGoogleClientId] = useState<string | null>(null);
  const [authConfigLoaded, setAuthConfigLoaded] = useState(false);
  const [staffToken, setStaffToken] = useState('');
  const [staffEmail, setStaffEmail] = useState('');
  const [staffRoles, setStaffRoles] = useState<string[]>([]);
  const [identityVerified, setIdentityVerified] = useState(false);
  const [authError, setAuthError] = useState('');
  const [cases, setCases] = useState<CaseRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [detail, setDetail] = useState<CaseDetail | null>(null);
  const [detailError, setDetailError] = useState('');
  const [informationRequestOpen, setInformationRequestOpen] = useState(false);
  const [informationRequestText, setInformationRequestText] = useState('');
  const [informationRequestBusy, setInformationRequestBusy] = useState(false);
  const [notificationBusy, setNotificationBusy] = useState(false);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [page, setPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(8);

  useEffect(() => {
    fetch('/api/v1/auth/config')
      .then((response) => response.json() as Promise<{ googleClientId: string | null }>)
      .then(({ googleClientId: clientId }) => setGoogleClientId(clientId))
      .catch(() => setAuthError('Could not load staff sign-in configuration.'))
      .finally(() => setAuthConfigLoaded(true));
  }, []);

  useEffect(() => {
    if (!googleClientId) return;
    const initialize = () => {
      if (!window.google) return;
      window.google.accounts.id.initialize({
        client_id: googleClientId,
        callback: ({ credential }) => {
          setAuthError('');
          setStaffToken(credential);
        },
      });
      const target = document.getElementById('google-sign-in');
      if (target)
        window.google.accounts.id.renderButton(target, {
          theme: 'outline',
          size: 'large',
          text: 'signin_with',
          shape: 'pill',
          width: 280,
        });
    };
    if (window.google) {
      initialize();
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.onload = initialize;
    script.onerror = () => setAuthError('Could not load Google sign-in.');
    document.head.appendChild(script);
  }, [googleClientId, staffEmail]);

  useEffect(() => {
    if (!staffToken) return;
    fetch('/api/v1/auth/me', { headers: { Authorization: `Bearer ${staffToken}` } })
      .then(async (response) => {
        if (!response.ok)
          throw new Error(
            response.status === 403
              ? 'This Google account is not provisioned for RefundPilot.'
              : 'Staff sign-in could not be verified.',
          );
        return response.json() as Promise<{ staff: { email: string; roles: string[] } }>;
      })
      .then(({ staff }) => {
        setStaffEmail(staff.email);
        setStaffRoles(staff.roles);
      })
      .catch((reason: unknown) => {
        setStaffToken('');
        setStaffEmail('');
        setStaffRoles([]);
        setAuthError(reason instanceof Error ? reason.message : 'Staff sign-in failed.');
      });
  }, [staffToken]);

  async function loadCases() {
    if (!staffToken) return;
    setLoading(true);
    setError('');
    try {
      const response = await fetch('/api/v1/cases', {
        headers: { Authorization: `Bearer ${staffToken}` },
      });
      if (!response.ok) throw new Error(`Could not load cases (${response.status})`);
      const body = (await response.json()) as { cases: CaseRow[] };
      setCases(body.cases);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not load cases');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (staffToken && staffEmail) void loadCases();
    // loadCases is intentionally refreshed only when the signed-in identity changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [staffToken, staffEmail]);

  useEffect(() => {
    if (!selectedId || !staffToken) {
      setDetail(null);
      return;
    }
    let active = true;
    setDetail(null);
    setDetailError('');
    fetch(`/api/v1/cases/${encodeURIComponent(selectedId)}`, {
      headers: { Authorization: `Bearer ${staffToken}` },
    })
      .then(async (response) => {
        if (!response.ok) throw new Error(`Could not load case details (${response.status})`);
        return response.json() as Promise<{ case: CaseDetail }>;
      })
      .then(({ case: item }) => {
        if (active) setDetail(item);
      })
      .catch((reason: unknown) => {
        if (active)
          setDetailError(reason instanceof Error ? reason.message : 'Could not load case details');
      });
    return () => {
      active = false;
    };
  }, [selectedId, staffToken]);

  useEffect(() => {
    setIdentityVerified(false);
  }, [detail?.id, detail?.version, detail?.evaluations[0]?.id]);

  const visibleCases = useMemo(() => {
    const query = search.trim().toLowerCase();
    return cases.filter((item) => {
      const statusMatches =
        statusFilter === 'all' ||
        (statusFilter === 'pending' && item.status === 'PENDING_APPROVAL') ||
        (statusFilter === 'review' &&
          ['MANUAL_REVIEW', 'NEEDS_INFORMATION'].includes(item.status)) ||
        (statusFilter === 'closed' &&
          ['COMPLETED', 'REJECTED', 'INELIGIBLE', 'FAILED'].includes(item.status));
      const textMatches =
        !query ||
        `${item.subject} ${item.emailMessages[0]?.sender ?? ''} ${item.id}`
          .toLowerCase()
          .includes(query);
      return statusMatches && textMatches;
    });
  }, [cases, search, statusFilter]);

  const counts = useMemo(
    () => ({
      total: cases.length,
      pending: cases.filter((item) => item.status === 'PENDING_APPROVAL').length,
      review: cases.filter((item) => ['MANUAL_REVIEW', 'NEEDS_INFORMATION'].includes(item.status))
        .length,
    }),
    [cases],
  );

  async function submitDecision(decision: 'APPROVED' | 'REJECTED' | 'REQUESTED_INFORMATION') {
    const evaluation = detail?.evaluations[0];
    const transactionId = evaluation?.evidence.transactionId;
    if (
      !detail ||
      !evaluation ||
      typeof transactionId !== 'string' ||
      evaluation.evaluatedAmountMinor === null ||
      !evaluation.currency
    ) {
      setDetailError(
        'The latest policy evaluation does not contain all required decision evidence.',
      );
      return;
    }
    const reason =
      decision === 'APPROVED'
        ? undefined
        : window.prompt(
            decision === 'REJECTED'
              ? 'Reason for rejection'
              : 'Information needed from the requester',
          );
    if (decision !== 'APPROVED' && !reason?.trim()) return;
    const confirmed =
      decision === 'REQUESTED_INFORMATION' ||
      window.confirm(
        decision === 'APPROVED'
          ? `Approve ${formatMoney(evaluation.evaluatedAmountMinor, evaluation.currency)} for transaction ${transactionId}?`
          : `Confirm rejection for case ${detail.id}?`,
      );
    if (!confirmed) return;
    setDetailError('');
    const response = await fetch(`/api/v1/cases/${encodeURIComponent(detail.id)}/decision`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${staffToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        decision,
        policyEvaluationId: evaluation.id,
        transactionId,
        amountMinor: evaluation.evaluatedAmountMinor,
        currency: evaluation.currency.trim(),
        expectedVersion: detail.version,
        ...(reason ? { reason } : {}),
        confirmed,
        customerIdentityVerified: identityVerified,
      }),
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { code?: string };
      setDetailError(decisionErrorMessage(body.code, response.status));
      return;
    }
    await loadCases();
    const refreshed = await fetch(`/api/v1/cases/${encodeURIComponent(detail.id)}`, {
      headers: { Authorization: `Bearer ${staffToken}` },
    });
    if (refreshed.ok) {
      const body = (await refreshed.json()) as { case: CaseDetail };
      setDetail(body.case);
    }
  }

  async function recordInformationRequest() {
    if (!detail || !informationRequestText.trim()) return;
    setInformationRequestBusy(true);
    setDetailError('');
    try {
      const response = await fetch(
        `/api/v1/cases/${encodeURIComponent(detail.id)}/request-information`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${staffToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            request: informationRequestText.trim(),
            expectedVersion: detail.version,
          }),
        },
      );
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { code?: string };
        throw new Error(body.code ?? `HTTP ${response.status}`);
      }
      setInformationRequestOpen(false);
      setInformationRequestText('');
      await loadCases();
      const refreshed = await fetch(`/api/v1/cases/${encodeURIComponent(detail.id)}`, {
        headers: { Authorization: `Bearer ${staffToken}` },
      });
      if (refreshed.ok) {
        const body = (await refreshed.json()) as { case: CaseDetail };
        setDetail(body.case);
      }
    } catch (reason) {
      setDetailError(
        `Could not record information request: ${reason instanceof Error ? reason.message : 'unknown error'}`,
      );
    } finally {
      setInformationRequestBusy(false);
    }
  }

  async function sendOutcomeNotification() {
    if (!detail) return;
    if (!window.confirm('Send this verified outcome message to the matched customer email?'))
      return;
    setNotificationBusy(true);
    setDetailError('');
    try {
      const response = await fetch(`/api/v1/cases/${encodeURIComponent(detail.id)}/notifications`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${staffToken}` },
      });
      const body = (await response.json().catch(() => ({}))) as { code?: string };
      if (!response.ok) throw new Error(body.code ?? `notification_failed_${response.status}`);
      const refreshed = await fetch(`/api/v1/cases/${encodeURIComponent(detail.id)}`, {
        headers: { Authorization: `Bearer ${staffToken}` },
      });
      if (refreshed.ok) setDetail(((await refreshed.json()) as { case: CaseDetail }).case);
    } catch (reason) {
      setDetailError(reason instanceof Error ? reason.message : 'Could not send customer update.');
    } finally {
      setNotificationBusy(false);
    }
  }

  function signOut() {
    setStaffToken('');
    setStaffEmail('');
    setStaffRoles([]);
    setCases([]);
    setSelectedId('');
    setIdentityVerified(false);
  }

  const latestEvaluation = detail?.evaluations[0];
  const latestMessage = detail?.emailMessages.at(-1);
  const latestAnalysis = latestMessage?.analyses[0];
  const hasApproverRole = staffRoles.includes('refund_approver');
  const canRequestInformation = staffRoles.includes('support_agent') || hasApproverRole;

  return (
    <Box sx={{ display: 'flex', minHeight: '100vh', bgcolor: 'background.default' }}>
      <AppBar
        position="fixed"
        color="inherit"
        elevation={0}
        sx={{
          borderBottom: 1,
          borderColor: 'divider',
          zIndex: (theme) => theme.zIndex.drawer + 1,
          bgcolor: 'rgba(255,255,255,.94)',
          backdropFilter: 'blur(12px)',
        }}
      >
        <Toolbar sx={{ minHeight: '68px !important', px: { xs: 2, sm: 3 } }}>
          <Avatar
            sx={{ width: 34, height: 34, bgcolor: 'primary.main', borderRadius: 2, mr: 1.25 }}
          >
            <FactCheckOutlinedIcon fontSize="small" />
          </Avatar>
          <Typography variant="subtitle1" fontWeight={800} letterSpacing="-.02em">
            RefundPilot
          </Typography>
          <Chip
            label="OPERATIONS"
            size="small"
            variant="outlined"
            sx={{
              ml: 1.5,
              fontSize: 10,
              fontWeight: 700,
              letterSpacing: '.08em',
              borderColor: 'divider',
              color: 'text.secondary',
            }}
          />
          <Box sx={{ flexGrow: 1 }} />
          {staffEmail && (
            <>
              <Stack alignItems="flex-end" sx={{ mr: 1.5, display: { xs: 'none', sm: 'flex' } }}>
                <Typography variant="body2" fontWeight={600}>
                  {staffEmail}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  {staffRoles.map(prettyLabel).join(' · ')}
                </Typography>
              </Stack>
              <Button size="small" variant="text" onClick={signOut}>
                Sign out
              </Button>
            </>
          )}
        </Toolbar>
      </AppBar>

      <Drawer
        variant="permanent"
        sx={{
          width: drawerWidth,
          flexShrink: 0,
          display: { xs: 'none', md: 'block' },
          '& .MuiDrawer-paper': {
            width: drawerWidth,
            boxSizing: 'border-box',
            pt: '88px',
            px: 1.5,
            borderRightColor: 'divider',
            bgcolor: '#fbfcfe',
          },
        }}
      >
        <Typography
          variant="overline"
          color="text.secondary"
          sx={{ px: 1.5, pb: 1, letterSpacing: '.12em', fontWeight: 700 }}
        >
          WORKSPACE
        </Typography>
        <List disablePadding>
          <ListItemButton
            selected
            sx={{
              borderRadius: 2,
              mb: 0.5,
              '&.Mui-selected': { bgcolor: '#eaf0f7', color: 'primary.dark' },
              '&.Mui-selected:hover': { bgcolor: '#dde8f2' },
            }}
          >
            <ListItemIcon sx={{ minWidth: 36, color: 'inherit' }}>
              <InboxOutlinedIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText
              primary="Support inbox"
              primaryTypographyProps={{ variant: 'body2', fontWeight: 700 }}
            />
            <Chip
              size="small"
              label={counts.total}
              sx={{ height: 22, fontSize: 11, bgcolor: 'background.paper' }}
            />
          </ListItemButton>
          <ListItemButton disabled sx={{ borderRadius: 2, mb: 0.5 }}>
            <ListItemIcon sx={{ minWidth: 36 }}>
              <ReceiptLongOutlinedIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText
              primary="Refund operations"
              primaryTypographyProps={{ variant: 'body2' }}
            />
          </ListItemButton>
          <ListItemButton disabled sx={{ borderRadius: 2 }}>
            <ListItemIcon sx={{ minWidth: 36 }}>
              <SettingsOutlinedIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary="Settings" primaryTypographyProps={{ variant: 'body2' }} />
          </ListItemButton>
        </List>
      </Drawer>

      <Box
        component="main"
        sx={{
          flexGrow: 1,
          minWidth: 0,
          p: { xs: 2, sm: 3.5, lg: 5 },
          pt: { xs: '92px', sm: '100px' },
        }}
      >
        <Box sx={{ maxWidth: 1440, mx: 'auto' }}>
          <Stack
            direction={{ xs: 'column', sm: 'row' }}
            justifyContent="space-between"
            alignItems={{ xs: 'stretch', sm: 'flex-end' }}
            spacing={2}
            sx={{ mb: 3.5 }}
          >
            <Box>
              <Typography
                variant="overline"
                color="primary.main"
                fontWeight={800}
                letterSpacing=".14em"
              >
                CASE OPERATIONS / 01
              </Typography>
              <Typography variant="h4" fontWeight={750} letterSpacing="-.035em" sx={{ mt: 0.25 }}>
                Support inbox
              </Typography>
              <Typography color="text.secondary" sx={{ mt: 0.75 }}>
                Review incoming requests, verified transaction facts, and policy outcomes.
              </Typography>
            </Box>
            {staffEmail && (
              <Button
                variant="outlined"
                startIcon={<RefreshRoundedIcon />}
                onClick={() => void loadCases()}
                disabled={loading}
                sx={{ alignSelf: { xs: 'flex-start', sm: 'auto' } }}
              >
                Refresh cases
              </Button>
            )}
          </Stack>

          {authError && (
            <Alert severity="error" sx={{ mb: 2.5, borderRadius: 2 }}>
              {authError}
            </Alert>
          )}
          {!staffEmail ? (
            <Paper
              variant="outlined"
              sx={{
                maxWidth: 560,
                p: { xs: 3, sm: 4 },
                borderRadius: 3,
                bgcolor: 'background.paper',
              }}
            >
              <Avatar
                variant="rounded"
                sx={{ bgcolor: 'primary.light', color: 'primary.dark', mb: 2 }}
              >
                <PersonOutlineRoundedIcon />
              </Avatar>
              <Typography variant="h6" fontWeight={700}>
                Staff sign-in
              </Typography>
              <Typography color="text.secondary" variant="body2" sx={{ mt: 0.5, mb: 2.5 }}>
                Sign in with your provisioned Google account to access customer cases.
              </Typography>
              {!authConfigLoaded ? (
                <CircularProgress size={24} />
              ) : googleClientId ? (
                <Box id="google-sign-in" />
              ) : (
                <Alert severity="warning">
                  Configure STAFF_GOOGLE_CLIENT_ID and provision your verified staff email with a
                  role in the User table.
                </Alert>
              )}
            </Paper>
          ) : (
            <>
              <Box
                sx={{
                  display: 'grid',
                  gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, 1fr)' },
                  gap: 1.5,
                  mb: 2.5,
                }}
              >
                <SummaryCard
                  label="All cases"
                  value={counts.total}
                  accent="primary"
                  icon={<InboxOutlinedIcon fontSize="small" />}
                />
                <SummaryCard
                  label="Pending approval"
                  value={counts.pending}
                  accent="warning"
                  icon={<FactCheckOutlinedIcon fontSize="small" />}
                />
                <SummaryCard
                  label="Needs review"
                  value={counts.review}
                  accent="info"
                  icon={<MarkEmailReadOutlinedIcon fontSize="small" />}
                />
              </Box>

              <Paper
                variant="outlined"
                sx={{ borderRadius: 3, overflow: 'hidden', bgcolor: 'background.paper' }}
              >
                <Stack
                  direction={{ xs: 'column', lg: 'row' }}
                  justifyContent="space-between"
                  alignItems={{ xs: 'stretch', lg: 'center' }}
                  spacing={1.5}
                  sx={{ p: { xs: 2, sm: 2.5 }, borderBottom: 1, borderColor: 'divider' }}
                >
                  <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
                    {(
                      [
                        ['all', 'All cases', counts.total],
                        ['pending', 'Pending approval', counts.pending],
                        ['review', 'Needs review', counts.review],
                        [
                          'closed',
                          'Closed',
                          cases.filter((item) =>
                            ['COMPLETED', 'REJECTED', 'INELIGIBLE', 'FAILED'].includes(item.status),
                          ).length,
                        ],
                      ] as [StatusFilter, string, number][]
                    ).map(([value, label, count]) => (
                      <Chip
                        key={value}
                        clickable
                        onClick={() => {
                          setStatusFilter(value);
                          setPage(0);
                        }}
                        label={`${label}  ${count}`}
                        color={statusFilter === value ? 'primary' : 'default'}
                        variant={statusFilter === value ? 'filled' : 'outlined'}
                        sx={{ fontWeight: 650 }}
                      />
                    ))}
                  </Stack>
                  <TextField
                    size="small"
                    value={search}
                    onChange={(event) => {
                      setSearch(event.target.value);
                      setPage(0);
                    }}
                    placeholder="Search cases"
                    sx={{
                      width: { xs: '100%', lg: 290 },
                      '& .MuiOutlinedInput-root': { borderRadius: 2 },
                    }}
                    InputProps={{
                      startAdornment: (
                        <InputAdornment position="start">
                          <SearchRoundedIcon fontSize="small" color="action" />
                        </InputAdornment>
                      ),
                    }}
                  />
                </Stack>
                {error && (
                  <Alert severity="error" sx={{ m: 2 }}>
                    {error}
                  </Alert>
                )}
                {loading ? (
                  <Box sx={{ display: 'grid', placeItems: 'center', p: 8 }}>
                    <CircularProgress size={28} />
                  </Box>
                ) : visibleCases.length === 0 ? (
                  <Box sx={{ textAlign: 'center', p: { xs: 5, sm: 8 } }}>
                    <Avatar
                      sx={{ mx: 'auto', mb: 1.5, bgcolor: 'action.hover', color: 'text.secondary' }}
                    >
                      <InboxOutlinedIcon />
                    </Avatar>
                    <Typography fontWeight={700}>
                      {cases.length ? 'No matching cases' : 'Your inbox is clear'}
                    </Typography>
                    <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
                      {cases.length
                        ? 'Try another search or filter.'
                        : 'New customer requests will appear here.'}
                    </Typography>
                  </Box>
                ) : (
                  <>
                    <TableContainer
                      sx={{
                        display: { xs: 'none', md: 'block' },
                        maxHeight: 'calc(100vh - 370px)',
                        minHeight: 300,
                      }}
                    >
                      <Table stickyHeader aria-label="Support cases" sx={{ minWidth: 780 }}>
                        <TableHead>
                          <TableRow>
                            <TableCell
                              sx={{
                                bgcolor: '#f8fafc',
                                fontSize: 11,
                                letterSpacing: '.08em',
                                fontWeight: 800,
                                color: 'text.secondary',
                                textTransform: 'uppercase',
                              }}
                            >
                              Case
                            </TableCell>
                            <TableCell
                              sx={{
                                bgcolor: '#f8fafc',
                                fontSize: 11,
                                letterSpacing: '.08em',
                                fontWeight: 800,
                                color: 'text.secondary',
                                textTransform: 'uppercase',
                              }}
                            >
                              Status
                            </TableCell>
                            <TableCell
                              sx={{
                                bgcolor: '#f8fafc',
                                fontSize: 11,
                                letterSpacing: '.08em',
                                fontWeight: 800,
                                color: 'text.secondary',
                                textTransform: 'uppercase',
                              }}
                            >
                              Policy
                            </TableCell>
                            <TableCell
                              sx={{
                                bgcolor: '#f8fafc',
                                fontSize: 11,
                                letterSpacing: '.08em',
                                fontWeight: 800,
                                color: 'text.secondary',
                                textTransform: 'uppercase',
                              }}
                            >
                              Received
                            </TableCell>
                            <TableCell
                              align="right"
                              sx={{
                                bgcolor: '#f8fafc',
                                fontSize: 11,
                                letterSpacing: '.08em',
                                fontWeight: 800,
                                color: 'text.secondary',
                                textTransform: 'uppercase',
                              }}
                            >
                              Review
                            </TableCell>
                          </TableRow>
                        </TableHead>
                        <TableBody>
                          {visibleCases
                            .slice(page * rowsPerPage, page * rowsPerPage + rowsPerPage)
                            .map((item) => {
                              const policy = item.evaluations[0];
                              const intent = item.emailAnalyses[0]?.extraction?.intent;
                              return (
                                <TableRow
                                  key={item.id}
                                  hover
                                  onClick={() => setSelectedId(item.id)}
                                  tabIndex={0}
                                  onKeyDown={(event) => {
                                    if (event.key === 'Enter' || event.key === ' ')
                                      setSelectedId(item.id);
                                  }}
                                  sx={{ cursor: 'pointer', '&:last-child td': { borderBottom: 0 } }}
                                >
                                  <TableCell sx={{ py: 1.75 }}>
                                    <Typography
                                      variant="body2"
                                      fontWeight={700}
                                      noWrap
                                      maxWidth={440}
                                    >
                                      {item.subject}
                                    </Typography>
                                    <Stack
                                      direction="row"
                                      spacing={1}
                                      alignItems="center"
                                      sx={{ mt: 0.55 }}
                                    >
                                      <Typography variant="caption" color="text.secondary" noWrap>
                                        {item.emailMessages[0]?.sender ?? 'Unknown sender'}
                                      </Typography>
                                      {intent && (
                                        <Chip
                                          size="small"
                                          label={prettyLabel(intent)}
                                          variant="outlined"
                                          sx={{ height: 20, fontSize: 10, borderColor: 'divider' }}
                                        />
                                      )}
                                    </Stack>
                                  </TableCell>
                                  <TableCell>
                                    <StatusChip status={item.status} />
                                  </TableCell>
                                  <TableCell>
                                    {policy ? (
                                      <Chip
                                        size="small"
                                        label={prettyLabel(policy.outcome)}
                                        color={statusColor(policy.outcome)}
                                        variant="outlined"
                                      />
                                    ) : (
                                      <Typography variant="caption" color="text.secondary">
                                        Not evaluated
                                      </Typography>
                                    )}
                                  </TableCell>
                                  <TableCell>
                                    <Typography variant="body2">
                                      {new Date(
                                        item.emailMessages[0]?.receivedAt ?? item.createdAt,
                                      ).toLocaleDateString()}
                                    </Typography>
                                    <Typography variant="caption" color="text.secondary">
                                      {new Date(
                                        item.emailMessages[0]?.receivedAt ?? item.createdAt,
                                      ).toLocaleTimeString([], {
                                        hour: '2-digit',
                                        minute: '2-digit',
                                      })}
                                    </Typography>
                                  </TableCell>
                                  <TableCell align="right">
                                    <Button
                                      size="small"
                                      variant="text"
                                      endIcon={<ArrowForwardRoundedIcon />}
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        setSelectedId(item.id);
                                      }}
                                      sx={{ fontWeight: 700, whiteSpace: 'nowrap' }}
                                    >
                                      Open case
                                    </Button>
                                  </TableCell>
                                </TableRow>
                              );
                            })}
                        </TableBody>
                      </Table>
                    </TableContainer>
                    <Stack spacing={1} sx={{ display: { xs: 'flex', md: 'none' }, p: 1.25 }}>
                      {visibleCases
                        .slice(page * rowsPerPage, page * rowsPerPage + rowsPerPage)
                        .map((item) => (
                          <Paper
                            key={item.id}
                            variant="outlined"
                            onClick={() => setSelectedId(item.id)}
                            role="button"
                            tabIndex={0}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' || event.key === ' ')
                                setSelectedId(item.id);
                            }}
                            sx={{ p: 1.75, borderRadius: 2.5, cursor: 'pointer' }}
                          >
                            <Stack direction="row" justifyContent="space-between" spacing={1}>
                              <Typography variant="body2" fontWeight={700} sx={{ minWidth: 0 }}>
                                {item.subject}
                              </Typography>
                              <StatusChip status={item.status} />
                            </Stack>
                            <Typography
                              variant="caption"
                              color="text.secondary"
                              noWrap
                              display="block"
                              sx={{ mt: 0.5 }}
                            >
                              {item.emailMessages[0]?.sender ?? 'Unknown sender'}
                            </Typography>
                            <Stack
                              direction="row"
                              spacing={0.75}
                              flexWrap="wrap"
                              useFlexGap
                              sx={{ mt: 1 }}
                            >
                              {item.evaluations[0] && (
                                <Chip
                                  size="small"
                                  color={statusColor(item.evaluations[0].outcome)}
                                  variant="outlined"
                                  label={`Policy · ${prettyLabel(item.evaluations[0].outcome)}`}
                                />
                              )}
                              <Chip
                                size="small"
                                variant="outlined"
                                label={new Date(
                                  item.emailMessages[0]?.receivedAt ?? item.createdAt,
                                ).toLocaleDateString()}
                              />
                            </Stack>
                            <Button
                              fullWidth
                              size="small"
                              endIcon={<ArrowForwardRoundedIcon />}
                              sx={{ mt: 1.25 }}
                              onClick={(event) => {
                                event.stopPropagation();
                                setSelectedId(item.id);
                              }}
                            >
                              Open case
                            </Button>
                          </Paper>
                        ))}
                    </Stack>
                    <TablePagination
                      component="div"
                      count={visibleCases.length}
                      page={page}
                      onPageChange={(_event, nextPage) => setPage(nextPage)}
                      rowsPerPage={rowsPerPage}
                      rowsPerPageOptions={rowsPerPageOptions}
                      onRowsPerPageChange={(event) => {
                        setRowsPerPage(Number(event.target.value));
                        setPage(0);
                      }}
                      sx={{
                        borderTop: 1,
                        borderColor: 'divider',
                        '& .MuiTablePagination-toolbar': { minHeight: 52 },
                      }}
                    />
                  </>
                )}
              </Paper>
            </>
          )}
        </Box>
      </Box>

      <Dialog
        open={Boolean(selectedId)}
        onClose={() => setSelectedId('')}
        fullScreen={fullScreenDialog}
        fullWidth
        maxWidth="lg"
        scroll="paper"
        PaperProps={{
          sx: {
            borderRadius: fullScreenDialog ? 0 : 3,
            overflow: 'hidden',
            maxHeight: 'min(92vh, 1000px)',
          },
        }}
      >
        <DialogTitle
          sx={{
            p: { xs: 2, sm: 2.75 },
            borderBottom: 1,
            borderColor: 'divider',
            bgcolor: 'background.paper',
          }}
        >
          {detail ? (
            <Stack
              direction="row"
              justifyContent="space-between"
              alignItems="flex-start"
              spacing={2}
            >
              <Box minWidth={0}>
                <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 0.75 }}>
                  <Typography
                    variant="overline"
                    color="primary.main"
                    fontWeight={800}
                    letterSpacing=".12em"
                  >
                    CASE INVESTIGATION
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    {detail.id}
                  </Typography>
                </Stack>
                <Typography
                  variant="h6"
                  fontWeight={750}
                  letterSpacing="-.02em"
                  sx={{ overflowWrap: 'anywhere' }}
                >
                  {detail.subject}
                </Typography>
                <Stack direction="row" spacing={0.75} flexWrap="wrap" useFlexGap sx={{ mt: 1 }}>
                  <StatusChip status={detail.status} />
                  <Chip
                    size="small"
                    variant="outlined"
                    label={`Latest email: ${prettyLabel(latestAnalysis?.status)}`}
                  />
                  {typeof latestAnalysis?.extraction?.intent === 'string' && (
                    <Chip
                      size="small"
                      color="primary"
                      variant="outlined"
                      label={prettyLabel(String(latestAnalysis.extraction.intent))}
                    />
                  )}
                </Stack>
              </Box>
              <Tooltip title="Close case details">
                <IconButton onClick={() => setSelectedId('')} aria-label="Close case details">
                  <CloseRoundedIcon />
                </IconButton>
              </Tooltip>
            </Stack>
          ) : (
            <Stack direction="row" justifyContent="space-between" alignItems="center">
              <Typography variant="h6">Loading case</Typography>
              <IconButton onClick={() => setSelectedId('')} aria-label="Close case details">
                <CloseRoundedIcon />
              </IconButton>
            </Stack>
          )}
        </DialogTitle>
        <DialogContent sx={{ p: { xs: 1.5, sm: 2.75 }, bgcolor: '#f6f8fb' }}>
          {detailError ? (
            <Alert severity="error" sx={{ mb: 2 }}>
              {detailError}
            </Alert>
          ) : !detail ? (
            <Box sx={{ display: 'grid', placeItems: 'center', minHeight: 280 }}>
              <CircularProgress />
            </Box>
          ) : (
            <Stack spacing={2.25}>
              <Box
                sx={{
                  display: 'grid',
                  gridTemplateColumns: { xs: '1fr', md: 'minmax(0, 1.25fr) minmax(300px, .75fr)' },
                  gap: 2.25,
                  alignItems: 'start',
                  pt: { xs: 1.5, sm: 2.75 },
                }}
              >
                <Stack spacing={2.25}>
                  <DetailSection
                    icon={<MarkEmailReadOutlinedIcon fontSize="small" />}
                    eyebrow="CUSTOMER REQUEST"
                    title="Message and extracted details"
                  >
                    <Box
                      sx={{
                        display: 'grid',
                        gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' },
                        gap: 1.25,
                        mb: 2,
                      }}
                    >
                      <Fact
                        label="Intent"
                        value={prettyLabel(String(latestAnalysis?.extraction?.intent ?? 'Unknown'))}
                      />
                      <Fact
                        label="Requested amount"
                        value={String(
                          latestAnalysis?.extraction?.requestedAmountText ?? 'Not provided',
                        )}
                      />
                      <Fact
                        label="Transaction reference"
                        value={String(
                          latestAnalysis?.extraction?.transactionReferenceCandidate ??
                            'Not provided',
                        )}
                      />
                      <Fact
                        label="Reason"
                        value={String(latestAnalysis?.extraction?.reason ?? 'Not provided')}
                      />
                    </Box>
                    <Stack spacing={2.25}>
                      {detail.emailMessages.map((message) => (
                        <Paper
                          key={message.id}
                          variant="outlined"
                          sx={{ p: 2, borderRadius: 2.5, bgcolor: '#fbfcfe', overflowX: 'scroll' }}
                        >
                          <Stack
                            direction="row"
                            justifyContent="space-between"
                            spacing={1}
                            sx={{ mb: 1 }}
                          >
                            <Typography variant="caption" fontWeight={650}>
                              {message.sender}
                            </Typography>
                            <Typography variant="caption" color="text.secondary">
                              {new Date(message.receivedAt).toLocaleString()}
                            </Typography>
                          </Stack>
                          <Typography variant="body2" fontWeight={700}>
                            {message.subject}
                          </Typography>
                          <Typography
                            variant="body2"
                            color="text.secondary"
                            sx={{ whiteSpace: 'pre-wrap', mt: 1, lineHeight: 1.7 }}
                          >
                            {message.bodyText}
                          </Typography>
                        </Paper>
                      ))}
                    </Stack>
                  </DetailSection>

                  <DetailSection
                    icon={<FactCheckOutlinedIcon fontSize="small" />}
                    eyebrow="DETERMINISTIC REVIEW"
                    title="Policy evaluation"
                  >
                    {detail.evaluations.length ? (
                      detail.evaluations.map((evaluation, index) => (
                        <Paper
                          key={evaluation.id}
                          variant="outlined"
                          sx={{
                            p: 2,
                            borderRadius: 2.5,
                            mb: index < detail.evaluations.length - 1 ? 1.25 : 0,
                            bgcolor: '#fbfcfe',
                          }}
                        >
                          <Stack
                            direction="row"
                            alignItems="center"
                            justifyContent="space-between"
                            spacing={1}
                            flexWrap="wrap"
                            useFlexGap
                          >
                            <Typography variant="body2" fontWeight={700}>
                              {evaluation.policyVersion.policy.name} · v
                              {evaluation.policyVersion.version}
                            </Typography>
                            <Chip
                              size="small"
                              color={statusColor(evaluation.outcome)}
                              label={prettyLabel(evaluation.outcome)}
                            />
                          </Stack>
                          <Typography variant="h6" fontWeight={750} sx={{ mt: 1 }}>
                            {formatMoney(evaluation.evaluatedAmountMinor, evaluation.currency)}{' '}
                            <Typography component="span" variant="caption" color="text.secondary">
                              requested
                            </Typography>
                          </Typography>
                          <Stack
                            direction="row"
                            spacing={0.75}
                            flexWrap="wrap"
                            useFlexGap
                            sx={{ mt: 1 }}
                          >
                            {(evaluation.reasonCodes.length
                              ? evaluation.reasonCodes
                              : ['No policy exceptions recorded']
                            ).map((reason) => (
                              <Chip
                                key={reason}
                                size="small"
                                variant="outlined"
                                label={prettyLabel(reason)}
                              />
                            ))}
                          </Stack>
                          <Divider sx={{ my: 1.5 }} />
                          <Typography
                            variant="caption"
                            color="text.secondary"
                            fontWeight={750}
                            letterSpacing=".08em"
                          >
                            VERIFIED EVIDENCE
                          </Typography>
                          <Box
                            sx={{
                              display: 'grid',
                              gridTemplateColumns: { xs: '1fr 1fr', sm: 'repeat(4, 1fr)' },
                              gap: 1,
                              mt: 1,
                            }}
                          >
                            <Fact
                              label="Transaction"
                              value={String(
                                evaluation.evidence.verifiedTransactionReference ?? 'Not matched',
                              )}
                            />
                            <Fact
                              label="Payment status"
                              value={prettyLabel(
                                String(evaluation.evidence.transactionStatus ?? 'Unknown'),
                              )}
                            />
                            <Fact
                              label="Refunded"
                              value={formatMoney(
                                Number(evaluation.evidence.refundedMinor ?? 0),
                                evaluation.currency,
                              )}
                            />
                            <Fact
                              label="Refund reserved"
                              value={formatMoney(
                                Number(evaluation.evidence.reservedRefundMinor ?? 0),
                                evaluation.currency,
                              )}
                            />
                          </Box>
                          {detail.status === 'PENDING_APPROVAL' && index === 0 && (
                            <>
                              {hasApproverRole &&
                                evaluation.outcome.toUpperCase() === 'ELIGIBLE' && (
                                  <FormControlLabel
                                    sx={{ mt: 1.25, alignItems: 'flex-start' }}
                                    control={
                                      <Checkbox
                                        checked={identityVerified}
                                        onChange={(event) =>
                                          setIdentityVerified(event.target.checked)
                                        }
                                        size="small"
                                      />
                                    }
                                    label={
                                      <Typography variant="body2" sx={{ pt: 0.45 }}>
                                        I independently verified the requester’s identity
                                      </Typography>
                                    }
                                  />
                                )}
                              <Stack
                                direction={{ xs: 'column', sm: 'row' }}
                                spacing={1}
                                sx={{ mt: 1.5 }}
                              >
                                {hasApproverRole && (
                                  <>
                                    <Button
                                      variant="contained"
                                      disableElevation
                                      disabled={
                                        evaluation.outcome.toUpperCase() !== 'ELIGIBLE' ||
                                        !identityVerified
                                      }
                                      onClick={() => void submitDecision('APPROVED')}
                                      endIcon={<ArrowForwardRoundedIcon />}
                                    >
                                      Approve refund
                                    </Button>
                                    <Button
                                      variant="outlined"
                                      color="error"
                                      onClick={() => void submitDecision('REJECTED')}
                                    >
                                      Reject
                                    </Button>
                                  </>
                                )}
                                {canRequestInformation && (
                                  <Button
                                    variant="text"
                                    onClick={() => setInformationRequestOpen(true)}
                                  >
                                    Request information
                                  </Button>
                                )}
                              </Stack>
                            </>
                          )}
                        </Paper>
                      ))
                    ) : (
                      <Alert severity="info" variant="outlined">
                        No policy evaluation has been recorded for this case.
                      </Alert>
                    )}
                  </DetailSection>
                </Stack>

                <Stack spacing={2.25}>
                  <DetailSection
                    icon={<PersonOutlineRoundedIcon fontSize="small" />}
                    eyebrow="MATCHED CUSTOMER"
                    title="Customer record"
                  >
                    {detail.customer ? (
                      <>
                        <Typography variant="subtitle1" fontWeight={700}>
                          {detail.customer.displayName ?? 'Customer'}
                        </Typography>
                        <Typography variant="body2" color="text.secondary">
                          {detail.customer.email}
                        </Typography>
                        <Chip
                          size="small"
                          color="success"
                          variant="outlined"
                          label="Stored customer match"
                          sx={{ mt: 1.25 }}
                        />
                      </>
                    ) : (
                      <Alert severity="warning" variant="outlined">
                        No stored customer record was matched. Manual review is required.
                      </Alert>
                    )}
                  </DetailSection>

                  <DetailSection
                    icon={<ReceiptLongOutlinedIcon fontSize="small" />}
                    eyebrow="TRUSTED RECORDS"
                    title="Transactions"
                    action={<Chip size="small" label={detail.customer?.transactions.length ?? 0} />}
                  >
                    {detail.customer?.transactions.length ? (
                      <Stack spacing={1}>
                        {detail.customer.transactions.map((transaction) => (
                          <Paper
                            key={transaction.id}
                            variant="outlined"
                            sx={{ p: 1.5, borderRadius: 2.25, bgcolor: '#fbfcfe' }}
                          >
                            <Stack
                              direction="row"
                              justifyContent="space-between"
                              alignItems="center"
                              spacing={1}
                            >
                              <Typography
                                variant="body2"
                                fontWeight={700}
                                sx={{ overflowWrap: 'anywhere' }}
                              >
                                {transaction.providerReference}
                              </Typography>
                              <StatusChip status={transaction.status} />
                            </Stack>
                            <Typography variant="h6" fontWeight={750} sx={{ mt: 0.75 }}>
                              {formatMoney(transaction.amountMinor, transaction.currency)}
                            </Typography>
                            <Typography variant="caption" color="text.secondary">
                              {transaction.productCode ?? 'Product unrecorded'} ·{' '}
                              {new Date(transaction.purchasedAt).toLocaleDateString()}
                            </Typography>
                          </Paper>
                        ))}
                      </Stack>
                    ) : (
                      <Typography variant="body2" color="text.secondary">
                        No transaction records are linked to this customer.
                      </Typography>
                    )}
                  </DetailSection>

                  <DetailSection
                    icon={<FactCheckOutlinedIcon fontSize="small" />}
                    eyebrow="HUMAN DECISIONS"
                    title="Approval history"
                  >
                    {detail.approvals.length ? (
                      <Stack spacing={1.25}>
                        {detail.approvals.map((approval) => (
                          <Box
                            key={approval.id}
                            sx={{
                              borderLeft: 2,
                              borderColor:
                                approval.decision === 'APPROVED'
                                  ? 'success.main'
                                  : approval.decision === 'REJECTED'
                                    ? 'error.main'
                                    : 'warning.main',
                              pl: 1.5,
                            }}
                          >
                            <Stack direction="row" justifyContent="space-between" spacing={1}>
                              <Typography variant="body2" fontWeight={700}>
                                {prettyLabel(approval.decision)}
                              </Typography>
                              <Typography variant="caption" color="text.secondary">
                                {new Date(approval.createdAt).toLocaleDateString()}
                              </Typography>
                            </Stack>
                            <Typography variant="caption" color="text.secondary">
                              {approval.approver.displayName} ·{' '}
                              {formatMoney(approval.amountMinor, approval.currency)}
                            </Typography>
                            {approval.customerIdentityVerified && (
                              <Chip
                                size="small"
                                color="success"
                                variant="outlined"
                                label="Identity attested"
                                sx={{ mt: 0.5, height: 22 }}
                              />
                            )}
                            {approval.refundOperation && (
                              <>
                                <Stack
                                  direction="row"
                                  spacing={1}
                                  alignItems="center"
                                  sx={{ mt: 0.75 }}
                                >
                                  <Chip
                                    size="small"
                                    color={statusColor(approval.refundOperation.status)}
                                    label={`Refund ${prettyLabel(approval.refundOperation.status)}`}
                                  />
                                  <Typography variant="caption" color="text.secondary">
                                    {formatMoney(
                                      approval.refundOperation.amountMinor,
                                      approval.refundOperation.currency,
                                    )}
                                    {approval.refundOperation.lastProviderStatus
                                      ? ` · Paystack ${prettyLabel(approval.refundOperation.lastProviderStatus)}`
                                      : ''}
                                  </Typography>
                                </Stack>
                                <Typography
                                  variant="caption"
                                  color="text.secondary"
                                  display="block"
                                >
                                  {refundOperationMessage(approval.refundOperation)}
                                </Typography>
                              </>
                            )}
                            {approval.reason && (
                              <Typography variant="body2" sx={{ mt: 0.5 }}>
                                {approval.reason}
                              </Typography>
                            )}
                          </Box>
                        ))}
                      </Stack>
                    ) : (
                      <Typography variant="body2" color="text.secondary">
                        No human decision recorded.
                      </Typography>
                    )}
                  </DetailSection>
                  <DetailSection
                    icon={<FactCheckOutlinedIcon fontSize="small" />}
                    eyebrow="AUDIT TRAIL"
                    title="Case activity"
                  >
                    {detail.audits.length ? (
                      <Stack spacing={1.25}>
                        {detail.audits.map((event) => (
                          <Box
                            key={event.id}
                            sx={{ borderLeft: 2, borderColor: 'primary.main', pl: 1.5 }}
                          >
                            <Stack direction="row" justifyContent="space-between" spacing={1}>
                              <Typography variant="body2" fontWeight={700}>
                                {prettyLabel(event.action.replaceAll('.', '_'))}
                              </Typography>
                              <Typography variant="caption" color="text.secondary">
                                {new Date(event.createdAt).toLocaleString()}
                              </Typography>
                            </Stack>
                            {typeof event.metadata.request === 'string' && (
                              <Typography variant="body2" sx={{ mt: 0.5 }}>
                                {event.metadata.request}
                              </Typography>
                            )}
                            {event.metadata.delivered === false && (
                              <Typography variant="caption" color="text.secondary">
                                Recorded in RefundPilot; not sent to the customer.
                              </Typography>
                            )}
                            {Array.isArray(event.metadata.reasonCodes) && (
                              <Typography variant="caption" color="text.secondary">
                                {(event.metadata.reasonCodes as string[])
                                  .map(prettyLabel)
                                  .join(' · ')}
                              </Typography>
                            )}
                          </Box>
                        ))}
                      </Stack>
                    ) : (
                      <Typography variant="body2" color="text.secondary">
                        No activity recorded.
                      </Typography>
                    )}
                    {detail.notifications.length > 0 && (
                      <Stack spacing={0.75} sx={{ mt: 1.5 }}>
                        <Typography variant="caption" color="text.secondary" fontWeight={700}>
                          CUSTOMER EMAIL DELIVERY
                        </Typography>
                        {detail.notifications.map((notification) => (
                          <Stack
                            key={notification.id}
                            direction="row"
                            justifyContent="space-between"
                          >
                            <Typography variant="body2">
                              {prettyLabel(notification.outcome)}
                            </Typography>
                            <Chip
                              size="small"
                              label={prettyLabel(notification.status)}
                              color={notification.status === 'SENT' ? 'success' : 'warning'}
                            />
                          </Stack>
                        ))}
                      </Stack>
                    )}
                  </DetailSection>
                  {['COMPLETED', 'FAILED', 'REJECTED'].includes(detail.status) &&
                    !detail.notifications.some(
                      (item) => item.outcome.toUpperCase() === detail.status,
                    ) && (
                      <Button
                        variant="contained"
                        disabled={notificationBusy || !detail.customer}
                        onClick={() => void sendOutcomeNotification()}
                      >
                        {notificationBusy
                          ? 'Sending customer update…'
                          : 'Send customer outcome email'}
                      </Button>
                    )}
                  {canRequestInformation &&
                    ['MANUAL_REVIEW', 'NEEDS_INFORMATION', 'PENDING_APPROVAL'].includes(
                      detail.status,
                    ) && (
                      <Button variant="outlined" onClick={() => setInformationRequestOpen(true)}>
                        Request more information
                      </Button>
                    )}
                </Stack>
              </Box>
              {detailError && <Alert severity="error">{detailError}</Alert>}
            </Stack>
          )}
        </DialogContent>
      </Dialog>
      <Dialog
        open={informationRequestOpen}
        onClose={() => !informationRequestBusy && setInformationRequestOpen(false)}
        fullWidth
        maxWidth="sm"
      >
        <DialogTitle>Request more information</DialogTitle>
        <DialogContent>
          <Alert severity="info" sx={{ mb: 2 }}>
            This records what the customer needs to provide and moves the case to Needs information.
            It will not send an email.
          </Alert>
          <TextField
            autoFocus
            fullWidth
            multiline
            minRows={3}
            label="Information needed from the customer"
            value={informationRequestText}
            onChange={(event) => setInformationRequestText(event.target.value)}
            inputProps={{ maxLength: 2000 }}
          />
          <Stack direction="row" justifyContent="flex-end" spacing={1} sx={{ mt: 2 }}>
            <Button
              onClick={() => setInformationRequestOpen(false)}
              disabled={informationRequestBusy}
            >
              Cancel
            </Button>
            <Button
              variant="contained"
              onClick={() => void recordInformationRequest()}
              disabled={!informationRequestText.trim() || informationRequestBusy}
            >
              {informationRequestBusy ? 'Recording…' : 'Record request'}
            </Button>
          </Stack>
        </DialogContent>
      </Dialog>
    </Box>
  );
}

function SummaryCard({
  label,
  value,
  accent,
  icon,
}: {
  label: string;
  value: number;
  accent: 'primary' | 'warning' | 'info';
  icon: React.ReactNode;
}) {
  return (
    <Paper
      variant="outlined"
      sx={{
        p: 2,
        borderRadius: 2.5,
        display: 'flex',
        alignItems: 'center',
        gap: 1.5,
        bgcolor: 'background.paper',
      }}
    >
      <Avatar
        variant="rounded"
        sx={{ width: 38, height: 38, bgcolor: `${accent}.light`, color: `${accent}.dark` }}
      >
        {icon}
      </Avatar>
      <Box>
        <Typography variant="h6" fontWeight={750} lineHeight={1.1}>
          {value}
        </Typography>
        <Typography variant="caption" color="text.secondary">
          {label}
        </Typography>
      </Box>
    </Paper>
  );
}

function StatusChip({ status }: { status: string }) {
  return (
    <Chip
      size="small"
      color={statusColor(status)}
      variant={statusColor(status) === 'default' ? 'outlined' : 'filled'}
      label={prettyLabel(status)}
      sx={{ fontWeight: 700, textTransform: 'none' }}
    />
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <Box sx={{ minWidth: 0, p: 1.1, borderRadius: 1.75, bgcolor: 'action.hover' }}>
      <Typography variant="caption" color="text.secondary" display="block">
        {label}
      </Typography>
      <Typography variant="body2" fontWeight={650} sx={{ overflowWrap: 'anywhere' }}>
        {value}
      </Typography>
    </Box>
  );
}
