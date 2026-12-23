import type {
  AuthSessionState,
  ChannelSource,
  ContentFormat,
  MediaInspectReport,
  PipelineRuntimeSettings,
  PipelineSnapshot,
  ProductionJob,
  SafeClipPlan,
} from './types';

const SESSION_TOKEN_KEY = 'kikimoo_admin_bearer';

let activeCsrfToken: string | null = null;
let activeSessionToken: string | null =
  typeof window !== 'undefined' ? window.sessionStorage.getItem(SESSION_TOKEN_KEY) : null;
let unauthorizedHandler: (() => void) | null = null;
let cooldownHandler: ((info: { remainingSeconds: number; message: string } | null) => void) | null = null;

function setActiveSessionToken(token: string | null): void {
  activeSessionToken = token;
  if (typeof window !== 'undefined') {
    if (token) {
      window.sessionStorage.setItem(SESSION_TOKEN_KEY, token);
    } else {
      window.sessionStorage.removeItem(SESSION_TOKEN_KEY);
    }
  }
}

export function setApiCsrfToken(token: string | null): void {
  activeCsrfToken = token;
}

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

export function setApiCooldownHandler(
  handler: ((info: { remainingSeconds: number; message: string } | null) => void) | null,
): void {
  cooldownHandler = handler;
}

async function waitForApiCooldown(res: Response, data: Record<string, unknown>): Promise<void> {
  const fromJson = typeof data.retry_after_seconds === 'number' ? data.retry_after_seconds : NaN;
  const fromHdr = Number.parseInt(res.headers.get('Retry-After') ?? '', 10);
  const rawSec = Number.isFinite(fromJson) ? fromJson : Number.isFinite(fromHdr) ? fromHdr : 150;
  const totalSec = Math.max(120, Math.min(180, Math.round(rawSec)));
  const msg =
    typeof data.error === 'string' && data.error
      ? data.error
      : 'Service busy / high API usage. Waiting 2–3 minutes before automatic retry.';

  for (let rem = totalSec; rem > 0; rem -= 1) {
    cooldownHandler?.({ remainingSeconds: rem, message: msg });
    await new Promise((r) => setTimeout(r, 1000));
  }
  cooldownHandler?.(null);
}

async function requestJson<T>(url: string, init?: RequestInit, retriedAfterCooldown = false): Promise<T> {
  const method = (init?.method ?? 'GET').toUpperCase();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((init?.headers as Record<string, string> | undefined) ?? {}),
  };
  if (activeSessionToken) {
    headers['Authorization'] = `Bearer ${activeSessionToken}`;
  }
  if (activeCsrfToken && method !== 'GET' && method !== 'HEAD') {
    headers['X-CSRF-Token'] = activeCsrfToken;
  }

  const res = await fetch(url, {
    ...init,
    credentials: 'same-origin',
    headers,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if ((res.status === 503 || res.status === 429) && !retriedAfterCooldown && !url.startsWith('/api/auth/')) {
    await waitForApiCooldown(res, data);
    return requestJson<T>(url, init, true);
  }
  if (res.status === 401 || res.status === 403) {
    if (!url.startsWith('/api/auth/')) {
      activeCsrfToken = null;
      setActiveSessionToken(null);
      unauthorizedHandler?.();
    }
  }
  if (!res.ok) {
    throw new Error(typeof data.error === 'string' ? data.error : `Request failed (${res.status})`);
  }
  return data as T;
}

export async function fetchAuthSession(): Promise<AuthSessionState> {
  const session = await requestJson<AuthSessionState>('/api/auth/session');
  activeCsrfToken = session.csrf_token;
  if (!session.authenticated) {
    setActiveSessionToken(null);
  }
  return session;
}

export async function loginAdmin(emailOrUser: string, password: string): Promise<AuthSessionState> {
  const session = await requestJson<AuthSessionState>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: emailOrUser, username: emailOrUser, password }),
  });
  activeCsrfToken = session.csrf_token;
  if (session.session_token) {
    setActiveSessionToken(session.session_token);
  }
  return session;
}

export async function unblockSecurityTarget(targetKey: string): Promise<void> {
  await requestJson('/api/security/unblock', {
    method: 'POST',
    body: JSON.stringify({ target_key: targetKey }),
  });
}

export async function logoutAdmin(): Promise<void> {
  try {
    await requestJson('/api/auth/logout', { method: 'POST' });
  } finally {
    activeCsrfToken = null;
    setActiveSessionToken(null);
  }
}

export function fetchPipelineState(): Promise<PipelineSnapshot> {
  return requestJson<PipelineSnapshot>('/api/state');
}

export function runScoutCycle(): Promise<{
  total_seen: number;
  newly_added: number;
  enriched_with_stats?: number;
  warnings: string[];
}> {
  return requestJson('/api/scout', { method: 'POST' });
}

export function runAutonomousAgentNow(): Promise<{
  skipped: boolean;
  background?: boolean;
  started?: boolean;
  running?: boolean;
  reason?: string;
  videos_scanned?: number;
  new_trends_saved?: number;
  batch_produced_count?: number;
}> {
  return requestJson('/api/agent/run-now', { method: 'POST' });
}

export function produceShort(payload: {
  video_id?: string;
  custom_theme?: string;
  target_format?: ContentFormat;
}): Promise<{ job: ProductionJob }> {
  return requestJson('/api/jobs/produce', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function produceTrendingBatch(count = 6): Promise<{
  produced: ProductionJob[];
  failed: Array<{ video_id: string; title: string; error: string }>;
}> {
  return requestJson('/api/jobs/produce-batch', {
    method: 'POST',
    body: JSON.stringify({ count }),
  });
}

export function fetchFlowPack(
  jobId: string,
): Promise<{ manifest: Record<string, unknown>; markdown: string }> {
  return requestJson(`/api/jobs/${encodeURIComponent(jobId)}/flow-pack`);
}

export function markFlowComplete(jobId: string): Promise<{ job: ProductionJob }> {
  return requestJson(`/api/jobs/${encodeURIComponent(jobId)}/flow-complete`, {
    method: 'POST',
  });
}

export function renderJobVideo(
  jobId: string,
): Promise<{ job: ProductionJob; queued_for_ci?: boolean; message?: string }> {
  return requestJson(`/api/jobs/${encodeURIComponent(jobId)}/render`, {
    method: 'POST',
  });
}

export function publishToInstagram(
  jobId: string,
  caption?: string,
): Promise<{ job: ProductionJob; instagram_media_id: string; instagram_permalink: string | null }> {
  return requestJson(`/api/jobs/${encodeURIComponent(jobId)}/instagram`, {
    method: 'POST',
    body: JSON.stringify(caption ? { caption } : {}),
  });
}

export async function uploadRecorded3DRender(
  jobId: string,
  blob: Blob,
  retriedAfterCooldown = false,
): Promise<{ job: ProductionJob }> {
  const headers: Record<string, string> = {
    'Content-Type': blob.type || 'video/webm',
  };
  if (activeSessionToken) {
    headers['Authorization'] = `Bearer ${activeSessionToken}`;
  }
  if (activeCsrfToken) {
    headers['X-CSRF-Token'] = activeCsrfToken;
  }
  const res = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/upload-render`, {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: blob,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if ((res.status === 503 || res.status === 429) && !retriedAfterCooldown) {
    await waitForApiCooldown(res, data);
    return uploadRecorded3DRender(jobId, blob, true);
  }
  if (res.status === 401 || res.status === 403) {
    activeCsrfToken = null;
    setActiveSessionToken(null);
    unauthorizedHandler?.();
  }
  if (!res.ok) {
    throw new Error(typeof data.error === 'string' ? data.error : `3D render save failed (${res.status})`);
  }
  return data as { job: ProductionJob };
}

export function synthesizeVoicePreview(
  jobId: string,
  options?: {
    voice?: 'Kore' | 'Puck' | 'Zephyr' | 'Charon' | 'Fenrir';
    style?: 'rhyme' | 'lullaby' | 'story' | 'quiz';
  },
): Promise<{ audioBase64: string; mimeType: string; voiceUsed?: string; styleUsed?: string; modelUsed?: string }> {
  return requestJson(`/api/jobs/${encodeURIComponent(jobId)}/audio`, {
    method: 'POST',
    body: JSON.stringify(options ?? {}),
  });
}

export function fetchMediaInspect(jobId: string): Promise<MediaInspectReport> {
  return requestJson<MediaInspectReport>(`/api/jobs/${encodeURIComponent(jobId)}/media-inspect`);
}

export function getMusicBedUrl(jobId: string, timbre?: 'marimba' | 'musicbox' | 'kalimba'): string {
  const base = `/api/jobs/${encodeURIComponent(jobId)}/music-bed`;
  return timbre ? `${base}?timbre=${encodeURIComponent(timbre)}` : base;
}

export function rerunJobQA(jobId: string): Promise<{ job: ProductionJob }> {
  return requestJson(`/api/jobs/${encodeURIComponent(jobId)}/qa`, {
    method: 'POST',
  });
}

export function refreshJobSeo(jobId: string): Promise<{ job: ProductionJob }> {
  return requestJson(`/api/jobs/${encodeURIComponent(jobId)}/seo`, {
    method: 'POST',
  });
}

export function approveJob(jobId: string): Promise<{ job: ProductionJob }> {
  return requestJson(`/api/jobs/${encodeURIComponent(jobId)}/approve`, {
    method: 'POST',
  });
}

export function rejectJob(jobId: string): Promise<{ job: ProductionJob }> {
  return requestJson(`/api/jobs/${encodeURIComponent(jobId)}/reject`, {
    method: 'POST',
  });
}

export function publishNextJob(
  jobId?: string,
  options?: { mode?: 'schedule' | 'publish_now'; publish_at?: string },
): Promise<{ job: ProductionJob }> {
  return requestJson('/api/jobs/publish-next', {
    method: 'POST',
    body: JSON.stringify({
      ...(jobId ? { job_id: jobId } : {}),
      ...(options?.mode ? { mode: options.mode } : {}),
      ...(options?.publish_at ? { publish_at: options.publish_at } : {}),
    }),
  });
}

export function scheduleAllReadyJobs(): Promise<{
  scheduledCount: number;
  requeuedCount: number;
  skippedErrors: string[];
}> {
  return requestJson('/api/jobs/schedule-all', {
    method: 'POST',
  });
}

export async function uploadCustomVideo(
  payload: {
    file: File;
    title: string;
    description?: string;
    content_format: ContentFormat;
    mode: 'schedule' | 'publish_now' | 'queue_only';
    publish_at?: string;
  },
  retriedAfterCooldown = false,
): Promise<{ job: ProductionJob }> {
  const params = new URLSearchParams({
    title: payload.title,
    description: payload.description ?? '',
    content_format: payload.content_format,
    mode: payload.mode,
    ...(payload.publish_at ? { publish_at: payload.publish_at } : {}),
  });
  const headers: Record<string, string> = {
    'Content-Type': 'video/mp4',
  };
  if (activeSessionToken) {
    headers['Authorization'] = `Bearer ${activeSessionToken}`;
  }
  if (activeCsrfToken) {
    headers['X-CSRF-Token'] = activeCsrfToken;
  }
  const res = await fetch(`/api/jobs/upload-custom?${params.toString()}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers,
    body: payload.file,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if ((res.status === 503 || res.status === 429) && !retriedAfterCooldown) {
    await waitForApiCooldown(res, data);
    return uploadCustomVideo(payload, true);
  }
  if (res.status === 401 || res.status === 403) {
    activeCsrfToken = null;
    setActiveSessionToken(null);
    unauthorizedHandler?.();
  }
  if (!res.ok) {
    throw new Error(typeof data.error === 'string' ? data.error : `Upload failed (${res.status})`);
  }
  return data as { job: ProductionJob };
}

export function saveChannel(channel: Partial<ChannelSource> & { channel_id: string }): Promise<void> {
  return requestJson('/api/channels', {
    method: 'POST',
    body: JSON.stringify(channel),
  });
}

export function deleteChannel(channelId: string): Promise<void> {
  return requestJson(`/api/channels/${encodeURIComponent(channelId)}`, {
    method: 'DELETE',
  });
}

export function addReferenceCandidate(payload: {
  title: string;
  channel_name?: string;
  url?: string;
  category?: string;
  view_count?: number;
  like_count?: number;
}): Promise<void> {
  return requestJson('/api/candidates', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function skipCandidate(videoId: string): Promise<void> {
  return requestJson(`/api/candidates/${encodeURIComponent(videoId)}/skip`, {
    method: 'POST',
  });
}

export function analyzeSafeClip(videoId: string): Promise<{ plan: SafeClipPlan }> {
  return requestJson('/api/clips/analyze', {
    method: 'POST',
    body: JSON.stringify({ video_id: videoId }),
  });
}

export function executeSafeClip(
  videoId: string,
  allowHighRiskOverride = false,
): Promise<{ plan: SafeClipPlan }> {
  return requestJson('/api/clips/cut', {
    method: 'POST',
    body: JSON.stringify({
      video_id: videoId,
      allow_high_risk_override: allowHighRiskOverride,
    }),
  });
}

export function updateRuntimeSettings(
  patch: Partial<PipelineRuntimeSettings>,
): Promise<void> {
  return requestJson('/api/settings', {
    method: 'POST',
    body: JSON.stringify(patch),
  });
}

export function tuneAnalytics(payload: {
  job_id: string;
  views: number;
  likes: number;
  avg_view_percentage: number;
  viewed_vs_swiped_rate: number;
}): Promise<{ content_format: ContentFormat; updated_weight: number }> {
  return requestJson('/api/analytics/tune', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function downloadMediaFile(url: string, suggestedFilename: string): Promise<void> {
  const safeName =
    suggestedFilename.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'video.mp4';
  const sep = url.includes('?') ? '&' : '?';
  const dlUrl = `${url}${sep}download=1&name=${encodeURIComponent(safeName)}`;
  const resp = await fetch(dlUrl, { credentials: 'include' });
  const ctype = (resp.headers.get('content-type') || '').toLowerCase();
  if (!resp.ok || ctype.includes('text/html') || ctype.includes('application/json')) {
    const errText = await resp.text().catch(() => '');
    throw new Error(
      errText && !ctype.includes('text/html')
        ? errText.slice(0, 160)
        : `Download failed (${resp.status}). Please sign in again and retry.`,
    );
  }
  const blob = await resp.blob();
  const isSrt = safeName.toLowerCase().endsWith('.srt');
  const typedBlob = isSrt
    ? new Blob([blob], { type: 'text/plain;charset=utf-8' })
    : new Blob([blob], { type: 'video/mp4' });
  const objectUrl = URL.createObjectURL(typedBlob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = safeName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 15_000);
}

