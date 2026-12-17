import crypto from 'node:crypto';
import {
  computeEngagementScore,
  getDbStats,
  getTrendingBacklog,
  rebalanceTrendingBatches,
  recordScraperRun,
  upsertTrendingCandidates,
} from './db.ts';
import { getTodayUtc, loadChannelsConfig, loadState, saveState } from './store.ts';
import type { ChannelSource, ScraperRunRecord, TrendCandidate } from './types.ts';

const CHANNEL_ID_RE = /^UC[A-Za-z0-9_-]{20,26}$/;
const VIDEO_ID_RE = /^[A-Za-z0-9_-]{6,20}$/;

const YOUTUBE_HTML_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.9',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  Cookie:
    'SOCS=CAESHAgBEhJnd3NfMjAyMzA4MTAtMF9SQ0EaAmVuIAEaBgiA_LyaBg; CONSENT=YES+cb.20210328-17-p0.en+FX+637',
};

function decodeXmlEntities(input: string): string {
  const clean = input.replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/i, '$1');
  return clean
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'");
}

function extractTag(block: string, tagName: string): string {
  const re = new RegExp(`<${tagName}[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'i');
  const match = block.match(re);
  return match ? decodeXmlEntities(match[1].trim()) : '';
}

function extractAttr(block: string, tagName: string, attrName: string): string {
  const re = new RegExp(`<${tagName}[^>]*\\b${attrName}="([^"]+)"`, 'i');
  const match = block.match(re);
  return match ? decodeXmlEntities(match[1].trim()) : '';
}

function safeIsoDate(raw?: string | null): string {
  if (!raw) return new Date().toISOString();
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : new Date().toISOString();
}

function safeAgeHours(isoDate: string): number {
  const ms = Date.parse(isoDate);
  if (!Number.isFinite(ms)) return 24;
  return Math.max(1, (Date.now() - ms) / 3_600_000);
}

function safeScore(n: number, fallback = 0): number {
  return Number.isFinite(n) ? n : fallback;
}

function parseIsoDurationSeconds(iso?: string): number | null {
  if (!iso) return null;
  const m = iso.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  if (!m) return null;
  const h = Number.parseInt(m[1] ?? '0', 10);
  const min = Number.parseInt(m[2] ?? '0', 10);
  const s = Number.parseInt(m[3] ?? '0', 10);
  return h * 3600 + min * 60 + s;
}

export function extractBalancedJsonObject(
  html: string,
  markers: string[] = ['var ytInitialData =', 'window["ytInitialData"] =', 'ytInitialData ='],
): Record<string, unknown> | null {
  for (const marker of markers) {
    const markerIdx = html.indexOf(marker);
    if (markerIdx < 0) continue;
    const startIdx = html.indexOf('{', markerIdx + marker.length);
    if (startIdx < 0) continue;

    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = startIdx; i < html.length; i += 1) {
      const ch = html[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\' && inString) {
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inString = !inString;
        continue;
      }
      if (inString) continue;
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          try {
            return JSON.parse(html.slice(startIdx, i + 1)) as Record<string, unknown>;
          } catch {
            break;
          }
        }
      }
    }
  }
  return null;
}

function parseApproximateViews(label: string): number {
  const clean = label.replace(/views?/i, '').replace(/,/g, '').trim().toUpperCase();
  const match = clean.match(/([\d.]+)\s*([KMB])?/);
  if (!match) return 0;
  const num = Number.parseFloat(match[1]);
  if (!Number.isFinite(num)) return 0;
  const mult =
    match[2] === 'B' ? 1_000_000_000 : match[2] === 'M' ? 1_000_000 : match[2] === 'K' ? 1_000 : 1;
  return Math.round(num * mult);
}

function parseClockDurationSeconds(label: string): number | null {
  const parts = label.trim().split(':').map((n) => Number.parseInt(n, 10));
  if (parts.some((n) => !Number.isFinite(n))) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

export function extractYouTubeCandidatesFromInitialData(
  data: Record<string, unknown>,
  defaults: {
    channelId: string;
    channelName: string;
    category: string;
    priority: number;
    sourceMethod: TrendCandidate['source_method'];
    forceShort?: boolean;
    limit?: number;
  },
): TrendCandidate[] {
  const results: TrendCandidate[] = [];
  const seen = new Set<string>();
  const limit = defaults.limit ?? 12;
  const stack: unknown[] = [data];

  const pushCandidate = (cand: {
    videoId: string;
    title: string;
    channelName?: string;
    channelId?: string;
    viewLabel?: string;
    lengthLabel?: string;
    isShort: boolean;
  }) => {
    if (results.length >= limit) return;
    if (!VIDEO_ID_RE.test(cand.videoId) || seen.has(cand.videoId)) return;
    const title = cand.title.trim();
    if (!title) return;
    seen.add(cand.videoId);

    const viewCount = parseApproximateViews(cand.viewLabel || '');
    const durationSec = cand.lengthLabel ? parseClockDurationSeconds(cand.lengthLabel) : null;
    const isShort =
      Boolean(defaults.forceShort) ||
      cand.isShort ||
      title.toLowerCase().includes('#short') ||
      (durationSec !== null && durationSec > 0 && durationSec <= 62);

    const baseVel =
      viewCount > 0
        ? Math.min(2500, Math.log10(Math.max(10, viewCount)) * 220)
        : 650 * defaults.priority;
    const velocityScore = safeScore(Number((baseVel * (isShort ? 1.45 : 1.0)).toFixed(2)), 500);
    const estLikes = viewCount > 0 ? Math.round(viewCount * 0.025) : 0;
    const engagementScore = safeScore(
      computeEngagementScore({
        view_count: viewCount,
        like_count: estLikes,
        velocity_score: velocityScore,
        is_short: isShort,
      }),
      velocityScore,
    );

    results.push({
      video_id: cand.videoId,
      channel_id: cand.channelId || defaults.channelId,
      channel_name: (cand.channelName || defaults.channelName).slice(0, 80),
      title: title.slice(0, 160),
      description: `${cand.channelName || defaults.channelName} (${cand.viewLabel || 'trending kids clip'})`,
      published_at: new Date().toISOString(),
      url: isShort
        ? `https://www.youtube.com/shorts/${cand.videoId}`
        : `https://www.youtube.com/watch?v=${cand.videoId}`,
      duration_seconds: durationSec ?? (isShort ? 42 : null),
      view_count: viewCount,
      like_count: 0,
      velocity_score: velocityScore,
      engagement_score: engagementScore,
      category: defaults.category,
      is_short: isShort,
      processed: false,
      discovered_at: new Date().toISOString(),
      source_method: defaults.sourceMethod,
      queue_status: 'queued',
    });
  };

  while (stack.length > 0 && results.length < limit) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i -= 1) {
        stack.push(node[i]);
      }
      continue;
    }

    const obj = node as Record<string, any>;

    // 1. Standard videoRenderer or gridVideoRenderer
    const vr = obj.videoRenderer || obj.gridVideoRenderer;
    if (vr && typeof vr.videoId === 'string') {
      const title =
        vr.title?.runs?.map((r: { text?: string }) => r.text ?? '').join('') ||
        vr.title?.simpleText ||
        vr.title?.accessibility?.accessibilityData?.label ||
        '';
      const channelName =
        vr.ownerText?.runs?.[0]?.text ||
        vr.longBylineText?.runs?.[0]?.text ||
        vr.shortBylineText?.runs?.[0]?.text ||
        defaults.channelName;
      const channelId =
        vr.ownerText?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId ||
        defaults.channelId;
      const viewLabel =
        vr.viewCountText?.simpleText ||
        vr.shortViewCountText?.simpleText ||
        vr.shortViewCountText?.accessibility?.accessibilityData?.label ||
        '';
      const lengthLabel = vr.lengthText?.simpleText || '';
      const navUrl = String(vr.navigationEndpoint?.commandMetadata?.webCommandMetadata?.url || '');
      pushCandidate({
        videoId: vr.videoId,
        title,
        channelName,
        channelId,
        viewLabel,
        lengthLabel,
        isShort: navUrl.includes('/shorts/'),
      });
    }

    // 2. Legacy Shorts reelItemRenderer
    const reel = obj.reelItemRenderer;
    if (reel && typeof reel.videoId === 'string') {
      const title =
        reel.headline?.simpleText ||
        reel.accessibility?.accessibilityData?.label ||
        'YouTube Kids Short';
      const viewLabel = reel.viewCountText?.simpleText || reel.viewCountText?.runs?.[0]?.text || '';
      pushCandidate({
        videoId: reel.videoId,
        title,
        viewLabel,
        isShort: true,
      });
    }

    // 3. Modern YouTube Shorts shortsLockupViewModel
    const lockup = obj.shortsLockupViewModel;
    if (lockup) {
      const entityId = String(lockup.entityId || '');
      const tapUrl = String(
        lockup.onTap?.innertubeCommand?.commandMetadata?.webCommandMetadata?.url ||
          lockup.onTap?.innertubeCommand?.reelWatchEndpoint?.videoId ||
          '',
      );
      const vidMatch =
        lockup.onTap?.innertubeCommand?.reelWatchEndpoint?.videoId ||
        tapUrl.match(/\/shorts\/([A-Za-z0-9_-]{6,20})/)?.[1] ||
        entityId.match(/([A-Za-z0-9_-]{11})$/)?.[1] ||
        '';
      const title =
        lockup.overlayMetadata?.primaryText?.content ||
        lockup.accessibilityText?.split(',')[0] ||
        '';
      const viewLabel =
        lockup.overlayMetadata?.secondaryText?.content ||
        lockup.accessibilityText ||
        '';
      if (vidMatch && title) {
        pushCandidate({
          videoId: vidMatch,
          title,
          viewLabel,
          isShort: true,
        });
      }
    }

    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') {
        stack.push(val);
      }
    }
  }

  return results;
}

export function parseYouTubeRss(xml: string, channel: ChannelSource): TrendCandidate[] {
  const entries = xml.match(/<entry>[\s\S]*?<\/entry>/gi) ?? [];
  const results: TrendCandidate[] = [];

  for (const entry of entries.slice(0, 15)) {
    const videoId =
      extractTag(entry, 'yt:videoId') ||
      extractTag(entry, 'id').replace(/^yt:video:/, '').trim();
    if (!videoId || !VIDEO_ID_RE.test(videoId)) {
      continue;
    }

    const title = extractTag(entry, 'title');
    const description =
      extractTag(entry, 'media:description') || extractTag(entry, 'summary');
    const publishedAt = safeIsoDate(extractTag(entry, 'published'));

    const hrefMatch = entry.match(/<link[^>]+href="([^"]+)"/i);
    const rawHref = hrefMatch ? decodeXmlEntities(hrefMatch[1]) : '';
    const safeUrl = rawHref.startsWith('https://www.youtube.com/')
      ? rawHref
      : `https://www.youtube.com/watch?v=${videoId}`;

    const rssViewsRaw = extractAttr(entry, 'media:statistics', 'views');
    const rssRatingCountRaw = extractAttr(entry, 'media:starRating', 'count');
    const viewCount = Number.parseInt(rssViewsRaw, 10) || 0;
    const likeCount = Number.parseInt(rssRatingCountRaw, 10) || 0;

    const isShort =
      title.toLowerCase().includes('#short') ||
      safeUrl.toLowerCase().includes('/shorts/') ||
      description.toLowerCase().includes('#shorts');

    const ageHours = safeAgeHours(publishedAt);
    const shortsBoost = isShort ? 1.65 : 0.85;
    const velocityScore = safeScore(
      Number(((1200 / ageHours) * (channel.priority || 1) * shortsBoost).toFixed(2)),
      100,
    );
    const engagementScore = safeScore(
      computeEngagementScore({
        view_count: viewCount,
        like_count: likeCount,
        velocity_score: velocityScore,
        is_short: isShort,
      }),
      velocityScore,
    );

    results.push({
      video_id: videoId,
      channel_id: channel.channel_id,
      channel_name: channel.name,
      title: title || 'Untitled Kids Clip',
      description: description.slice(0, 800),
      published_at: publishedAt,
      url: safeUrl,
      duration_seconds: isShort ? 42 : null,
      view_count: viewCount,
      like_count: likeCount,
      velocity_score: velocityScore,
      engagement_score: engagementScore,
      category: channel.category,
      is_short: isShort,
      processed: false,
      discovered_at: new Date().toISOString(),
      source_method: 'rss',
      queue_status: 'queued',
    });
  }

  return results;
}

async function scrapeChannelPageZeroQuota(channel: ChannelSource): Promise<TrendCandidate[]> {
  for (const tab of ['shorts', 'videos'] as const) {
    const url = `https://www.youtube.com/channel/${encodeURIComponent(channel.channel_id)}/${tab}`;
    const resp = await fetch(url, {
      headers: YOUTUBE_HTML_HEADERS,
      signal: AbortSignal.timeout(10_000),
    });
    if (!resp.ok) continue;
    const html = await resp.text();
    const initialData = extractBalancedJsonObject(html);
    if (!initialData) continue;
    const items = extractYouTubeCandidatesFromInitialData(initialData, {
      channelId: channel.channel_id,
      channelName: channel.name,
      category: channel.category,
      priority: channel.priority || 0.9,
      sourceMethod: 'keyword_search',
      forceShort: tab === 'shorts',
      limit: 10,
    });
    if (items.length > 0) return items;
  }
  return [];
}

async function scrapeTrendingKeywordZeroQuota(keyword: string): Promise<TrendCandidate[]> {
  // sp=CAMSAhAB sorts by view count / relevance on YouTube search
  const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(keyword)}&sp=CAMSAhAB`;
  const resp = await fetch(searchUrl, {
    headers: YOUTUBE_HTML_HEADERS,
    signal: AbortSignal.timeout(10_000),
  });
  if (!resp.ok) return [];
  const html = await resp.text();
  const initialData = extractBalancedJsonObject(html);
  if (!initialData) return [];

  return extractYouTubeCandidatesFromInitialData(initialData, {
    channelId: 'keyword_trend',
    channelName: 'YouTube Kids Trend',
    category: 'trending_search',
    priority: 1.0,
    sourceMethod: 'keyword_search',
    limit: 8,
  });
}

async function searchYouTubeApiKeywords(
  keyword: string,
  ytApiKey: string,
): Promise<TrendCandidate[]> {
  if (!ytApiKey) return [];
  const url = `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&order=viewCount&videoDuration=short&maxResults=8&q=${encodeURIComponent(
    keyword,
  )}&key=${encodeURIComponent(ytApiKey)}`;
  const resp = await fetch(url, { signal: AbortSignal.timeout(12_000) });
  if (!resp.ok) return [];
  const payload = (await resp.json()) as {
    items?: Array<{
      id?: { videoId?: string };
      snippet?: {
        channelId?: string;
        channelTitle?: string;
        title?: string;
        description?: string;
        publishedAt?: string;
      };
    }>;
  };
  const out: TrendCandidate[] = [];
  for (const item of payload.items ?? []) {
    const vid = item.id?.videoId ?? '';
    if (!VIDEO_ID_RE.test(vid)) continue;
    const sn = item.snippet;
    const title = decodeXmlEntities((sn?.title ?? 'Trending Kids Short').trim());
    const publishedAt = safeIsoDate(sn?.publishedAt);
    const velocityScore = safeScore(Number((1400 / safeAgeHours(publishedAt) * 1.5).toFixed(2)), 500);
    out.push({
      video_id: vid,
      channel_id: sn?.channelId || 'youtube_search',
      channel_name: sn?.channelTitle || 'YouTube Kids',
      title: title.slice(0, 160),
      description: decodeXmlEntities((sn?.description ?? '').trim()).slice(0, 800),
      published_at: publishedAt,
      url: `https://www.youtube.com/shorts/${vid}`,
      duration_seconds: 45,
      view_count: 0,
      like_count: 0,
      velocity_score: velocityScore,
      engagement_score: computeEngagementScore({
        view_count: 0,
        like_count: 0,
        velocity_score: velocityScore,
        is_short: true,
      }),
      category: 'trending_search',
      is_short: true,
      processed: false,
      discovered_at: new Date().toISOString(),
      source_method: 'youtube_api',
      queue_status: 'queued',
    });
  }
  return out;
}

async function enrichWithYouTubeStats(
  candidates: TrendCandidate[],
  ytApiKey: string,
  warnings: string[],
): Promise<{ enrichedCount: number; quotaUsed: number }> {
  if (!ytApiKey || candidates.length === 0) {
    return { enrichedCount: 0, quotaUsed: 0 };
  }
  const uniqueIds = Array.from(
    new Set(
      candidates
        .map((c) => c.video_id)
        .filter((id) => /^[A-Za-z0-9_-]{11}$/.test(id)),
    ),
  );
  let enrichedCount = 0;
  let quotaUsed = 0;

  for (let i = 0; i < uniqueIds.length; i += 50) {
    const chunk = uniqueIds.slice(i, i + 50);
    const apiUrl = `https://www.googleapis.com/youtube/v3/videos?part=statistics,contentDetails,snippet&id=${encodeURIComponent(
      chunk.join(','),
    )}&key=${encodeURIComponent(ytApiKey)}`;

    const resp = await fetch(apiUrl, { signal: AbortSignal.timeout(12_000) });
    if (!resp.ok) {
      warnings.push(`YouTube videos.list enrichment HTTP ${resp.status}`);
      continue;
    }
    quotaUsed += 1;

    const payload = (await resp.json()) as {
      items?: Array<{
        id?: string;
        statistics?: { viewCount?: string; likeCount?: string };
        contentDetails?: { duration?: string };
        snippet?: { title?: string; description?: string; publishedAt?: string };
      }>;
    };

    const statsById = new Map<string, NonNullable<typeof payload.items>[number]>();
    for (const item of payload.items ?? []) {
      if (item.id) statsById.set(item.id, item);
    }

    for (const cand of candidates) {
      const item = statsById.get(cand.video_id);
      if (!item) continue;
      const views = Number.parseInt(item.statistics?.viewCount ?? '0', 10) || cand.view_count;
      const likes = Number.parseInt(item.statistics?.likeCount ?? '0', 10) || cand.like_count;
      const durationSec =
        parseIsoDurationSeconds(item.contentDetails?.duration) ?? cand.duration_seconds;
      const isShort = cand.is_short || (durationSec !== null && durationSec > 0 && durationSec <= 62);

      if (item.snippet?.title) cand.title = item.snippet.title.slice(0, 160);
      if (item.snippet?.publishedAt) cand.published_at = safeIsoDate(item.snippet.publishedAt);
      cand.view_count = Math.max(cand.view_count, views);
      cand.like_count = Math.max(cand.like_count, likes);
      cand.duration_seconds = durationSec;
      cand.is_short = isShort;
      if (isShort) {
        cand.url = `https://www.youtube.com/shorts/${cand.video_id}`;
      }
      cand.source_method = 'youtube_api';
      cand.engagement_score = safeScore(
        computeEngagementScore({
          view_count: cand.view_count,
          like_count: cand.like_count,
          velocity_score: cand.velocity_score,
          is_short: cand.is_short,
        }),
        cand.velocity_score,
      );
      enrichedCount += 1;
    }
  }

  return { enrichedCount, quotaUsed };
}

function deduplicateCandidates(items: TrendCandidate[]): TrendCandidate[] {
  const byId = new Map<string, TrendCandidate>();
  for (const raw of items) {
    if (!raw || !raw.video_id || !VIDEO_ID_RE.test(raw.video_id)) continue;
    const clean: TrendCandidate = {
      ...raw,
      title: (raw.title || 'Untitled Kids Clip').trim().slice(0, 160),
      description: (raw.description || '').trim().slice(0, 800),
      published_at: safeIsoDate(raw.published_at),
      view_count: safeScore(Number(raw.view_count), 0),
      like_count: safeScore(Number(raw.like_count), 0),
      velocity_score: safeScore(Number(raw.velocity_score), 100),
      engagement_score: safeScore(Number(raw.engagement_score ?? raw.velocity_score), 100),
    };
    const prev = byId.get(clean.video_id);
    if (!prev) {
      byId.set(clean.video_id, clean);
    } else {
      byId.set(clean.video_id, {
        ...prev,
        title: clean.title.length > prev.title.length ? clean.title : prev.title,
        view_count: Math.max(prev.view_count, clean.view_count),
        like_count: Math.max(prev.like_count, clean.like_count),
        is_short: prev.is_short || clean.is_short,
        engagement_score: Math.max(prev.engagement_score ?? 0, clean.engagement_score ?? 0),
      });
    }
  }
  return Array.from(byId.values());
}

export async function runTrendingScoutCycle(
  triggerType: 'daemon_24x7' | 'manual' | 'cron' = 'manual',
): Promise<{
  run: ScraperRunRecord;
  candidates: TrendCandidate[];
}> {
  const startedAt = new Date().toISOString();
  const { channels, trending_seed_keywords } = loadChannelsConfig();
  const enabledChannels = channels.filter(
    (c) => c.enabled && CHANNEL_ID_RE.test(c.channel_id),
  );
  const ytApiKey = process.env.YOUTUBE_API_KEY?.trim() || '';

  const discovered: TrendCandidate[] = [];
  const warnings: string[] = [];
  let quotaUnitsUsed = 0;

  if (enabledChannels.length === 0) {
    warnings.push('No enabled YouTube channels configured in config/channels.json.');
  }

  await Promise.all(
    enabledChannels.map(async (channel) => {
      try {
        const feedUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(
          channel.channel_id,
        )}`;
        const resp = await fetch(feedUrl, {
          headers: {
            'User-Agent': YOUTUBE_HTML_HEADERS['User-Agent'],
            Accept: 'application/atom+xml,application/xml,text/xml,*/*',
          },
          signal: AbortSignal.timeout(12_000),
        });

        let channelItems: TrendCandidate[] = [];
        if (resp.ok) {
          channelItems = parseYouTubeRss(await resp.text(), channel);
        }

        // Layer B: 0-quota channel /shorts & /videos HTML ytInitialData fallback
        if (channelItems.length === 0) {
          channelItems = await scrapeChannelPageZeroQuota(channel).catch(() => []);
        }

        // Layer C: 1-unit YouTube Data API playlistItems fallback
        if (channelItems.length === 0 && ytApiKey && channel.channel_id.startsWith('UC')) {
          const uploadsId = `UU${channel.channel_id.slice(2)}`;
          const apiUrl = `https://www.googleapis.com/youtube/v3/playlistItems?part=snippet&playlistId=${encodeURIComponent(
            uploadsId,
          )}&maxResults=10&key=${encodeURIComponent(ytApiKey)}`;
          const apiResp = await fetch(apiUrl, { signal: AbortSignal.timeout(12_000) });
          if (apiResp.ok) {
            const payload = (await apiResp.json()) as {
              items?: Array<{
                snippet?: {
                  title?: string;
                  description?: string;
                  publishedAt?: string;
                  resourceId?: { videoId?: string };
                };
              }>;
            };
            for (const item of payload.items ?? []) {
              const sn = item.snippet;
              const vid = sn?.resourceId?.videoId ?? '';
              if (!vid || !VIDEO_ID_RE.test(vid)) continue;
              const title = (sn?.title ?? 'Untitled Kids Clip').trim();
              const desc = (sn?.description ?? '').trim();
              const publishedAt = safeIsoDate(sn?.publishedAt);
              const isShort =
                title.toLowerCase().includes('#short') ||
                desc.toLowerCase().includes('#shorts');
              const ageHours = safeAgeHours(publishedAt);
              const velocityScore = safeScore(
                Number(((1200 / ageHours) * (channel.priority || 1) * (isShort ? 1.65 : 0.85)).toFixed(2)),
                100,
              );
              channelItems.push({
                video_id: vid,
                channel_id: channel.channel_id,
                channel_name: channel.name,
                title,
                description: desc.slice(0, 800),
                published_at: publishedAt,
                url: `https://www.youtube.com/watch?v=${vid}`,
                duration_seconds: isShort ? 42 : null,
                view_count: 0,
                like_count: 0,
                velocity_score: velocityScore,
                engagement_score: computeEngagementScore({
                  view_count: 0,
                  like_count: 0,
                  velocity_score: velocityScore,
                  is_short: isShort,
                }),
                category: channel.category,
                is_short: isShort,
                processed: false,
                discovered_at: new Date().toISOString(),
                source_method: 'youtube_api',
                queue_status: 'queued',
              });
            }
            quotaUnitsUsed += 1;
          } else {
            warnings.push(`${channel.name}: RSS HTTP ${resp.status}, API HTTP ${apiResp.status}`);
          }
        } else if (channelItems.length === 0) {
          warnings.push(
            `${channel.name}: RSS HTTP ${resp.status} and channel scrape returned 0 videos`,
          );
        }

        discovered.push(...channelItems);
      } catch (err) {
        warnings.push(
          `${channel.name}: ${err instanceof Error ? err.message : 'Feed fetch failed'}`,
        );
      }
    }),
  );

  // Fetch trending kids seed keywords via 0-quota search scraping (rotating keywords)
  const keywordsToCheck = trending_seed_keywords.slice(0, 3);
  await Promise.all(
    keywordsToCheck.map(async (kw) => {
      try {
        const kwResults = await scrapeTrendingKeywordZeroQuota(kw);
        discovered.push(...kwResults);
      } catch (err) {
        warnings.push(
          `Keyword "${kw}": ${err instanceof Error ? err.message : 'Search scrape skipped'}`,
        );
      }
    }),
  );

  // Fallback to YouTube Data API search if 0 videos were discovered across RSS & HTML scraping
  if (discovered.length === 0 && ytApiKey && keywordsToCheck.length > 0) {
    try {
      const apiKw = await searchYouTubeApiKeywords(keywordsToCheck[0], ytApiKey);
      discovered.push(...apiKw);
      if (apiKw.length > 0) quotaUnitsUsed += 100;
    } catch (err) {
      warnings.push(
        `YouTube API search fallback failed: ${err instanceof Error ? err.message : 'error'}`,
      );
    }
  }

  const deduped = deduplicateCandidates(discovered);

  // Enrich view, like & duration counts using 1-unit videos.list when YOUTUBE_API_KEY is available
  let enrichedCount = 0;
  try {
    const enrichRes = await enrichWithYouTubeStats(deduped, ytApiKey, warnings);
    enrichedCount = enrichRes.enrichedCount;
    quotaUnitsUsed += enrichRes.quotaUsed;
  } catch (err) {
    warnings.push(
      `Stats enrichment warning: ${err instanceof Error ? err.message : 'videos.list failed'}`,
    );
  }

  // Reload fresh state after async network fetches to avoid overwriting concurrent job mutations
  const latestState = loadState();
  if (quotaUnitsUsed > 0) {
    const today = getTodayUtc();
    latestState.quota_by_date[today] = (latestState.quota_by_date[today] ?? 0) + quotaUnitsUsed;
  }
  if (getDbStats().total_trends === 0 && latestState.candidates.length > 0) {
    upsertTrendingCandidates(latestState.candidates);
  }
  const { inserted } = upsertTrendingCandidates(deduped);
  const dailyGoal = Math.max(1, latestState.settings.videos_per_day || 6);
  rebalanceTrendingBatches(dailyGoal);

  const backlog = getTrendingBacklog(120);
  latestState.candidates = backlog.slice(0, 80);
  latestState.last_scouted_at = new Date().toISOString();
  saveState(latestState);

  const run: ScraperRunRecord = {
    run_id: `run_${crypto.randomBytes(5).toString('hex')}`,
    trigger_type: triggerType,
    started_at: startedAt,
    finished_at: new Date().toISOString(),
    videos_scanned: deduped.length,
    new_trends_saved: inserted,
    enriched_with_stats: enrichedCount,
    batch_produced_count: 0,
    warnings,
  };
  recordScraperRun(run);

  return { run, candidates: latestState.candidates };
}
