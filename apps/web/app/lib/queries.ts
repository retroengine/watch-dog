import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  AdminUserDetail,
  AdminUserRow,
  AuditEntryDto,
  BlockedHostDto,
  BlockHostInput,
  CreateFeedbackInput,
  FeedbackDto,
  PlanDto,
  SystemHealthDto,
  TopTargetDto,
  AlertFeedbackInfoDto,
  BadgeDto,
  ContactMessageInput,
  CreateMaintenanceWindowInput,
  CreateStatusPageInput,
  MaintenanceWindowDto,
  PublicStatusDto,
  StatusPageDto,
  UpdateMaintenanceWindowInput,
  UpdateStatusPageInput,
  ChannelDto,
  CheckDto,
  CreateChannelInput,
  CreatedChannelDto,
  CreateMonitorInput,
  HeartbeatPingDto,
  PushConfigDto,
  PushSubscriptionInput,
  SiteChecksDto,
  IncidentDetailDto,
  IncidentDto,
  MeDto,
  MonitorDto,
  MonitorStatsDto,
  StatsRange,
  TelegramLinkDto,
  TestRunDto,
  TestRunRequestInput,
  UpdateChannelInput,
  UpdateMeInput,
  UpdateMonitorInput,
  UptimeSummaryDto,
} from '@watchdog/shared';
import { api, queryKeys } from './api';

type Page<T> = { items: T[]; nextCursor: string | null };

// Every endpoint the app uses is wrapped here (section M9 code style): no fetch in components.

/* ---------- account ---------- */

export function useMe() {
  return useQuery({ queryKey: queryKeys.me, queryFn: () => api<MeDto>('/api/v1/me'), retry: false });
}

export function useUpdateMe() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateMeInput) => api<MeDto>('/api/v1/me', { method: 'PATCH', json: input }),
    onSuccess: (me) => {
      qc.setQueryData(queryKeys.me, me);
      // Uptime bars and times follow the profile's time zone.
      void qc.invalidateQueries({ queryKey: queryKeys.monitors });
    },
  });
}

export function useDeleteMe() {
  return useMutation({
    mutationFn: () => api<void>('/api/v1/me', { method: 'DELETE', json: { confirm: 'DELETE' } }),
  });
}

/* ---------- monitors ---------- */

/** The monitor list. Live events invalidate it; the 60 s refetch is the safety net (section M9 step 5). */
export function useMonitors() {
  return useQuery({
    queryKey: queryKeys.monitors,
    queryFn: () => api<Page<MonitorDto>>('/api/v1/monitors').then((p) => p.items),
    refetchInterval: 60_000,
  });
}

export function useMonitor(id: string) {
  return useQuery({ queryKey: queryKeys.monitor(id), queryFn: () => api<MonitorDto>(`/api/v1/monitors/${id}`) });
}

export function useStats(id: string, range: StatsRange) {
  return useQuery({
    queryKey: queryKeys.stats(id, range),
    queryFn: () => api<MonitorStatsDto>(`/api/v1/monitors/${id}/stats?range=${range}`),
    placeholderData: keepPreviousData, // switching ranges keeps the old chart until the new one arrives
  });
}

export function useChecks(id: string) {
  return useQuery({
    queryKey: queryKeys.checks(id),
    queryFn: () => api<Page<CheckDto>>(`/api/v1/monitors/${id}/checks?limit=20`),
  });
}

export function usePings(id: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.pings(id),
    queryFn: () => api<{ items: HeartbeatPingDto[] }>(`/api/v1/monitors/${id}/pings`).then((p) => p.items),
    enabled,
  });
}

export function useSiteChecks(id: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.siteChecks(id),
    queryFn: () => api<SiteChecksDto>(`/api/v1/monitors/${id}/site-checks`),
    enabled,
  });
}

export function useMonitorIncidents(id: string) {
  return useQuery({
    queryKey: queryKeys.monitorIncidents(id),
    queryFn: () => api<Page<IncidentDto>>(`/api/v1/monitors/${id}/incidents?limit=20`),
  });
}

export function useSummary() {
  return useQuery({ queryKey: queryKeys.summary, queryFn: () => api<UptimeSummaryDto>('/api/v1/stats/summary') });
}

/** After any change to a monitor: the list, its detail and the summary cards may all be stale. */
function invalidateMonitor(qc: ReturnType<typeof useQueryClient>, id?: string) {
  void qc.invalidateQueries({ queryKey: queryKeys.monitors, exact: true });
  if (id) void qc.invalidateQueries({ queryKey: queryKeys.monitor(id) });
  void qc.invalidateQueries({ queryKey: queryKeys.summary });
  void qc.invalidateQueries({ queryKey: queryKeys.me });
}

export function useCreateMonitor() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateMonitorInput) => api<MonitorDto>('/api/v1/monitors', { method: 'POST', json: input }),
    onSuccess: (m) => {
      qc.setQueryData(queryKeys.monitor(m.id), m);
      invalidateMonitor(qc);
    },
  });
}

export function useUpdateMonitor(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateMonitorInput) =>
      api<MonitorDto>(`/api/v1/monitors/${id}`, { method: 'PATCH', json: input }),
    onSuccess: (m) => {
      qc.setQueryData(queryKeys.monitor(id), m);
      invalidateMonitor(qc, id);
    },
  });
}

export function useDeleteMonitor(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<void>(`/api/v1/monitors/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      qc.removeQueries({ queryKey: queryKeys.monitor(id) });
      invalidateMonitor(qc);
    },
  });
}

export function usePauseMonitor(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (pause: boolean) =>
      api<MonitorDto>(`/api/v1/monitors/${id}/${pause ? 'pause' : 'resume'}`, { method: 'POST' }),
    onSuccess: (m) => {
      qc.setQueryData(queryKeys.monitor(id), m);
      invalidateMonitor(qc, id);
    },
  });
}

/* ---------- test runs ---------- */

export function useStartTestRun() {
  return useMutation({
    mutationFn: (input: TestRunRequestInput) =>
      api<{ id: string; status: 'queued' }>('/api/v1/test-runs', { method: 'POST', json: input }),
  });
}

/** Polls a test run every 500 ms until it is done (section 11.3), then stops. */
export function useTestRun(id: string | null) {
  return useQuery({
    queryKey: queryKeys.testRun(id ?? ''),
    queryFn: () => api<TestRunDto>(`/api/v1/test-runs/${id}`),
    enabled: id !== null,
    refetchInterval: (q) => {
      const status = q.state.data?.status;
      return status === 'done' || status === 'error' ? false : 500;
    },
  });
}

/* ---------- incidents ---------- */

export function useIncidents(limit = 50) {
  return useQuery({
    queryKey: [...queryKeys.incidents, { limit }],
    queryFn: () => api<Page<IncidentDto>>(`/api/v1/incidents?limit=${limit}`),
  });
}

export function useIncident(id: string) {
  return useQuery({
    queryKey: queryKeys.incident(id),
    queryFn: () => api<IncidentDetailDto>(`/api/v1/incidents/${id}`),
  });
}

export function useAcknowledgeIncident(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<IncidentDto>(`/api/v1/incidents/${id}/acknowledge`, { method: 'POST' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: queryKeys.incidents }),
  });
}

/* ---------- channels ---------- */

export function useChannels() {
  return useQuery({
    queryKey: queryKeys.channels,
    queryFn: () => api<Page<ChannelDto>>('/api/v1/channels').then((p) => p.items),
  });
}

export function usePushConfig() {
  return useQuery({ queryKey: queryKeys.pushConfig, queryFn: () => api<PushConfigDto>('/api/v1/push/config') });
}

/** Registers this browser's push subscription as a channel (section M13 F step 3). */
export function useSubscribePush() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: PushSubscriptionInput) =>
      api<ChannelDto>('/api/v1/push-subscriptions', { method: 'POST', json: input }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: queryKeys.channels }),
  });
}

export function useCreateChannel() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateChannelInput) =>
      api<CreatedChannelDto>('/api/v1/channels', { method: 'POST', json: input }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: queryKeys.channels }),
  });
}

export function useTelegramLink() {
  return useMutation({
    mutationFn: (label: string) =>
      api<TelegramLinkDto>('/api/v1/channels/telegram/link', { method: 'POST', json: { label } }),
  });
}

export function useUpdateChannel() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: UpdateChannelInput }) =>
      api<ChannelDto>(`/api/v1/channels/${id}`, { method: 'PATCH', json: patch }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: queryKeys.channels }),
  });
}

export function useDeleteChannel() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>(`/api/v1/channels/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.channels });
      void qc.invalidateQueries({ queryKey: queryKeys.monitors });
    },
  });
}

/* ---------- signed-link pages (no session) ---------- */

export function useVerifyChannel() {
  return useMutation({
    mutationFn: (token: string) =>
      api<{ label: string }>('/api/v1/channels/verify', { method: 'POST', json: { token } }),
  });
}

export function useAlertFeedbackInfo(token: string) {
  return useQuery({
    queryKey: ['alert-feedback', token],
    queryFn: () => api<AlertFeedbackInfoDto>(`/api/v1/alerts/feedback?token=${encodeURIComponent(token)}`),
    enabled: token !== '',
    retry: false,
  });
}

export function useSendAlertFeedback() {
  return useMutation({
    mutationFn: (input: { token: string; useful: boolean }) =>
      api<void>('/api/v1/alerts/feedback', { method: 'POST', json: input }),
  });
}

/* ---------- maintenance windows (M10) ---------- */

export function useMaintenanceWindows() {
  return useQuery({
    queryKey: queryKeys.maintenance,
    queryFn: () => api<Page<MaintenanceWindowDto>>('/api/v1/maintenance-windows').then((p) => p.items),
    // "Upcoming" turns into "active" by the clock, not by an event.
    refetchInterval: 60_000,
  });
}

/** Windows change uptime and status, so monitors and the summary refetch too. */
function useInvalidateAfterMaintenance() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: queryKeys.maintenance });
    void qc.invalidateQueries({ queryKey: queryKeys.monitors });
    void qc.invalidateQueries({ queryKey: queryKeys.summary });
  };
}

export function useCreateMaintenanceWindow() {
  const invalidate = useInvalidateAfterMaintenance();
  return useMutation({
    mutationFn: (input: CreateMaintenanceWindowInput) =>
      api<MaintenanceWindowDto>('/api/v1/maintenance-windows', { method: 'POST', json: input }),
    onSuccess: invalidate,
  });
}

export function useUpdateMaintenanceWindow() {
  const invalidate = useInvalidateAfterMaintenance();
  return useMutation({
    mutationFn: ({ id, ...patch }: UpdateMaintenanceWindowInput & { id: string }) =>
      api<MaintenanceWindowDto>(`/api/v1/maintenance-windows/${id}`, { method: 'PATCH', json: patch }),
    onSuccess: invalidate,
  });
}

export function useDeleteMaintenanceWindow() {
  const invalidate = useInvalidateAfterMaintenance();
  return useMutation({
    mutationFn: (id: string) => api<void>(`/api/v1/maintenance-windows/${id}`, { method: 'DELETE' }),
    onSuccess: invalidate,
  });
}

/* ---------- status pages (M10) ---------- */

export function useStatusPages() {
  return useQuery({
    queryKey: queryKeys.statusPages,
    queryFn: () => api<Page<StatusPageDto>>('/api/v1/status-pages').then((p) => p.items),
  });
}

export function useStatusPage(id: string) {
  return useQuery({
    queryKey: queryKeys.statusPage(id),
    queryFn: () => api<StatusPageDto>(`/api/v1/status-pages/${id}`),
  });
}

export function useCreateStatusPage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateStatusPageInput) =>
      api<StatusPageDto>('/api/v1/status-pages', { method: 'POST', json: input }),
    onSuccess: (page) => {
      qc.setQueryData(queryKeys.statusPage(page.id), page);
      void qc.invalidateQueries({ queryKey: queryKeys.statusPages });
      void qc.invalidateQueries({ queryKey: queryKeys.me }); // usage counts
    },
  });
}

export function useUpdateStatusPage(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: UpdateStatusPageInput) =>
      api<StatusPageDto>(`/api/v1/status-pages/${id}`, { method: 'PATCH', json: patch }),
    onSuccess: (page) => {
      qc.setQueryData(queryKeys.statusPage(id), page);
      void qc.invalidateQueries({ queryKey: queryKeys.statusPages });
    },
  });
}

export function useDeleteStatusPage(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<void>(`/api/v1/status-pages/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      qc.removeQueries({ queryKey: queryKeys.statusPage(id) });
      void qc.invalidateQueries({ queryKey: queryKeys.statusPages });
      void qc.invalidateQueries({ queryKey: queryKeys.me });
    },
  });
}

/* ---------- badges (M10) ---------- */

export function useSetBadge(monitorId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (enabled: boolean) =>
      api<BadgeDto>(`/api/v1/monitors/${monitorId}/badge`, { method: enabled ? 'POST' : 'DELETE' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: queryKeys.monitor(monitorId) }),
  });
}

/* ---------- public, no session (M10) ---------- */

/** A published status page. The server caches it for 30 s, so polling faster would show nothing new. */
export function usePublicStatus(slug: string) {
  return useQuery({
    queryKey: queryKeys.publicStatus(slug),
    queryFn: () => api<PublicStatusDto>(`/api/v1/public/status/${encodeURIComponent(slug)}`),
    refetchInterval: 60_000,
    staleTime: 30_000,
  });
}

export function useSendContactMessage() {
  return useMutation({
    mutationFn: (input: ContactMessageInput) => api<void>('/api/v1/contact', { method: 'POST', json: input }),
  });
}

/* ---------- feedback (M11) ---------- */

export function useSendFeedback() {
  return useMutation({
    mutationFn: (input: CreateFeedbackInput) =>
      api<{ id: number }>('/api/v1/feedback', { method: 'POST', json: input }),
  });
}

/* ---------- admin (M11) ---------- */

export function useAdminUsers(q: string) {
  return useQuery({
    queryKey: queryKeys.adminUsers(q),
    queryFn: () => api<Page<AdminUserRow>>(`/api/v1/admin/users?q=${encodeURIComponent(q)}`).then((p) => p.items),
    placeholderData: keepPreviousData,
  });
}

export function useAdminUser(id: string) {
  return useQuery({
    queryKey: queryKeys.adminUser(id),
    queryFn: () => api<AdminUserDetail>(`/api/v1/admin/users/${encodeURIComponent(id)}`),
  });
}

export function useAdminPlans() {
  return useQuery({
    queryKey: queryKeys.adminPlans,
    queryFn: () => api<Page<PlanDto>>('/api/v1/admin/plans').then((p) => p.items),
  });
}

/** Any admin write can change users, hosts, targets and the audit log: refresh them all. */
function useInvalidateAdmin() {
  const qc = useQueryClient();
  return () => void qc.invalidateQueries({ queryKey: queryKeys.admin });
}

export type AdminUserAction =
  { action: 'disable'; reason: string } | { action: 'enable' } | { action: 'plan'; planId: string };

export function useAdminUserAction(id: string) {
  const invalidate = useInvalidateAdmin();
  return useMutation({
    mutationFn: ({ action, ...body }: AdminUserAction) =>
      api<AdminUserDetail>(`/api/v1/admin/users/${encodeURIComponent(id)}/${action}`, { method: 'POST', json: body }),
    onSuccess: invalidate,
  });
}

export function useBlockedHosts() {
  return useQuery({
    queryKey: queryKeys.adminHosts,
    queryFn: () => api<Page<BlockedHostDto>>('/api/v1/admin/blocked-hosts').then((p) => p.items),
  });
}

export function useTopTargets() {
  return useQuery({
    queryKey: queryKeys.adminTargets,
    queryFn: () => api<Page<TopTargetDto>>('/api/v1/admin/top-targets').then((p) => p.items),
  });
}

export function useBlockHost() {
  const invalidate = useInvalidateAdmin();
  return useMutation({
    mutationFn: (input: BlockHostInput) =>
      api<{ host: string; suspended: number }>('/api/v1/admin/blocked-hosts', { method: 'POST', json: input }),
    onSuccess: invalidate,
  });
}

export function useUnblockHost() {
  const invalidate = useInvalidateAdmin();
  return useMutation({
    mutationFn: (host: string) =>
      api<{ host: string; restored: number }>(`/api/v1/admin/blocked-hosts/${encodeURIComponent(host)}`, {
        method: 'DELETE',
      }),
    onSuccess: invalidate,
  });
}

export function useSystemHealth() {
  return useQuery({
    queryKey: queryKeys.adminSystem,
    queryFn: () => api<SystemHealthDto>('/api/v1/admin/system'),
    refetchInterval: 60_000,
  });
}

export function useAdminFeedback() {
  return useQuery({
    queryKey: queryKeys.adminFeedback,
    queryFn: () => api<Page<FeedbackDto>>('/api/v1/admin/feedback').then((p) => p.items),
  });
}

export function useAudit(actorId: string, before: number | null) {
  return useQuery({
    queryKey: queryKeys.adminAudit(actorId, before),
    queryFn: () => {
      const params = new URLSearchParams();
      if (actorId) params.set('actorId', actorId);
      if (before !== null) params.set('before', String(before));
      return api<Page<AuditEntryDto>>(`/api/v1/admin/audit?${params}`);
    },
    placeholderData: keepPreviousData,
  });
}
