import { translate as t, useLanguage } from '@/i18n';
/* eslint-disable security/detect-object-injection -- Dynamic keys below come from fixed field/role lists; imported profiles are validated by the API. */
import { useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  FormControlLabel,
  MenuItem,
  Link as MuiLink,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import type {
  EndpointSupport,
  ProductionProfile,
  ProductionSignal,
} from '@performance-dashboard/shared';
import { Link } from 'react-router-dom';
import MachineForm from '@/features/machines/components/MachineForm';
import { useMachineStore } from '@/stores/useMachineStore';
import { productionRequest, downloadJson } from './productionApi';

const roles = ['state', 'total', 'good', 'reject'] as const;
const emptySignal = (nodeKey: string): ProductionSignal => ({
  nodeKey,
  namespaceUri: '',
  identifier: `s=${nodeKey}`,
  dataType: 'Int32',
  unit: null,
  scale: 1,
});
const initial: ProductionProfile = {
  version: 1,
  name: 'Production line',
  endpointModel: 'Owned simulator v1',
  signals: {
    state: emptySignal('ProductionState'),
    total: emptySignal('ProductionCount'),
    good: emptySignal('GoodCount'),
    reject: emptySignal('RejectCount'),
  },
  states: { running: [1], idle: [0], fault: [2], planned: [3] },
  idealCycleMs: 2000,
  maxGapSeconds: 20,
  counterPolicy: 'reject-decrease',
};
interface Suggestions {
  models: { uri: string; name: string }[];
  standardModel: boolean;
  suggestions: {
    role: (typeof roles)[number];
    nodeKey: string;
    namespaceUri: string;
    identifier: string;
    dataType: string;
    browsePath: string;
    confidence: 'high' | 'low';
    rule: string;
    model: string | null;
    states?: ProductionProfile['states'];
  }[];
  notes: string[];
  truncated: boolean;
  limitations: string[];
}
interface Preview {
  ready: boolean;
  namespaces: string[];
  identity: string;
  securityMode: string;
  trust: string;
  currentMappings: { nodeKey: string; nodeId: string }[];
  signals: {
    role: string;
    nodeKey: string;
    nodeId: string;
    quality: string;
    value: unknown;
    actualType: string;
    sourceTime: string | null;
    good: boolean;
  }[];
  checkedAt: string;
  endpointBuild: {
    manufacturerName: string | null;
    productName: string | null;
    softwareVersion: string | null;
  };
  endpointSupport: EndpointSupport;
}
const endpointSupportText: Record<EndpointSupport, string> = {
  'matches-declaration': 'Matches a build declared by this profile.',
  'not-declared': 'This profile declares no endpoint builds.',
  mismatch: 'Not among the builds declared by this profile. Review the mapping before saving.',
  unknown: 'The endpoint did not report its complete build, so it cannot be compared.',
};

/**
 *
 */
export default function CommissioningPanel() {
  useLanguage((s) => s.language);
  const machines = useMachineStore((s) => s.machines);
  const fetchMachines = useMachineStore((s) => s.fetchMachines);
  const addMachine = useMachineStore((s) => s.addMachine);
  const [machineId, setMachineId] = useState('');
  const [profile, setProfile] = useState<ProductionProfile>(initial);
  const [stateText, setStateText] = useState(
    Object.fromEntries(
      Object.entries(initial.states).map(([key, values]) => [key, values.join(',')]),
    ),
  );
  const replaceProfile = (value: ProductionProfile) => {
    setProfile(value);
    setStateText(
      Object.fromEntries(
        Object.entries(value.states).map(([key, values]) => [key, values.join(',')]),
      ),
    );
    setReviewed(false);
  };
  const [showMachine, setShowMachine] = useState(false);
  const [preview, setPreview] = useState<Preview>();
  const [previewKey, setPreviewKey] = useState('');
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<{ dashboardId: string | null; connection: string }>();
  // Declared manually: the signal is left out and reviewed operator declarations describe it.
  const [manualState, setManualState] = useState(false),
    [manualCounts, setManualCounts] = useState(false);
  const mapped = {
    ...profile,
    signals: Object.fromEntries(
      Object.entries(profile.signals).filter(([role]) =>
        role === 'state' ? !manualState : !manualCounts,
      ),
    ) as ProductionProfile['signals'],
  };
  const manualOnly = !Object.keys(mapped.signals).length;
  const [suggested, setSuggested] = useState<Suggestions>();
  // A suggestion only fills the form; preview and review still decide what is saved.
  const applySuggestion = (s: Suggestions['suggestions'][number]) => {
    changeSignal(s.role, {
      nodeKey: s.nodeKey,
      namespaceUri: s.namespaceUri,
      identifier: s.identifier,
      dataType: s.dataType,
      unit: null,
      scale: 1,
    });
    if (s.role === 'state') setManualState(false);
    else setManualCounts(false);
    if (s.states) {
      setProfile((p) => ({ ...p, states: s.states! }));
      setStateText(
        Object.fromEntries(
          Object.entries(s.states).map(([key, values]) => [key, values.join(',')]),
        ),
      );
    }
    setReviewed(false);
  };
  const [profiles, setProfiles] = useState<{ id: number; profile: ProductionProfile }[]>([]);
  useEffect(() => {
    void fetchMachines();
    void productionRequest<typeof profiles>('/profiles')
      .then(setProfiles)
      .catch((e) => setError(String(e)));
  }, [fetchMachines]);
  const key = JSON.stringify([machineId, mapped]);
  const changeSignal = (role: (typeof roles)[number], patch: Partial<ProductionSignal>) =>
    setProfile((p) => ({
      ...p,
      signals: { ...p.signals, [role]: { ...(p.signals[role] ?? emptySignal(role)), ...patch } },
    }));
  /**
   *
   * @param withProfile
   */
  async function inspect(withProfile: boolean) {
    setBusy(true);
    setError('');
    setReviewed(false);
    setSaved(undefined);
    try {
      const result = await productionRequest<Preview>(
        `/machines/${machineId}/inspect`,
        withProfile ? { profile: mapped } : {},
      );
      setPreview(result);
      setPreviewKey(withProfile ? key : '');
    } catch (e) {
      setError(String(e));
      setPreview(undefined);
    } finally {
      setBusy(false);
    }
  }
  /**
   *
   */
  async function save() {
    setBusy(true);
    setError('');
    try {
      setSaved(
        await productionRequest(`/machines/${machineId}/commission`, {
          profile: mapped,
          reviewed,
        }),
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Stack spacing={2}>
      <Typography variant="h5">{t('Commission a machine')} </Typography>
      <Alert severity="info">
        {t(
          'This flow only reads the selected endpoint using its saved machine identity. Verify permissions, certificate trust and machine-specific meanings before using production equipment.',
        )}{' '}
      </Alert>
      {error && <Alert severity="error">{error}</Alert>}
      <Typography variant="h6">{t('1. Select and check the endpoint')} </Typography>
      <Stack
        direction="row"
        spacing={2}
        useFlexGap
        sx={{
          flexWrap: 'wrap',
        }}
      >
        <TextField
          select
          label={t('Machine to commission')}
          value={machineId}
          // A pending check or suggestion belongs to the machine it was asked for.
          disabled={busy}
          onChange={(e) => {
            setMachineId(e.target.value);
            setPreview(undefined);
            setSuggested(undefined);
            setReviewed(false);
          }}
          sx={{ minWidth: 250 }}
        >
          {machines.map((machine) => (
            <MenuItem key={machine.id} value={machine.id}>
              {machine.name}
            </MenuItem>
          ))}
        </TextField>
        <Button onClick={() => setShowMachine(true)}>{t('Add machine')} </Button>
        <Button disabled={!machineId || busy} onClick={() => void inspect(false)}>
          {t('Check connection')}{' '}
        </Button>
        <Button
          disabled={!machineId || busy}
          onClick={() => {
            setBusy(true);
            setError('');
            setSuggested(undefined);
            void productionRequest<Suggestions>(`/machines/${machineId}/suggest`, {})
              .then(setSuggested)
              .catch((e) => setError(String(e)))
              .finally(() => setBusy(false));
          }}
        >
          {t('Suggest mappings from the information model')}
        </Button>
      </Stack>
      {suggested && (
        <Box sx={{ border: '1px solid', borderColor: 'divider', borderRadius: 1, p: 2 }}>
          <Stack spacing={1}>
            <Typography variant="h6">{t('Mapping suggestions')}</Typography>
            <Alert severity={suggested.standardModel ? 'info' : 'warning'}>
              {suggested.models.length
                ? `${t('Declared information models:')} ${suggested.models.map((m) => m.name).join(', ')}`
                : t(
                    'No standard information model is declared; the suggestions below match browse names only.',
                  )}
            </Alert>
            {suggested.suggestions.map((s) => (
              <Stack
                key={`${s.role}:${s.namespaceUri}:${s.identifier}`}
                direction="row"
                sx={{
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 1,
                }}
              >
                <Typography sx={{ overflowWrap: 'anywhere' }}>
                  {s.role} ← {s.browsePath} · {s.dataType} ·{' '}
                  {s.confidence === 'high' ? t('high confidence') : t('low confidence')} · {s.rule}
                  {s.states
                    ? ` · running ${s.states.running.join(',')}, idle ${s.states.idle.join(',')}, planned ${s.states.planned.join(',')}`
                    : ''}
                </Typography>
                <Button
                  size="small"
                  aria-label={`Use ${s.browsePath} for ${s.role}`}
                  onClick={() => applySuggestion(s)}
                >
                  {t('Use')}
                </Button>
              </Stack>
            ))}
            {!suggested.suggestions.length && (
              <Typography>{t('No candidates found; map the signals manually.')}</Typography>
            )}
            {suggested.notes.map((note) => (
              <Alert key={note} severity="warning">
                {note}
              </Alert>
            ))}
            <Typography variant="body2">{suggested.limitations.join(' ')}</Typography>
          </Stack>
        </Box>
      )}
      <MachineForm
        open={showMachine}
        onClose={() => setShowMachine(false)}
        onSubmit={async (data) => {
          const machine = await addMachine({ ...data, isActive: false });
          setMachineId(String(machine.id));
          setShowMachine(false);
        }}
      />
      {preview && (
        <>
          <Alert severity="info">
            {t('Connected using')} {preview.identity}, {preview.securityMode}. {preview.trust}
            {t('. Checked')} {new Date(preview.checkedAt).toLocaleString()}.
          </Alert>
          <Alert
            severity={
              preview.endpointSupport === 'matches-declaration'
                ? 'success'
                : preview.endpointSupport === 'not-declared'
                  ? 'info'
                  : 'warning'
            }
          >
            {t('Endpoint build:')}{' '}
            {[
              preview.endpointBuild.manufacturerName,
              preview.endpointBuild.productName,
              preview.endpointBuild.softwareVersion,
            ]
              .map((value) => value ?? t('unknown'))
              .join(' · ')}
            . {t(endpointSupportText[preview.endpointSupport])}
          </Alert>
          <Button
            onClick={() =>
              downloadJson(
                {
                  format: 'commissioning-diagnostics-v1',
                  checkedAt: preview.checkedAt,
                  identity: preview.identity,
                  securityMode: preview.securityMode,
                  trust: preview.trust,
                  endpointBuild: preview.endpointBuild,
                  endpointSupport: preview.endpointSupport,
                  ready: preview.ready,
                  signals: preview.signals.map(
                    ({ role, quality, actualType, sourceTime, good }) => ({
                      role,
                      quality,
                      actualType,
                      sourceTime,
                      good,
                    }),
                  ),
                  redacted: [
                    'endpoint',
                    'machine name',
                    'node identifiers',
                    'namespace URIs',
                    'values',
                    'credentials',
                  ],
                },
                'commissioning-diagnostics.json',
              )
            }
          >
            {t('Download redacted diagnostics')}{' '}
          </Button>
        </>
      )}
      <Typography variant="h6">{t('2. Map the signals and their meaning')} </Typography>
      <Stack
        direction="row"
        spacing={2}
        useFlexGap
        sx={{
          flexWrap: 'wrap',
        }}
      >
        <TextField
          label={t('Profile name')}
          value={profile.name}
          onChange={(e) => setProfile((p) => ({ ...p, name: e.target.value }))}
        />
        <TextField
          label={t('Machine model / supported version')}
          value={profile.endpointModel}
          onChange={(e) => setProfile((p) => ({ ...p, endpointModel: e.target.value }))}
        />
        <TextField
          select
          label={t('Reuse a saved profile')}
          value=""
          sx={{ minWidth: 230 }}
          onChange={(e) => {
            replaceProfile(profiles.find((p) => p.id === Number(e.target.value))!.profile);
            setReviewed(false);
          }}
        >
          {profiles.map((p) => (
            <MenuItem value={p.id} key={p.id}>
              {p.profile.name} {t('· revision')} {p.id}
            </MenuItem>
          ))}
        </TextField>
        <Button
          disabled={!preview?.namespaces[1]}
          onClick={() =>
            replaceProfile({
              ...initial,
              signals: Object.fromEntries(
                roles.map((role) => [
                  role,
                  { ...initial.signals[role], namespaceUri: preview!.namespaces[1] },
                ]),
              ) as ProductionProfile['signals'],
            })
          }
        >
          {t('Use owned simulator example')}{' '}
        </Button>
      </Stack>
      <Typography variant="body2">
        {t('Available namespaces:')}{' '}
        {preview?.namespaces.join(' · ') ?? 'Check the connection first'}
        {t('. Importing a profile previews fields here; it does not change the machine.')}{' '}
        <MuiLink
          href="https://github.com/Sparkz400/industrial-performance-dashboard/tree/main/profiles"
          target="_blank"
          rel="noopener noreferrer"
        >
          {t('Browse contributed machine profiles')}
        </MuiLink>
      </Typography>
      <Stack
        direction="row"
        sx={{
          flexWrap: 'wrap',
          gap: 2,
        }}
      >
        <FormControlLabel
          control={
            <Checkbox
              checked={manualState}
              onChange={(e) => {
                setManualState(e.target.checked);
                setReviewed(false);
              }}
            />
          }
          label={t('Machine state declared manually (no state signal)')}
        />
        <FormControlLabel
          control={
            <Checkbox
              checked={manualCounts}
              onChange={(e) => {
                setManualCounts(e.target.checked);
                setReviewed(false);
              }}
            />
          }
          label={t('Counts declared manually (no counter signals)')}
        />
      </Stack>
      {(manualState || manualCounts) && (
        <Alert severity="info">
          {t(
            'Operators declare what has no signal and a supervisor reviews it. Reviewed declarations fill only unknown time or incomplete counts, are labelled as manual and never verify a shift report. Without any signal the machine is not connected and gets no signal dashboard.',
          )}
        </Alert>
      )}
      {roles
        .filter((role) => (role === 'state' ? !manualState : !manualCounts))
        .map((role) => (
          <Box
            key={role}
            sx={{ border: '1px solid', borderColor: 'divider', borderRadius: 1, p: 2 }}
          >
            <Typography
              sx={{
                fontWeight: 'bold',
                mb: 1,
              }}
            >
              {role === 'state' ? t('Machine state') : `${role} counter`}
            </Typography>
            <Stack
              direction="row"
              sx={{
                flexWrap: 'wrap',
                gap: 1,
              }}
            >
              <TextField
                size="small"
                label={`${role} key`}
                value={profile.signals[role]?.nodeKey ?? ''}
                onChange={(e) => changeSignal(role, { nodeKey: e.target.value })}
              />
              <TextField
                size="small"
                label={`${role} namespace URI`}
                value={profile.signals[role]?.namespaceUri ?? ''}
                onChange={(e) => changeSignal(role, { namespaceUri: e.target.value })}
                sx={{ minWidth: 250 }}
              />
              <TextField
                size="small"
                label={`${role} identifier`}
                value={profile.signals[role]?.identifier ?? ''}
                onChange={(e) => changeSignal(role, { identifier: e.target.value })}
              />
              <TextField
                size="small"
                label={`${role} type`}
                value={profile.signals[role]?.dataType ?? ''}
                onChange={(e) => changeSignal(role, { dataType: e.target.value })}
              />
              <TextField
                size="small"
                label={`${role} unit`}
                value={profile.signals[role]?.unit ?? ''}
                onChange={(e) => changeSignal(role, { unit: e.target.value || null })}
              />
              <TextField
                size="small"
                type="number"
                label={`${role} scale`}
                value={profile.signals[role]?.scale ?? 1}
                onChange={(e) => changeSignal(role, { scale: Number(e.target.value) })}
              />
            </Stack>
          </Box>
        ))}
      <Stack
        direction="row"
        sx={{
          flexWrap: 'wrap',
          gap: 2,
        }}
      >
        {(manualState ? [] : (['running', 'idle', 'fault', 'planned'] as const)).map((state) => (
          <TextField
            key={state}
            label={`${state} values (comma separated)`}
            value={stateText[state]}
            onChange={(e) => {
              const text = e.target.value;
              setStateText((previous) => ({ ...previous, [state]: text }));
              setProfile((p) => ({
                ...p,
                states: {
                  ...p.states,
                  [state]: text
                    .split(',')
                    .map((value) => value.trim())
                    .filter(Boolean)
                    .map(Number),
                },
              }));
            }}
          />
        ))}
        <TextField
          label={t('Ideal cycle (milliseconds)')}
          type="number"
          value={profile.idealCycleMs}
          onChange={(e) => setProfile((p) => ({ ...p, idealCycleMs: Number(e.target.value) }))}
        />
        <TextField
          label={t('Unknown after (seconds)')}
          type="number"
          value={profile.maxGapSeconds}
          onChange={(e) => setProfile((p) => ({ ...p, maxGapSeconds: Number(e.target.value) }))}
        />
        <TextField
          select
          label={t('Counter decreases')}
          value={profile.counterPolicy}
          onChange={(e) =>
            setProfile((p) => ({
              ...p,
              counterPolicy: e.target.value as ProductionProfile['counterPolicy'],
              counterModulus:
                e.target.value === 'rollover' ? (p.counterModulus ?? 65536) : undefined,
            }))
          }
        >
          <MenuItem value="reject-decrease">{t('Mark as incomplete')} </MenuItem>
          <MenuItem value="reset-to-zero">{t('Declared reset to zero')} </MenuItem>
          <MenuItem value="rollover">{t('Declared counter rollover')} </MenuItem>
        </TextField>
      </Stack>
      <Stack direction="row" spacing={2}>
        <Button onClick={() => downloadJson(profile, 'machine-profile.json')}>
          {t('Export profile')}{' '}
        </Button>
        <Button component="label">
          {t('Import profile')}{' '}
          <input
            type="file"
            accept="application/json,.json"
            hidden
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              try {
                if (file.size > 65536) throw new Error('Profile exceeds 64 KB');
                const value = JSON.parse(await file.text());
                if (value.version !== 1 || !value.signals)
                  throw new Error('Invalid profile format');
                replaceProfile(
                  await productionRequest<ProductionProfile>('/profiles/validate', {
                    profile: value,
                  }),
                );
                setReviewed(false);
              } catch (error) {
                setError(String(error));
              }
            }}
          />
        </Button>
      </Stack>
      <Typography variant="h6">{t('3. Preview, review and save')} </Typography>
      <Button variant="outlined" disabled={!machineId || busy} onClick={() => void inspect(true)}>
        {t('Preview mapped signals')}{' '}
      </Button>
      {preview?.signals.map((signal) => (
        <Alert key={signal.role} severity={signal.good ? 'success' : 'warning'}>
          {signal.role}: {signal.nodeId} → {String(signal.value)} · {signal.quality} ·{' '}
          {signal.actualType} {t('· source')} {signal.sourceTime ?? 'unknown'}
        </Alert>
      ))}
      {preview && (
        <Typography variant="body2">
          {t('Existing mappings:')}{' '}
          {preview.currentMappings.map((m) => `${m.nodeKey} → ${m.nodeId}`).join('; ') || 'none'}
          {t('. Saving adds or updates the reviewed mappings and preserves other signals.')}{' '}
        </Typography>
      )}
      <FormControlLabel
        control={<Checkbox checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} />}
        label={t(
          'I reviewed the mappings, state meanings, units and counter policy for this machine.',
        )}
      />
      <Button
        variant="contained"
        disabled={
          busy ||
          !machineId ||
          !reviewed ||
          (!manualOnly && (!preview?.ready || previewKey !== key))
        }
        onClick={() => void save()}
      >
        {manualOnly ? t('Save manual profile') : t('Save profile and create dashboard')}{' '}
      </Button>
      {saved && (
        <Alert severity="success">
          {saved.dashboardId ? (
            <>
              {t('Profile saved. Connection:')} {saved.connection}.{' '}
              <Button component={Link} to={`/dashboard/${saved.dashboardId}`}>
                {t('Open machine dashboard')}{' '}
              </Button>
            </>
          ) : (
            t('Manual profile saved. Plan shifts and record reviewed declarations in Production.')
          )}
        </Alert>
      )}
    </Stack>
  );
}
