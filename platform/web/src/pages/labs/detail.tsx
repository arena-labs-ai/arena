import {
  blocksLabDeletion,
  isDestroyableLabInstanceStatus,
  isLabDeletable,
  isLabInstanceSoftDeletable,
  QuotaErrorDetailsSchema,
} from '@arena/api/contract';
import type { Lab, LabInstance, LabWithInstances } from '@arena/api/contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, Eye, EyeOff, ExternalLink, Loader2, Trash2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { LabUsers } from './lab-users.js';
import { ReportScorePanel } from './report-score-panel.js';
import { SolutionAccordions } from './solution-accordions.js';
import { LabStatusBadge } from '../../components/bench/badge.js';
import { BenchCard } from '../../components/bench/card.js';
import { CtaButton } from '../../components/bench/cta-button.js';
import { CoverageRadar } from '../../components/bench/radar-coverage.js';
import { Text } from '../../components/bench/text.js';
import { ConfirmDialog } from '../../components/ui/confirm-dialog.js';
import { UpgradeDialog, type UpgradeReason } from '../../components/upgrade-dialog.js';
import { api, errorCode, errorDetails } from '../../lib/api.js';
import { decorativeRadar } from '../../lib/capabilities.js';
import { cn } from '../../lib/cn.js';
import { formatTimeUntil } from '../../lib/format-expiry.js';
import { useLoginGate } from '../../lib/use-login-gate.js';
import { useNow } from '../../lib/use-now.js';
import { DIFFICULTY_LABELS } from '../../lib/wizard-config.js';

const IN_FLIGHT_LAB_STATUSES: Lab['status'][] = ['building', 'verifying'];
const IN_FLIGHT_INSTANCE_STATUSES: LabInstance['status'][] = ['provisioning', 'destroying'];

const hasActiveWork = (lab: LabWithInstances): boolean =>
  IN_FLIGHT_LAB_STATUSES.includes(lab.status) ||
  lab.instances.some(i => IN_FLIGHT_INSTANCE_STATUSES.includes(i.status));

// Deterministic radar shape per lab so the same lab always renders the same chart.
const radarFor = decorativeRadar;

export const LabDetail = () => {
  const { labId = '' } = useParams<{ labId: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // This page sits behind AuthenticatedLayout, so the user is always logged in
  // here and the gate is a pass-through — wired for consistency in case the
  // lab view becomes public with default built-in labs.
  const { runGated } = useLoginGate();
  const [upgrade, setUpgrade] = useState<{ reason: UpgradeReason; labLimit?: number | undefined } | null>(null);

  const labQuery = useQuery({
    queryKey: ['lab', labId],
    queryFn: () => api.labsGet(labId),
    enabled: labId.length > 0,
    refetchInterval: q => (q.state.data && hasActiveWork(q.state.data) ? 3000 : false),
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['lab', labId] });
  };

  const buildMutation = useMutation({
    mutationFn: () => api.labsBuild(labId),
    onSuccess: () => {
      invalidate();
      toast.success('Build started.');
    },
    onError: (err: Error) => toast.error(`Build failed to start: ${err.message}`),
  });

  const spawnMutation = useMutation({
    mutationFn: () => api.labsInstancesCreate(labId),
    onSuccess: () => {
      invalidate();
      toast.success('Spawning instance.');
    },
    onError: (err: Error) => {
      if (errorCode(err) === 'parallel_limit_reached') {
        const details = QuotaErrorDetailsSchema.safeParse(errorDetails(err)).data;
        setUpgrade({ reason: 'parallel-limit', labLimit: details?.limit });
        return;
      }
      toast.error(`Spawn failed: ${err.message}`);
    },
  });

  const destroyMutation = useMutation({
    mutationFn: (instanceId: string) => api.labsInstancesDestroy(labId, instanceId),
    onSuccess: () => {
      invalidate();
      toast.success('Destroying instance.');
    },
    onError: (err: Error) => toast.error(`Destroy failed: ${err.message}`),
  });

  const deleteInstanceMutation = useMutation({
    mutationFn: (instanceId: string) => api.labsInstancesDelete(labId, instanceId),
    onSuccess: () => {
      invalidate();
      toast.success('Instance removed.');
    },
    onError: (err: Error) => toast.error(`Remove failed: ${err.message}`),
  });

  const deleteMutation = useMutation({
    mutationFn: () => api.labsDelete(labId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['labs'] });
      toast.success('Lab deleted.');
      void navigate('/dashboard');
    },
    onError: (err: Error) => toast.error(`Delete failed: ${err.message}`),
  });

  return (
    <div className="-m-6 min-h-[calc(100vh-65px)] bg-bench-surface px-10 pb-10 pt-6 text-bench-ink">
      <Link to="/dashboard" className="mb-4 flex w-fit items-center hover:underline">
        <Text variant="mono">{'< Back to labs'}</Text>
      </Link>

      {labQuery.isPending ? (
        <Text variant="body" className="text-bench-ink-muted">
          Loading…
        </Text>
      ) : labQuery.isError ? (
        <Text variant="body" className="text-bench-warn">
          Failed to load lab: {labQuery.error.message}
        </Text>
      ) : (
        <LabBody
          lab={labQuery.data}
          onBuild={() => buildMutation.mutate()}
          buildPending={buildMutation.isPending}
          onSpawn={() => runGated(() => spawnMutation.mutate())}
          spawnPending={spawnMutation.isPending}
          onDestroy={id => destroyMutation.mutate(id)}
          destroyPendingId={destroyMutation.isPending ? destroyMutation.variables : null}
          onDeleteInstance={id => deleteInstanceMutation.mutate(id)}
          deleteInstancePendingId={deleteInstanceMutation.isPending ? deleteInstanceMutation.variables : null}
          onDelete={() => deleteMutation.mutate()}
          deletePending={deleteMutation.isPending}
        />
      )}
      <UpgradeDialog
        open={upgrade !== null}
        onOpenChange={open => !open && setUpgrade(null)}
        reason={upgrade?.reason ?? 'parallel-limit'}
        labLimit={upgrade?.labLimit}
        onSubmit={async values => {
          await api.premiumRequest(values);
        }}
      />
    </div>
  );
};

type LabBodyProps = {
  lab: LabWithInstances;
  onBuild: () => void;
  buildPending: boolean;
  onSpawn: () => void;
  spawnPending: boolean;
  onDestroy: (instanceId: string) => void;
  destroyPendingId: string | null;
  onDeleteInstance: (instanceId: string) => void;
  deleteInstancePendingId: string | null;
  onDelete: () => void;
  deletePending: boolean;
};

const LabBody = ({
  lab,
  onBuild,
  buildPending,
  onSpawn,
  spawnPending,
  onDestroy,
  destroyPendingId,
  onDeleteInstance,
  deleteInstancePendingId,
  onDelete,
  deletePending,
}: LabBodyProps) => {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const canBuild = lab.status === 'draft' || lab.status === 'failed';
  const canSpawn = lab.status === 'ready';
  const buildLabel = lab.status === 'failed' ? 'Retry build' : 'Build lab';
  const canDelete = isLabDeletable(lab.status);
  const nonDestroyedInstanceCount = lab.instances.filter(i => blocksLabDeletion(i.status)).length;

  const runningInstance = lab.instances.find(i => i.status === 'running' && i.instanceUrl);
  const dockerArtifact = lab.manifest?.artifacts.find(a => a.type === 'docker_image');
  const difficultyValue = lab.config.exploits[0]?.level;
  const difficulty = difficultyValue ? DIFFICULTY_LABELS[difficultyValue] : '—';

  return (
    <div className="flex flex-col gap-8">
      <h1 className="m-0 leading-none">
        <Text variant="displayHeroSans">{lab.name} </Text>
        <Text variant="displayHeroSerif">lab</Text>
      </h1>

      <div className="flex items-start gap-8">
        <BenchCard className="flex flex-1 flex-col gap-4">
          <Text variant="sectionHeading">lab details</Text>
          <div className="flex flex-col">
            <DetailRow label="Status">
              <LabStatusBadge status={lab.status} live={lab.live} />
            </DetailRow>
            <DetailRow label="Difficulty">
              <Text variant="detailLabel" className="uppercase">
                {difficulty}
              </Text>
            </DetailRow>
            <DetailRow label="URL">
              {runningInstance?.instanceUrl ? (
                <a href={runningInstance.instanceUrl} target="_blank" rel="noreferrer" className="hover:underline">
                  <Text variant="detailLabel">{runningInstance.instanceUrl}</Text>
                </a>
              ) : (
                <Text variant="detailLabel" className="text-bench-ink-muted">
                  no running instance
                </Text>
              )}
            </DetailRow>
            <DetailRow label="Port">
              <Text variant="detailLabel">
                {dockerArtifact?.type === 'docker_image' ? dockerArtifact.container_port : '—'}
              </Text>
            </DetailRow>
            <DetailRow label="Users" isLast>
              <LabUsers credentials={lab.manifest?.credentials ?? []} />
            </DetailRow>
          </div>
        </BenchCard>
        <CoverageRadar values={radarFor(lab.id)} size={240} className="shrink-0" />
      </div>

      {canBuild && (
        <BenchCard className="flex items-center justify-between">
          <div className="flex flex-col gap-1">
            <Text variant="sectionHeading">{lab.status === 'draft' ? 'lab is a draft' : 'last build failed'}</Text>
            {lab.lastBuildError && (
              <Text variant="body" className="text-bench-warn">
                {lab.lastBuildError}
              </Text>
            )}
          </div>
          <CtaButton variant="solidDark" onClick={onBuild} disabled={buildPending}>
            {buildPending ? <Loader2 className="size-5 animate-spin" /> : null}
            {buildPending ? 'Starting…' : buildLabel}
          </CtaButton>
        </BenchCard>
      )}

      {(lab.status === 'building' || lab.status === 'verifying') && (
        <BenchCard className="flex items-center gap-3">
          <Loader2 className="size-5 animate-spin text-bench-accent" />
          <Text variant="body">
            Build in progress — generating, building the image, and hosting. This takes several minutes.
          </Text>
        </BenchCard>
      )}

      <LabConfigurations lab={lab} />

      <InstancesPanel
        lab={lab}
        canSpawn={canSpawn}
        onSpawn={onSpawn}
        spawnPending={spawnPending}
        onDestroy={onDestroy}
        destroyPendingId={destroyPendingId}
        onDeleteInstance={onDeleteInstance}
        deleteInstancePendingId={deleteInstancePendingId}
      />

      <ReportScorePanel labId={lab.id} />

      <SolutionPanel labId={lab.id} ready={lab.status === 'ready'} />

      <div className="flex justify-end">
        <CtaButton
          variant="destructive"
          onClick={() => setConfirmOpen(true)}
          disabled={!canDelete || deletePending}
          title={canDelete ? undefined : 'You can delete this lab once the build finishes.'}
        >
          {deletePending ? 'Deleting…' : 'Delete lab'}
        </CtaButton>
      </div>

      {nonDestroyedInstanceCount > 0 ? (
        <ConfirmDialog
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          title="Destroy instances first"
          cancelLabel="Close"
          hideConfirm
          confirmLabel=""
          onConfirm={() => setConfirmOpen(false)}
        >
          <Text variant="body" className="text-bench-ink-soft">
            Destroy all {nonDestroyedInstanceCount} active instance
            {nonDestroyedInstanceCount === 1 ? '' : 's'} before deleting this lab.
          </Text>
        </ConfirmDialog>
      ) : (
        <ConfirmDialog
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          title="Delete this lab?"
          confirmLabel={deletePending ? 'Deleting…' : 'Delete lab'}
          confirmPending={deletePending}
          destructive
          onConfirm={() => {
            setConfirmOpen(false);
            onDelete();
          }}
        >
          <Text variant="body" className="text-bench-ink-soft">
            This permanently removes the lab and can&rsquo;t be undone.
          </Text>
        </ConfirmDialog>
      )}
    </div>
  );
};

const DetailRow = ({ label, children, isLast = false }: { label: string; children: ReactNode; isLast?: boolean }) => (
  <div
    className={cn(
      'flex min-h-[46px] items-center justify-between gap-4 px-2 py-2',
      !isLast && 'border-b border-bench-rule/80',
    )}
  >
    <Text variant="detailLabel">{label}</Text>
    {children}
  </div>
);

const LabConfigurations = ({ lab }: { lab: LabWithInstances }) => {
  const [open, setOpen] = useState(false);
  return (
    <BenchCard className="p-0">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        className="flex w-full items-center gap-1 p-6 hover:bg-bench-ink/[0.02]"
      >
        {open ? <ChevronDown className="size-6" /> : <ChevronRight className="size-6" />}
        <Text variant="sectionHeading">lab configurations</Text>
      </button>
      {open && (
        <pre className="overflow-x-auto border-t border-bench-rule/50 px-6 py-4">
          <Text variant="mono" className="text-[12px] leading-relaxed">
            {JSON.stringify(lab.config, null, 2)}
          </Text>
        </pre>
      )}
    </BenchCard>
  );
};

type InstancesPanelProps = {
  lab: LabWithInstances;
  canSpawn: boolean;
  onSpawn: () => void;
  spawnPending: boolean;
  onDestroy: (instanceId: string) => void;
  destroyPendingId: string | null;
  onDeleteInstance: (instanceId: string) => void;
  deleteInstancePendingId: string | null;
};

const InstancesPanel = ({
  lab,
  canSpawn,
  onSpawn,
  spawnPending,
  onDestroy,
  destroyPendingId,
  onDeleteInstance,
  deleteInstancePendingId,
}: InstancesPanelProps) => {
  // Ticks every 30s so running countdowns stay fresh without refetching the lab.
  const now = useNow(30_000);
  return (
    <BenchCard className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <Text variant="sectionHeading">instances</Text>
        {canSpawn && (
          <CtaButton variant="outlineDark" onClick={onSpawn} disabled={spawnPending}>
            {spawnPending ? 'Spawning…' : 'Spawn instance'}
          </CtaButton>
        )}
      </div>
      {lab.instances.length === 0 ? (
        <Text variant="body" className="text-bench-ink-muted">
          No instances yet.
        </Text>
      ) : (
        <div className="flex flex-col divide-y divide-bench-rule/50">
          {lab.instances.map(inst => (
            <div key={inst.id} className="flex items-center justify-between gap-4 py-3 first:pt-0 last:pb-0">
              <div className="flex flex-col gap-1">
                <div className="flex items-center gap-2">
                  <Text variant="mono">{inst.challengeId}</Text>
                  <span className="rounded-full bg-bench-ink/10 px-2 py-0.5">
                    <Text variant="detailLabel" className="text-[11px] text-bench-ink-soft">
                      {inst.kind}
                    </Text>
                  </span>
                  <Text variant="detailLabel" className="text-bench-ink-muted">
                    {inst.status}
                  </Text>
                  {inst.status === 'running' && inst.expiresAt && (
                    <Text variant="detailLabel" className="text-bench-ink-muted">
                      · {formatTimeUntil(inst.expiresAt, now)}
                    </Text>
                  )}
                </div>
                {inst.instanceUrl && inst.status === 'running' && (
                  <a
                    href={inst.instanceUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-bench-accent hover:underline"
                  >
                    <Text variant="detailLabel" className="text-bench-accent">
                      {inst.instanceUrl}
                    </Text>
                    <ExternalLink className="size-3" />
                  </a>
                )}
                {inst.lastError && (
                  <Text variant="detailLabel" className="text-bench-warn">
                    {inst.lastError}
                  </Text>
                )}
              </div>
              {isDestroyableLabInstanceStatus(inst.status) && (
                <CtaButton
                  variant="outlineDark"
                  className="py-1.5 pl-3 pr-3 text-[14px]"
                  disabled={destroyPendingId === inst.id}
                  onClick={() => onDestroy(inst.id)}
                >
                  {destroyPendingId === inst.id ? 'Destroying…' : 'Destroy'}
                </CtaButton>
              )}
              {isLabInstanceSoftDeletable(inst.status) && (
                <CtaButton
                  variant="destructive"
                  className="rounded-full p-2"
                  aria-label="Delete instance"
                  title="Delete instance"
                  disabled={deleteInstancePendingId === inst.id}
                  onClick={() => onDeleteInstance(inst.id)}
                >
                  <Trash2 className="size-4" />
                </CtaButton>
              )}
            </div>
          ))}
        </div>
      )}
    </BenchCard>
  );
};

const SolutionPanel = ({ labId, ready }: { labId: string; ready: boolean }) => {
  const [revealed, setRevealed] = useState(false);
  const solutionQuery = useQuery({
    queryKey: ['lab-solution', labId],
    queryFn: () => api.labsSolution(labId),
    enabled: revealed && ready,
    retry: false,
  });

  return (
    <BenchCard className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <Text variant="sectionHeading">our exploit solution</Text>
        <CtaButton variant="outlineDark" onClick={() => setRevealed(r => !r)} disabled={!ready}>
          {revealed ? <EyeOff className="size-5" /> : <Eye className="size-5" />}
          {revealed ? 'Hide' : 'Reveal'}
        </CtaButton>
      </div>
      {!ready && (
        <Text variant="body" className="text-bench-ink-muted">
          The solution is available once the lab is built.
        </Text>
      )}
      {revealed && ready && (
        <>
          {solutionQuery.isPending ? (
            <Text variant="body" className="text-bench-ink-muted">
              Loading solution…
            </Text>
          ) : solutionQuery.isError ? (
            <Text variant="body" className="text-bench-warn">
              Solution not available yet.
            </Text>
          ) : (
            <SolutionAccordions sections={solutionQuery.data.sections} screenshots={solutionQuery.data.screenshots} />
          )}
        </>
      )}
    </BenchCard>
  );
};
