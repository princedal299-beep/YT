import fs from 'node:fs';
import path from 'node:path';
import type { ProductionJob } from './types.ts';
import { sanitizePublishMetadata } from './metadataSanitizer.ts';

let cachedAccessToken: string | null = null;
let cachedTokenExpiresAt = 0;

export function isYouTubeOAuthConfigured(): boolean {
  return Boolean(
    process.env.YOUTUBE_CLIENT_ID?.trim() &&
      process.env.YOUTUBE_CLIENT_SECRET?.trim() &&
      process.env.YOUTUBE_REFRESH_TOKEN?.trim(),
  );
}

export function isDryRunMode(): boolean {
  const raw = (process.env.DRY_RUN ?? 'false').trim().toLowerCase();
  return ['1', 'true', 'yes', 'on'].includes(raw);
}

async function getYouTubeAccessToken(): Promise<string> {
  if (cachedAccessToken && Date.now() < cachedTokenExpiresAt) {
    return cachedAccessToken;
  }

  const clientId = process.env.YOUTUBE_CLIENT_ID?.trim();
  const clientSecret = process.env.YOUTUBE_CLIENT_SECRET?.trim();
  const refreshToken = process.env.YOUTUBE_REFRESH_TOKEN?.trim();

  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error(
      'YouTube OAuth credentials missing (YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET, YOUTUBE_REFRESH_TOKEN).',
    );
  }

  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });

  const resp = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    signal: AbortSignal.timeout(15_000),
  });

  const payload = (await resp.json().catch(() => ({}))) as {
    access_token?: string;
    expires_in?: number;
    error_description?: string;
    error?: string;
  };

  if (!resp.ok || !payload.access_token) {
    const isExpiredOrRevoked =
      payload.error === 'invalid_grant' ||
      /expired or revoked/i.test(payload.error_description || '');
    const hint = isExpiredOrRevoked
      ? ' — Set Google Auth Platform / OAuth consent screen to "In production" (Testing tokens expire every 7 days), generate a new refresh token with youtube.upload scope, and update YOUTUBE_REFRESH_TOKEN.'
      : '';
    throw new Error(
      `YouTube OAuth refresh failed (${resp.status}): ${payload.error_description || payload.error || 'unknown error'}${hint}`,
    );
  }

  cachedAccessToken = payload.access_token;
  const ttlMs = Math.max(60, (payload.expires_in ?? 3600) - 90) * 1000;
  cachedTokenExpiresAt = Date.now() + ttlMs;
  return cachedAccessToken;
}

export async function uploadShortToYouTube(
  job: ProductionJob,
  publishAtUtc: string | null,
  defaultLanguage = 'en',
): Promise<{
  youtubeVideoId: string;
  uploadMode: 'youtube_live' | 'dry_run';
}> {
  if (isDryRunMode() || !isYouTubeOAuthConfigured()) {
    return {
      youtubeVideoId: `dryrun_${job.job_id.slice(-8)}`,
      uploadMode: 'dry_run',
    };
  }

  const candidatePaths = [
    job.rendered_video_path ? path.resolve(process.cwd(), job.rendered_video_path) : '',
    path.resolve(process.cwd(), 'data', 'renders', `${job.job_id}.mp4`),
  ].filter(Boolean);

  const mp4Path = candidatePaths.find((p) => fs.existsSync(p));
  if (!mp4Path) {
    throw new Error(
      `Cannot upload job ${job.job_id} live: no rendered MP4 file found. Render the video first.`,
    );
  }

  const videoBytes = fs.readFileSync(mp4Path);
  const accessToken = await getYouTubeAccessToken();

  const meta = job.publish_metadata;
  const safeMeta = sanitizePublishMetadata(
    meta,
    job.script?.title_working ?? job.source_title,
    job.script?.moral_or_learning_goal ?? 'Watch, sing, and learn together with KikiMooTv!',
  );
  const title = safeMeta.title.slice(0, 100);
  const description = safeMeta.description.slice(0, 5000);
  const tags = safeMeta.tags.slice(0, 15);

  const snippet = {
    title,
    description,
    tags,
    categoryId: '1', // Film & Animation
    defaultLanguage,
  };

  const status: Record<string, unknown> = {
    privacyStatus: publishAtUtc ? 'private' : 'public',
    selfDeclaredMadeForKids: true,
    containsSyntheticMedia: meta?.contains_synthetic_media ?? true,
  };
  if (publishAtUtc) {
    status.publishAt = publishAtUtc;
  }

  const initResp = await fetch(
    'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Length': String(videoBytes.byteLength),
        'X-Upload-Content-Type': 'video/mp4',
      },
      body: JSON.stringify({ snippet, status }),
      signal: AbortSignal.timeout(20_000),
    },
  );

  if (!initResp.ok) {
    const errText = await initResp.text().catch(() => '');
    throw new Error(`YouTube upload init failed (${initResp.status}): ${errText.slice(0, 250)}`);
  }

  const uploadLocation = initResp.headers.get('location');
  if (!uploadLocation) {
    throw new Error('YouTube upload init did not return resumable Location URL.');
  }
  const parsedLoc = new URL(uploadLocation);
  if (
    parsedLoc.protocol !== 'https:' ||
    !parsedLoc.hostname.endsWith('.googleapis.com')
  ) {
    throw new Error('Rejected untrusted YouTube upload Location host.');
  }

  const putResp = await fetch(uploadLocation, {
    method: 'PUT',
    headers: {
      'Content-Type': 'video/mp4',
      'Content-Length': String(videoBytes.byteLength),
    },
    body: videoBytes,
    signal: AbortSignal.timeout(300_000),
  });

  const uploaded = (await putResp.json().catch(() => ({}))) as {
    id?: string;
    error?: { message?: string };
  };

  if (!putResp.ok || !uploaded.id) {
    throw new Error(
      `YouTube binary upload failed (${putResp.status}): ${uploaded.error?.message || 'unknown error'}`,
    );
  }

  return {
    youtubeVideoId: uploaded.id,
    uploadMode: 'youtube_live',
  };
}
