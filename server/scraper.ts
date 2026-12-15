import crypto from 'node:crypto';
import {
  computeEngagementScore,
  getTrendingBacklog,
  rebalanceTrendingBatches,
  recordScraperRun,
  upsertTrendingCandidates,
} from './db.ts';
import { getTodayUtc, loadChannelsConfig, loadState, saveState } from './store.ts';
import type { ChannelSource, ScraperRunRecord, TrendCandidate } from './types.ts';

const CHANNEL_ID_RE = /^UC[A-Za-z0-9_-]{20,26}$/;

function decodeXmlEntities(input: string): string {
  return input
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

function parseIsoDurationSeconds(iso?: string): number | null {
  if (!iso) return null;
  const m = iso.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  if (!m) return null;
  const h = Number.parseInt(m[1] ?? '0', 10);
  const min = Number.parseInt(m[2] ?? '0', 10);
  const s = Number.parseInt(m[3] ?? '0', 10);
  return h * 3600 + min * 60 + s;
}

export function parseYouTubeRss(xml: string, channel: ChannelSource): TrendCandidate[] {
  const entries = xml.match(/<entry>[\s\S]*?<\/entry>/gi) ?? [];
  const results: TrendCandidate[] = [];
  const nowMs = Date.now();

  for (const entry of entries.slice(0, 15)) {
    const videoId =
      extractTag(entry, 'yt:videoId') ||
      extractTag(entry, 'id').replace(/^yt:video:/, '').trim();
    if (!videoId || !/^[A-Za-z0-9_-]{6,20}$/.test(videoId)) {
      continue;
    }

    const title = extractTag(entry, 'title');
    const description =
      extractTag(entry, 'media:description') || extractTag(entry, 'summary');
    const publishedRaw = extractTag(entry, 'published') || new Date().toISOString();
    const publishedMs = Date.parse(publishedRaw);
    const publishedAt = Number.isNaN(publishedMs)
      ? new Date().toISOString()
      : new Date(publishedMs).toISOString();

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

    const ageHours = Math.max(1, (nowMs - Date.parse(publishedAt)) / 3_600_000);
    const shortsBoost = isShort ? 1.65 : 0.85;
    const velocityScore = Number(((1200 / ageHours) * channel.priority * shortsBoost).toFixed(2));
    const engagementScore = computeEngagementScore({
      view_count: viewCount,
      like_count: likeCount,
      velocity_score: velocityScore,
      is_short: isShort,
    });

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

function parseApproximateViews(label: string): number {
  const clean = label.replace(/views?/i, '').replace(/,/g, '').trim().toUpperCase();
  const match = clean.match(/([\d.]+)\s*([KMB])?/);
  if (!match) return 0;
  const num = Number.parseFloat(match[1]);
  if (Number.isNaN(num)) return 0;
  const mult =
    match[2] === 'B' ? 1_000_000_000 : match[2] === 'M' ? 1_000_000 : match[2] === 'K' ? 1_000 : 1;
  return Math.round(num * mult);
}

async function scrapeTrendingKeywordZeroQuota(keyword: string): Promise<TrendCandidate[]> {
  const results: TrendCandidate[] = [];
  // sp=CAMSAhAB sorts by view count / relevance on YouTube search
  const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(keyword)}&sp=CAMSAhAB`;
  const resp = await fetch(searchUrl, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'Accept-Language': 'en-US,en;q=0.9',
    },
    signal: AbortSignal.timeout(10_000),
  });
  if (!resp.ok) return results;
  const html = await resp.text();
  const jsonMatch = html.match(/var ytInitialData = (\{[\s\S]*?\});<\/script>/);
  if (!jsonMatch) return results;

  const data = JSON.parse(jsonMatch[1]) as Record<string, unknown>;
  const contents =
    (data as any)?.contents?.twoColumnSearchResultsRenderer?.primaryContents
      ?.sectionListRenderer?.contents ?? [];

  for (const section of contents) {
    const items = section?.itemSectionRenderer?.contents ?? [];
    for (const item of items) {
      const vr = item?.videoRenderer;
      if (!vr?.videoId || !/^[A-Za-z0-9_-]{6,20}$/.test(vr.videoId)) continue;
      const title =
        vr.title?.runs?.map((r: { text?: string }) => r.text ?? '').join('') ||
        vr.title?.simpleText ||
        '';
      if (!title) continue;
      const channelName =
        vr.ownerText?.runs?.[0]?.text || vr.longBylineText?.runs?.[0]?.text || 'YouTube Kids Trend';
      const channelId =
        vr.ownerText?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId || 'keyword_trend';
      const viewLabel = vr.viewCountText?.simpleText || vr.shortViewCountText?.simpleText || '';
      const viewCount = parseApproximateViews(viewLabel);
      const lengthLabel = vr.lengthText?.simpleText || '';
      let durationSec: number | null = null;
      if (/^\d+:\d+$/.test(lengthLabel)) {
        const [m, s] = lengthLabel.split(':').map((n: string) => Number.parseInt(n, 10));
        durationSec = m * 60 + s;
      }
      const isShort =
        title.toLowerCase().includes('#short') ||
        (durationSec !== null && durationSec <= 62);
      const velocityScore = Number(
        (Math.min(2500, Math.log10(Math.max(10, viewCount)) * 220) * (isShort ? 1.4 : 1)).toFixed(2),
      );
      const engagementScore = computeEngagementScore({
        view_count: viewCount,
        like_count: Math.round(viewCount * 0.03),
        velocity_score: velocityScore,
        is_short: isShort,
      });

      results.push({
        video_id: vr.videoId,
        channel_id: channelId,
        channel_name: channelName,
        title: title.slice(0, 160),
        description: `Trending search match for "${keyword}" (${viewLabel || 'high velocity'})`,
        published_at: new Date().toISOString(),
        url: isShort
          ? `https://www.youtube.com/shorts/${vr.videoId}`
          : `https://www.youtube.com/watch?v=${vr.videoId}`,
        duration_seconds: durationSec,
        view_count: viewCount,
        like_count: 0,
        velocity_score: velocityScore,
        engagement_score: engagementScore,
        category: 'trending_search',
        is_short: isShort,
        processed: false,
        discovered_at: new Date().toISOString(),
        source_method: 'keyword_search',
        queue_status: 'queued',
      });
      if (results.length >= 6) break;
    }
    if (results.length >= 6) break;
  }

  return results;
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

      cand.view_count = Math.max(cand.view_count, views);
      cand.like_count = Math.max(cand.like_count, likes);
      cand.duration_seconds = durationSec;
      cand.is_short = isShort;
      cand.source_method = 'youtube_api';
      cand.engagement_score = computeEngagementScore({
        view_count: cand.view_count,
        like_count: cand.like_count,
        velocity_score: cand.velocity_score,
        is_short: cand.is_short,
      });
      enrichedCount += 1;
    }
  }

  return { enrichedCount, quotaUsed };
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
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            Accept: 'application/atom+xml,application/xml,text/xml,*/*',
          },
          signal: AbortSignal.timeout(12_000),
        });

        if (resp.ok) {
          const xml = await resp.text();
          discovered.push(...parseYouTubeRss(xml, channel));
        } else if (ytApiKey && channel.channel_id.startsWith('UC')) {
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
            const nowMs = Date.now();
            for (const item of payload.items ?? []) {
              const sn = item.snippet;
              const vid = sn?.resourceId?.videoId ?? '';
              if (!vid || !/^[A-Za-z0-9_-]{6,20}$/.test(vid)) continue;
              const title = (sn?.title ?? 'Untitled Kids Clip').trim();
              const desc = (sn?.description ?? '').trim();
              const publishedAt = sn?.publishedAt ?? new Date().toISOString();
              const isShort =
                title.toLowerCase().includes('#short') ||
                desc.toLowerCase().includes('#shorts');
              const ageHours = Math.max(1, (nowMs - Date.parse(publishedAt)) / 3_600_000);
              const velocityScore = Number(
                ((1200 / ageHours) * channel.priority * (isShort ? 1.65 : 0.85)).toFixed(2),
              );
              discovered.push({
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
        } else {
          warnings.push(
            `${channel.name}: YouTube RSS HTTP ${resp.status} (set YOUTUBE_API_KEY in .env for API stats fallback)`,
          );
        }
      } catch (err) {
        warnings.push(
          `${channel.name}: ${err instanceof Error ? err.message : 'Feed fetch failed'}`,
        );
      }
    }),
  );

  // Also fetch 2 trending kids seed keywords via 0-quota search scraping for wider YouTube Kids trends
  const keywordsToCheck = trending_seed_keywords.slice(0, 2);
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

  // Enrich view & like counts using 1-unit videos.list when YOUTUBE_API_KEY is available
  let enrichedCount = 0;
  try {
    const enrichRes = await enrichWithYouTubeStats(discovered, ytApiKey, warnings);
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
  if (latestState.candidates.length > 0) {
    upsertTrendingCandidates(latestState.candidates);
  }
  const { inserted } = upsertTrendingCandidates(discovered);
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
    videos_scanned: discovered.length,
    new_trends_saved: inserted,
    enriched_with_stats: enrichedCount,
    batch_produced_count: 0,
    warnings,
  };
  recordScraperRun(run);

  return { run, candidates: latestState.candidates };
}
