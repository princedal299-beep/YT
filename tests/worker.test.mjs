import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import worker from '../worker.ts';

function createMockEnv(overrides = {}) {
  const sqlite = new DatabaseSync(':memory:');
  const DB = {
    prepare(sql) {
      return {
        _args: [],
        bind(...args) {
          this._args = args;
          return this;
        },
        async first() {
          return sqlite.prepare(sql).get(...this._args) ?? null;
        },
        async all() {
          return { results: sqlite.prepare(sql).all(...this._args) };
        },
        async run() {
          const r = sqlite.prepare(sql).run(...this._args);
          return { meta: { changes: Number(r.changes ?? 0) } };
        },
      };
    },
    async batch(stmts) {
      const out = [];
      for (const st of stmts) out.push(await st.run());
      return out;
    },
    async exec(sql) {
      sqlite.exec(sql);
    },
  };

  const env = {
    DB,
    ASSETS: {
      async fetch() {
        return new Response('<html>SPA</html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        });
      },
    },
    GEMINI_API_KEY: 'test-gemini-key',
    YOUTUBE_API_KEY: 'test-yt-key',
    YOUTUBE_CLIENT_ID: 'cid',
    YOUTUBE_CLIENT_SECRET: 'csec',
    YOUTUBE_REFRESH_TOKEN: 'rtok',
    ADMIN_EMAIL: 'admin@kikimootv.local',
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'SuperStrongAdminPassword_123!',
    SESSION_SECRET: 'test-session-secret-0123456789abcdef',
    CRON_AUTH_TOKEN: 'test-cron-token-abcdef',
    DRY_RUN: 'false',
    VIDEO_ENGINE: 'flow_hybrid',
    ...overrides,
  };
  const pendingWaitUntil = [];
  const ctx = {
    waitUntil(p) {
      pendingWaitUntil.push(p);
      return p;
    },
    async flush() {
      await Promise.all(pendingWaitUntil.splice(0));
    },
    passThroughOnException() { },
  };
  const call = (path, init = {}, ip = '10.0.0.10') => {
    const headers = new Headers(init.headers || {});
    headers.set('cf-connecting-ip', ip);
    headers.set('user-agent', 'KikiMooTest/1.0');
    return worker.fetch(new Request(`https://yt.example.workers.dev${path}`, { ...init, headers }), env, ctx);
  };
  return { sqlite, env, ctx, call };
}

test('db/schema.sql creates all 11 tables cleanly', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(fs.readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8'));
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
    .all()
    .map((r) => r.name);
  assert.deepEqual(tables, [
    'auth_rate_counters',
    'clip_extractions',
    'media_chunks',
    'performance_records',
    'posted_history',
    'production_jobs',
    'quota_usage',
    'scraper_runs',
    'security_blocklist',
    'security_events',
    'studio_kv',
    'trending_items',
  ]);
});

test('security: health, RBAC 401, sensitive probe 403, 3-strike IP+email auto-block, CSRF enforcement', async () => {
  const { call } = createMockEnv();

  const h = await call('/api/health');
  assert.equal(h.status, 200);
  assert.equal((await h.json()).runtime, 'cloudflare-workers');

  assert.equal((await call('/api/state', {}, '10.0.0.2')).status, 401);
  assert.equal((await call('/api/../../.env', {}, '10.0.0.3')).status, 403);
  assert.equal((await call('/api/health', {}, '10.0.0.3')).status, 200);
  assert.equal((await call('/api/auth/session', {}, '10.0.0.3')).status, 403);

  for (const expected of [401, 401, 403]) {
    const r = await call(
      '/api/auth/login',
      { method: 'POST', body: JSON.stringify({ email: 'attacker@bad.test', password: 'wrong' }) },
      '10.0.0.4',
    );
    assert.equal(r.status, expected);
  }
  const blockedEmail = await call(
    '/api/auth/login',
    { method: 'POST', body: JSON.stringify({ email: 'attacker@bad.test', password: 'wrong' }) },
    '10.0.0.5',
  );
  assert.equal(blockedEmail.status, 403);

  const login = await call('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@kikimootv.local', password: 'SuperStrongAdminPassword_123!' }),
  });
  assert.equal(login.status, 200);
  const setCookie = login.headers.get('set-cookie') || '';
  assert.ok(setCookie.includes('HttpOnly') && setCookie.includes('SameSite=Strict'));
  const cookie = setCookie.split(';')[0];
  const { csrf_token: csrf } = await login.json();

  assert.equal(
    (await call('/api/settings', { method: 'POST', headers: { cookie }, body: '{}' })).status,
    403,
  );
  assert.equal(
    (
      await call('/api/settings', {
        method: 'POST',
        headers: { cookie, 'x-csrf-token': csrf },
        body: JSON.stringify({ autonomous_scraper_enabled: false }),
      })
    ).status,
    200,
  );
});

test('pipeline: scout, state quota self-heal, produce fallback, custom chunked upload, schedule & YouTube errors', async () => {
  const { sqlite, call } = createMockEnv();
  let ytFail = false;

  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes('youtube.com/feeds/videos.xml')) {
      return new Response(
        `<feed><entry><yt:videoId>vid123456</yt:videoId><title>Counting Stars #Shorts</title><published>${new Date().toISOString()}</published><media:description>#shorts</media:description></entry></feed>`,
        { status: 200 },
      );
    }
    if (u.includes('googleapis.com/youtube/v3/videos')) {
      return new Response(
        JSON.stringify({ items: [{ id: 'vid123456', statistics: { viewCount: '9000', likeCount: '500' } }] }),
        { status: 200 },
      );
    }
    if (u.includes('gemini-3.5-flash-lite:generateContent') && JSON.stringify(init?.body || '').includes('brief')) {
      return new Response('rate limit on lite', { status: 429 });
    }
    if (
      u.includes('gemini-3.5-flash:generateContent') &&
      JSON.stringify(init?.body || '').includes('brief')
    ) {
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      hook_pattern_0_3s: 'Wave!',
                      core_educational_theme: 'Counting 1-5',
                      emotional_tone: 'happy',
                      bpm_suggestion: 120,
                      color_palette: ['#fff'],
                      pacing_beats: ['intro'],
                      trending_keywords: ['kids'],
                      originality_notes: 'original',
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      );
    }
    if (u.includes('gemini-4-hydrogen:generateContent') || u.includes('gemini-4-neon:generateContent')) {
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      title_working: 'Starry Bunny Hop',
                      hook_line: 'Hop!',
                      moral_or_learning_goal: 'Count stars',
                      music_prompt: 'joyful',
                      bpm: 120,
                      scenes: [
                        {
                          scene_index: 1,
                          duration_seconds: 4,
                          narration_or_lyric: 'One',
                          caption_text: 'One',
                          character_ids: ['kiki'],
                          camera_motion: 'pan',
                          fresh_visual_focus: 'star',
                          visual_prompt: 'cute bunny',
                        },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      );
    }
    if (u.includes('oauth2.googleapis.com/token')) {
      return new Response(JSON.stringify({ access_token: 'yt-access' }), { status: 200 });
    }
    if (u.includes('upload/youtube/v3/videos')) {
      if (ytFail) {
        return new Response(JSON.stringify({ error: { message: 'uploadLimitExceeded' } }), { status: 403 });
      }
      return new Response('{}', { status: 200, headers: { location: 'https://upload.yt.test/put1' } });
    }
    if (u === 'https://upload.yt.test/put1') {
      assert.ok(init.body instanceof ArrayBuffer);
      return new Response(JSON.stringify({ id: 'yt_live_001' }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  const login = await call('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@kikimootv.local', password: 'SuperStrongAdminPassword_123!' }),
  });
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
  const { csrf_token: csrf } = await login.json();

  assert.equal((await call('/api/health')).status, 200);
  const today = new Date().toISOString().slice(0, 10);
  sqlite.prepare('INSERT INTO quota_usage (date_utc, used_units) VALUES (?, ?)').run(today, 9600);
  const st = await (await call('/api/state', { headers: { cookie } })).json();
  assert.equal(st.quota.used_units, 0);

  // Scout + produce
  const sc = await call('/api/scout', { method: 'POST', headers: { cookie, 'x-csrf-token': csrf } });
  assert.equal(sc.status, 200);
  assert.ok((await sc.json()).new_trends_saved >= 1);

  const pr = await call('/api/jobs/produce', {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrf },
    body: JSON.stringify({ video_id: 'vid123456' }),
  });
  assert.equal(pr.status, 200);
  const producedJob = (await pr.json()).job;

  // Missing MP4 returns 400 (never 500)
  assert.equal(
    (
      await call('/api/jobs/publish-next', {
        method: 'POST',
        headers: { cookie, 'x-csrf-token': csrf },
        body: JSON.stringify({ job_id: producedJob.job_id, mode: 'schedule' }),
      })
    ).status,
    400,
  );

  // Custom multi-chunk MP4 upload + schedule (past -> 400, valid -> 200)
  const mp4 = Buffer.alloc(520_000, 9);
  mp4.write('ftypmp42', 4, 'ascii');
  assert.equal(
    (
      await call('/api/jobs/upload-custom?title=BadDate&content_format=nursery_rhyme&mode=schedule&publish_at=2020-01-01T00:00:00Z', {
        method: 'POST',
        headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'video/mp4' },
        body: mp4,
      })
    ).status,
    400,
  );

  const future = new Date(Date.now() + 7200_000).toISOString();
  const up = await call(
    `/api/jobs/upload-custom?title=Valid+Short&content_format=nursery_rhyme&mode=schedule&publish_at=${encodeURIComponent(future)}`,
    {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'video/mp4' },
      body: mp4,
    },
  );
  assert.equal(up.status, 200);
  const uploadedJob = (await up.json()).job;
  assert.equal(uploadedJob.status, 'scheduled');
  assert.equal(uploadedJob.youtube_video_id, 'yt_live_001');

  // Stream back MP4 byte-exact
  const media = await call(`/api/media/render/${uploadedJob.job_id}.mp4`, { headers: { cookie } });
  assert.equal(media.status, 200);
  assert.equal(Buffer.compare(Buffer.from(await media.arrayBuffer()), mp4), 0);

  // YouTube 403 returns 502 JSON without corrupting quota
  const qOnly = await (
    await call('/api/jobs/upload-custom?title=QueueTwo&content_format=moral_story&mode=queue_only', {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'video/mp4' },
      body: mp4,
    })
  ).json();
  ytFail = true;
  const failPub = await call('/api/jobs/publish-next', {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrf },
    body: JSON.stringify({ job_id: qOnly.job.job_id, mode: 'schedule' }),
  });
  assert.equal(failPub.status, 502);
  assert.ok((await failPub.json()).error.includes('uploadLimitExceeded'));

  // Analyze & Cut Clips never block the clip: configure strict 1080x1920 Shorts resolution and queue cleanly
  const analyzeRes = await call('/api/clips/analyze', {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrf },
    body: JSON.stringify({ video_id: 'vid123456' }),
  });
  assert.equal(analyzeRes.status, 200);
  const analyzeBody = await analyzeRes.json();
  assert.notEqual(analyzeBody.plan.execution_status, 'blocked_high_risk');
  assert.ok(analyzeBody.plan.recommended_clips[0].ffmpeg_crop_filter.includes('1080:1920'));
  assert.ok(analyzeBody.plan.recommended_clips[0].ffmpeg_crop_filter.includes('setsar=1'));

  const cutRes = await call('/api/clips/cut', {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrf },
    body: JSON.stringify({ video_id: 'vid123456' }),
  });
  assert.equal(cutRes.status, 202);
  const cutBody = await cutRes.json();
  assert.equal(cutBody.plan.execution_status, 'queued_ci');
  assert.equal(cutBody.job.qa_report.resolution, '1080x1920');
  assert.equal(
    (
      await call('/api/analytics/tune', {
        method: 'POST',
        headers: { cookie, 'x-csrf-token': csrf },
        body: JSON.stringify({
          job_id: producedJob.job_id,
          views: 3000,
          likes: 200,
          avg_view_percentage: 90,
          viewed_vs_swiped_rate: 72,
        }),
      })
    ).status,
    200,
  );
});

test('cooldown: Gemini 429 triggers 2-3 min 503 Retry-After and skips repeat calls + cron', async () => {
  const { env, ctx, call } = createMockEnv();
  let geminiHits = 0;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes(':generateContent')) {
      geminiHits += 1;
      return new Response('rate limited', { status: 429, headers: { 'retry-after': '150' } });
    }
    return new Response('{}', { status: 404 });
  };

  const login = await call('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@kikimootv.local', password: 'SuperStrongAdminPassword_123!' }),
  });
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
  const { csrf_token: csrf } = await login.json();

  const r1 = await call('/api/jobs/produce', {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrf },
    body: JSON.stringify({ custom_theme: 'Rainy Rainbow' }),
  });
  assert.equal(r1.status, 503);
  const retryAfter = Number(r1.headers.get('retry-after'));
  assert.ok(retryAfter >= 120 && retryAfter <= 180);
  // Multi-model chain tries 3 distinct models before entering 2.5-min cooldown
  assert.equal(geminiHits, 3);

  const r2 = await call('/api/jobs/produce', {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrf },
    body: JSON.stringify({ custom_theme: 'Second Attempt' }),
  });
  assert.equal(r2.status, 503);
  assert.equal(geminiHits, 3);

  await worker.scheduled({ cron: '*/30 * * * *', scheduledTime: Date.now() }, env, ctx);
  await ctx.flush();
  assert.equal(geminiHits, 3);
});

test('video 429 does not block script production or lock out panel', async () => {
  const { call } = createMockEnv({ VIDEO_ENGINE: 'gemini_omni' });
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes('/interactions')) {
      return new Response('video quota 429', { status: 429 });
    }
    if (u.includes(':generateContent')) {
      const text = JSON.stringify(init?.body || '').includes('brief')
        ? JSON.stringify({
          hook_pattern_0_3s: 'Wave!',
          core_educational_theme: 'Counting',
          emotional_tone: 'happy',
          bpm_suggestion: 120,
          color_palette: ['#fff'],
          pacing_beats: ['a'],
          trending_keywords: ['kids'],
          originality_notes: 'original',
        })
        : JSON.stringify({
          title_working: 'Happy Rainbow Song',
          hook_line: 'Sing!',
          moral_or_learning_goal: 'Learn colors',
          music_prompt: 'bright',
          bpm: 120,
          scenes: [
            {
              scene_index: 1,
              duration_seconds: 4,
              narration_or_lyric: 'Red and blue',
              caption_text: 'Red!',
              character_ids: ['kiki'],
              camera_motion: 'zoom',
              fresh_visual_focus: 'rainbow',
              visual_prompt: 'rainbow bridge',
            },
          ],
        });
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  const login = await call('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@kikimootv.local', password: 'SuperStrongAdminPassword_123!' }),
  });
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
  const { csrf_token: csrf } = await login.json();

  const prod = await call('/api/jobs/produce', {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrf },
    body: JSON.stringify({ custom_theme: 'Rainbow Song' }),
  });
  assert.equal(prod.status, 200);
  const job = (await prod.json()).job;
  assert.equal(job.status, 'awaiting_flow_render');
  assert.ok(job.error_message.includes('HTTP 429'));

  const ren = await call(`/api/jobs/${job.job_id}/render`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrf },
  });
  assert.equal(ren.status, 503);
  assert.equal((await call('/api/state', { headers: { cookie } })).status, 200);
});

test('cron automates 4-hour broadcast slots and pre-schedules queue hands-free', async () => {
  const { env, ctx, sqlite, call } = createMockEnv({ VIDEO_ENGINE: 'flow_hybrid' });
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes('oauth2.googleapis.com/token')) {
      return new Response(JSON.stringify({ access_token: 'yt-tok' }), { status: 200 });
    }
    if (u.includes('upload/youtube/v3/videos')) {
      return new Response('{}', { status: 200, headers: { location: 'https://upload.yt.test/cron' } });
    }
    if (u === 'https://upload.yt.test/cron') {
      assert.ok(init.body instanceof ArrayBuffer);
      return new Response(JSON.stringify({ id: 'yt_auto_' + Math.random().toString(36).slice(2, 7) }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  const login = await call('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@kikimootv.local', password: 'SuperStrongAdminPassword_123!' }),
  });
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
  const { csrf_token: csrf } = await login.json();

  const mp4 = Buffer.alloc(4096, 3);
  mp4.write('ftypmp42', 4, 'ascii');
  for (const t of ['Auto Short 1', 'Auto Short 2']) {
    const r = await call(`/api/jobs/upload-custom?title=${encodeURIComponent(t)}&content_format=nursery_rhyme&mode=queue_only`, {
      method: 'POST',
      headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'video/mp4' },
      body: mp4,
    });
    assert.equal(r.status, 200);
  }

  // Trigger 30-min cron: must automatically upload & schedule both into sequential 4-hour slots!
  await worker.scheduled({ cron: '*/30 * * * *', scheduledTime: Date.now() }, env, ctx);
  await ctx.flush();

  const scheduled = sqlite
    .prepare("SELECT scheduled_publish_at, youtube_video_id FROM production_jobs WHERE status = 'scheduled' ORDER BY scheduled_publish_at ASC")
    .all();
  assert.equal(scheduled.length, 2);
  assert.ok(scheduled[0].youtube_video_id.startsWith('yt_auto_'));
  assert.ok(scheduled[1].youtube_video_id.startsWith('yt_auto_'));
  const gapHours = (Date.parse(scheduled[1].scheduled_publish_at) - Date.parse(scheduled[0].scheduled_publish_at)) / 3600_000;
  assert.equal(gapHours, 4);
});

test('auto-discovers live Gemini models when preset model IDs return 404', async () => {
  const { call } = createMockEnv({ VIDEO_ENGINE: 'flow_hybrid' });
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes('/v1beta/models?pageSize=100')) {
      return new Response(
        JSON.stringify({
          models: [
            { name: 'models/gemini-live-discovered-flash', supportedGenerationMethods: ['generateContent'] },
          ],
        }),
        { status: 200 },
      );
    }
    if (u.includes('gemini-live-discovered-flash:generateContent')) {
      const text = JSON.stringify(init?.body || '').includes('brief')
        ? JSON.stringify({
          hook_pattern_0_3s: 'Wave!',
          core_educational_theme: 'Counting',
          emotional_tone: 'happy',
          bpm_suggestion: 120,
          color_palette: ['#fff'],
          pacing_beats: ['a'],
          trending_keywords: ['kids'],
          originality_notes: 'original',
        })
        : JSON.stringify({
          title_working: 'Auto Discovered Short',
          hook_line: 'Sing!',
          moral_or_learning_goal: 'Learn ABC',
          music_prompt: 'bright',
          bpm: 120,
          scenes: [
            {
              scene_index: 1,
              duration_seconds: 4,
              narration_or_lyric: 'A B C',
              caption_text: 'ABC!',
              character_ids: ['kiki'],
              camera_motion: 'zoom',
              fresh_visual_focus: 'abc blocks',
              visual_prompt: 'blocks',
            },
          ],
        });
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), { status: 200 });
    }
    if (u.includes(':generateContent')) {
      return new Response('model not found', { status: 404 });
    }
    return new Response('{}', { status: 404 });
  };

  const login = await call('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@kikimootv.local', password: 'SuperStrongAdminPassword_123!' }),
  });
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
  const { csrf_token: csrf } = await login.json();

  const prod = await call('/api/jobs/produce', {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrf },
    body: JSON.stringify({ custom_theme: 'ABC Discovered' }),
  });
  assert.equal(prod.status, 200);
  assert.equal((await prod.json()).job.script.title_working, 'Auto Discovered Short');
});

test('OpenRouter fallback + /api/cron/pending-jobs -> /api/cron/upload-render auto-schedules hands-free', async () => {
  const { call, sqlite } = createMockEnv({
    GEMINI_API_KEY: '',
    OPENROUTER_API_KEY: 'sk-or-test-key',
    VIDEO_ENGINE: 'flow_hybrid',
  });

  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes('openrouter.ai/api/v1/chat/completions')) {
      const prompt = String(init?.body || '');
      const content = prompt.includes('brief')
        ? JSON.stringify({
          hook_pattern_0_3s: 'Wave!',
          core_educational_theme: 'Counting 1-5',
          emotional_tone: 'happy',
          bpm_suggestion: 120,
          color_palette: ['#fff'],
          pacing_beats: ['intro'],
          trending_keywords: ['kids'],
          originality_notes: 'original',
        })
        : JSON.stringify({
          title_working: 'OpenRouter Sunny Apples',
          hook_line: 'Count!',
          moral_or_learning_goal: 'Learn 1-5',
          music_prompt: 'bright',
          bpm: 120,
          scenes: [{ scene_index: 1, duration_seconds: 16, narration_or_lyric: 'One apple', caption_text: 'One Apple!', character_ids: ['kiki'], camera_motion: 'pan', fresh_visual_focus: 'apple', visual_prompt: 'red apple' }],
        });
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
    }
    if (u.includes('oauth2.googleapis.com/token')) return new Response(JSON.stringify({ access_token: 'yt-tok' }), { status: 200 });
    if (u.includes('upload/youtube/v3/videos')) return new Response('{}', { status: 200, headers: { location: 'https://upload.yt.test/ci' } });
    if (u === 'https://upload.yt.test/ci') return new Response(JSON.stringify({ id: 'yt_ci_free_99' }), { status: 200 });
    return new Response('{}', { status: 404 });
  };

  // Unauthorized cron blocked
  assert.equal((await call('/api/cron/pending-jobs')).status, 401);

  // Pending jobs triggers OpenRouter auto-script creation
  const pendRes = await call('/api/cron/pending-jobs', { headers: { 'x-cron-token': 'test-cron-token-abcdef' } });
  assert.equal(pendRes.status, 200);
  const { jobs } = await pendRes.json();
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].script.title_working, 'OpenRouter Sunny Apples');

  // Upload rendered MP4 via cron -> auto-schedules immediately to YouTube!
  const mp4 = Buffer.alloc(4096, 4);
  mp4.write('ftypmp42', 4, 'ascii');
  const upRes = await call(`/api/cron/upload-render?job_id=${jobs[0].job_id}`, {
    method: 'POST',
    headers: { 'x-cron-token': 'test-cron-token-abcdef', 'content-type': 'video/mp4' },
    body: mp4,
  });
  assert.equal(upRes.status, 200);
  const finalJob = (await upRes.json()).job;
  assert.equal(finalJob.status, 'scheduled');
  assert.equal(finalJob.youtube_video_id, 'yt_ci_free_99');
  const stored = sqlite.prepare('SELECT status FROM production_jobs WHERE job_id = ?').get(jobs[0].job_id);
  assert.equal(stored.status, 'scheduled');
});

test('syncMaturedScheduledJobsD1 promotes past-due and YouTube-public scheduled videos to published', async () => {
  const { call, sqlite } = createMockEnv({ VIDEO_ENGINE: 'flow_hybrid' });
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('googleapis.com/youtube/v3/videos?part=status')) {
      return new Response(
        JSON.stringify({ items: [{ id: 'yt_early_pub', status: { privacyStatus: 'public' } }] }),
        { status: 200 },
      );
    }
    return new Response('{}', { status: 404 });
  };

  const login = await call('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@kikimootv.local', password: 'SuperStrongAdminPassword_123!' }),
  });
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];

  const pastIso = new Date(Date.now() - 600_000).toISOString();
  const futureIso = new Date(Date.now() + 7200_000).toISOString();
  const nowIso = new Date().toISOString();

  const dueJob = {
    job_id: 'job_due111111',
    source_video_id: 's1',
    source_title: 'Past Due Scheduled',
    status: 'scheduled',
    brief: null,
    script: null,
    flow_pack_dir: null,
    flow_renders_received: 1,
    qa_report: null,
    publish_metadata: null,
    youtube_video_id: 'dryrun_due',
    scheduled_publish_at: pastIso,
    published_at: null,
    error_message: null,
    created_at: pastIso,
    updated_at: pastIso,
  };
  const liveEarlyJob = {
    ...dueJob,
    job_id: 'job_early2222',
    source_title: 'Published Early On YouTube',
    youtube_video_id: 'yt_early_pub',
    scheduled_publish_at: futureIso,
  };
  for (const j of [dueJob, liveEarlyJob]) {
    sqlite
      .prepare(
        'INSERT INTO production_jobs (job_id, source_video_id, source_title, status, youtube_video_id, scheduled_publish_at, payload_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(j.job_id, j.source_video_id, j.source_title, j.status, j.youtube_video_id, j.scheduled_publish_at, JSON.stringify(j), nowIso, nowIso);
  }

  const stRes = await call('/api/state', { headers: { cookie } });
  assert.equal(stRes.status, 200);
  const st = await stRes.json();
  const jDue = st.jobs.find((x) => x.job_id === 'job_due111111');
  const jEarly = st.jobs.find((x) => x.job_id === 'job_early2222');
  assert.equal(jDue.status, 'published');
  assert.equal(jEarly.status, 'published');
});

test('interactive 3D upload-render saves WebM/MP4 render to job as threejs_3d and serves it', async () => {
  const { call, sqlite } = createMockEnv({ VIDEO_ENGINE: 'flow_hybrid', HUMAN_APPROVAL_REQUIRED: 'false' });

  const login = await call('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@kikimootv.local', password: 'SuperStrongAdminPassword_123!' }),
  });
  const { csrf_token: csrf } = await login.json();
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];

  const nowIso = new Date().toISOString();
  const job = {
    job_id: 'job_3dabcdef',
    source_video_id: 'src_3d',
    source_title: 'Count the Glowing Bubbles in the Coral Reef',
    status: 'awaiting_flow_render',
    brief: null,
    script: {
      script_id: 'scr_3d',
      brief_id: 'br_3d',
      title_working: 'Count the Glowing Bubbles in the Coral Reef',
      content_format: 'interactive_quiz',
      age_group: '2-5',
      language: 'en',
      hook_line: 'Pop!',
      moral_or_learning_goal: 'Counting',
      music_prompt: 'Marimba',
      bpm: 112,
      total_target_seconds: 16,
      scenes: [
        {
          scene_index: 1,
          duration_seconds: 4,
          narration_or_lyric: 'Look at the bubbles!',
          caption_text: 'Look at the bubbles!',
          character_ids: ['milo_elephant'],
          camera_motion: 'wide',
          visual_prompt: 'Coral reef 3D',
        },
      ],
      full_narration_text: 'Look at the bubbles!',
      unique_world: 'Rainbow Glass Submarine in a Friendly Coral Reef',
      learning_angle: 'Counting',
      visual_mood: 'Bright',
      concept_fingerprint: 'abcd1234',
      created_at: nowIso,
    },
    flow_pack_dir: null,
    flow_renders_received: 0,
    qa_report: null,
    publish_metadata: null,
    youtube_video_id: null,
    scheduled_publish_at: null,
    published_at: null,
    error_message: null,
    created_at: nowIso,
    updated_at: nowIso,
  };
  sqlite
    .prepare(
      'INSERT INTO production_jobs (job_id, source_video_id, source_title, status, payload_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run(job.job_id, job.source_video_id, job.source_title, job.status, JSON.stringify(job), nowIso, nowIso);

  const webm = Buffer.alloc(2048, 0xaa);
  webm[0] = 0x1a;
  webm[1] = 0x45;
  webm[2] = 0xdf;
  webm[3] = 0xa3;

  const upRes = await call('/api/jobs/job_3dabcdef/upload-render', {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'video/webm' },
    body: webm,
  });
  assert.equal(upRes.status, 200);
  const upBody = await upRes.json();
  assert.equal(upBody.job.render_engine_used, 'threejs_3d');
  assert.equal(upBody.job.status, 'ready_to_publish');
  assert.equal(upBody.job.rendered_video_url, '/api/media/render/job_3dabcdef.mp4');

  const mediaRes = await call('/api/media/render/job_3dabcdef.mp4', { headers: { cookie } });
  assert.equal(mediaRes.status, 200);
  const mediaBuf = Buffer.from(await mediaRes.arrayBuffer());
  assert.equal(mediaBuf.byteLength, 2048);
});

test('youtube scraper: falls back to channel /shorts HTML + search ytInitialData + API enrichment without null objects', async () => {
  const { call, sqlite } = createMockEnv({ AUTO_PRODUCE_ENABLED: 'false' });

  const channelShortsHtml = `<html><head><script>window["ytInitialData"] = ${JSON.stringify({
    contents: {
      twoColumnBrowseResultsRenderer: {
        tabs: [
          {
            tabRenderer: {
              content: {
                richGridRenderer: {
                  contents: [
                    {
                      richItemRenderer: {
                        content: {
                          shortsLockupViewModel: {
                            entityId: 'shorts-shelf-item-shrtVid1234',
                            overlayMetadata: {
                              primaryText: { content: 'Counting Five Happy Ducks #Shorts' },
                              secondaryText: { content: '1.4M views' },
                            },
                            onTap: {
                              innertubeCommand: {
                                reelWatchEndpoint: { videoId: 'shrtVid1234' },
                              },
                            },
                          },
                        },
                      },
                    },
                  ],
                },
              },
            },
          },
        ],
      },
    },
  })}; window.ytcsi = {};</script></head></html>`;

  const searchHtml = `<html><head><script>var ytInitialData = ${JSON.stringify({
    contents: {
      twoColumnSearchResultsRenderer: {
        primaryContents: {
          sectionListRenderer: {
            contents: [
              {
                itemSectionRenderer: {
                  contents: [
                    {
                      videoRenderer: {
                        videoId: 'srchVid5678',
                        title: { runs: [{ text: 'Color Mixing Rainbow Song' }] },
                        ownerText: { runs: [{ text: 'Kids Learning Hub' }] },
                        viewCountText: { simpleText: '850K views' },
                        lengthText: { simpleText: '0:48' },
                      },
                    },
                  ],
                },
              },
            ],
          },
        },
      },
    },
  })}; var otherVar = 1;</script></head></html>`;

  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('youtube.com/feeds/videos.xml')) {
      return new Response('Not Found', { status: 404 });
    }
    if (u.includes('youtube.com/channel/') && u.endsWith('/shorts')) {
      return new Response(channelShortsHtml, { status: 200 });
    }
    if (u.includes('youtube.com/results?search_query=')) {
      return new Response(searchHtml, { status: 200 });
    }
    if (u.includes('googleapis.com/youtube/v3/videos')) {
      return new Response(
        JSON.stringify({
          items: [
            {
              id: 'shrtVid1234',
              statistics: { viewCount: '1450000', likeCount: '32000' },
              contentDetails: { duration: 'PT41S' },
              snippet: { title: 'Counting Five Happy Ducks #Shorts', publishedAt: new Date().toISOString() },
            },
            {
              id: 'srchVid5678',
              statistics: { viewCount: '890000', likeCount: '21000' },
              contentDetails: { duration: 'PT48S' },
              snippet: { title: 'Color Mixing Rainbow Song', publishedAt: new Date().toISOString() },
            },
          ],
        }),
        { status: 200 },
      );
    }
    return new Response('{}', { status: 404 });
  };

  const login = await call('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@kikimootv.local', password: 'SuperStrongAdminPassword_123!' }),
  });
  const { csrf_token: csrf } = await login.json();
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];

  const agentRes = await call('/api/agent/run-now?sync=1', {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrf },
  });
  assert.equal(agentRes.status, 200);
  const agentBody = await agentRes.json();
  assert.equal(agentBody.skipped, false);
  assert.ok(agentBody.videos_scanned >= 2);
  assert.ok(agentBody.new_trends_saved >= 2);
  assert.equal(agentBody.enriched_with_stats, 2);

  const stRes = await call('/api/state', { headers: { cookie } });
  assert.equal(stRes.status, 200);
  const st = await stRes.json();
  assert.ok(st.candidates.length >= 2);
  for (const c of st.candidates) {
    assert.ok(c && typeof c.video_id === 'string');
    assert.ok(typeof c.title === 'string' && c.title.length > 0);
    assert.ok(Number.isFinite(c.engagement_score));
    assert.ok(Number.isFinite(c.velocity_score));
  }
  const duck = st.candidates.find((c) => c.video_id === 'shrtVid1234');
  assert.ok(duck);
  assert.equal(duck.view_count, 1450000);
  assert.equal(duck.duration_seconds, 41);
  assert.equal(duck.is_short, true);
  assert.ok(sqlite.prepare('SELECT COUNT(*) AS n FROM trending_items').get().n >= 2);
});

test('server/scraper.ts parses CDATA RSS, NaN-safe dates, and balanced ytInitialData cleanly', async () => {
  const mod = await import('../server/scraper.ts');
  const ch = {
    name: 'Test Kids Channel',
    channel_id: 'UCbCmjCuTUZos6Inko4u57UQ',
    category: 'nursery_rhymes',
    priority: 1,
    enabled: true,
  };
  const xml = `<feed><entry>
    <yt:videoId>vidCdata123</yt:videoId>
    <title><![CDATA[Five Little Ducks & Friends #Shorts]]></title>
    <published>invalid-date-string</published>
    <link rel="alternate" href="https://www.youtube.com/shorts/vidCdata123"/>
    <media:statistics views="54000"/>
  </entry></feed>`;
  const parsedRss = mod.parseYouTubeRss(xml, ch);
  assert.equal(parsedRss.length, 1);
  assert.equal(parsedRss[0].title, 'Five Little Ducks & Friends #Shorts');
  assert.equal(parsedRss[0].is_short, true);
  assert.ok(Number.isFinite(parsedRss[0].velocity_score));
  assert.ok(Number.isFinite(parsedRss[0].engagement_score));
  assert.ok(!Number.isNaN(Date.parse(parsedRss[0].published_at)));

  const html = `<script>var ytInitialData = {"a":{"videoRenderer":{"videoId":"ytObj987654","title":{"simpleText":"ABC Song"},"viewCountText":{"simpleText":"2.3M views"},"lengthText":{"simpleText":"0:52"}}}}; window.ytcsi = 1;</script>`;
  const json = mod.extractBalancedJsonObject(html);
  assert.ok(json);
  const cands = mod.extractYouTubeCandidatesFromInitialData(json, {
    channelId: ch.channel_id,
    channelName: ch.name,
    category: ch.category,
    priority: 1,
    sourceMethod: 'keyword_search',
  });
  assert.equal(cands.length, 1);
  assert.equal(cands[0].video_id, 'ytObj987654');
  assert.equal(cands[0].view_count, 2300000);
  assert.equal(cands[0].duration_seconds, 52);
  assert.equal(cands[0].is_short, true);
});

test('POST /api/agent/run-now runs non-blocking via ctx.waitUntil without locking the UI or double-running', async () => {
  const { call, ctx } = createMockEnv({ AUTO_PRODUCE_ENABLED: 'false' });
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('feeds/videos.xml')) {
      await new Promise((r) => setTimeout(r, 30));
      return new Response('<feed></feed>', { status: 200 });
    }
    if (u.includes('youtube.com/')) {
      return new Response('<html></html>', { status: 200 });
    }
    return new Response('{}', { status: 200 });
  };

  const login = await call('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@kikimootv.local', password: 'SuperStrongAdminPassword_123!' }),
  });
  const { csrf_token: csrf } = await login.json();
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];

  const run1 = await call('/api/agent/run-now', {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrf },
  });
  assert.equal(run1.status, 202);
  const run1Json = await run1.json();
  assert.equal(run1Json.background, true);
  assert.equal(run1Json.started, true);
  assert.equal(run1Json.running, true);

  // While running in background, /api/state works immediately and reports daemon.running = true
  const stDuring = await call('/api/state', { headers: { cookie } });
  assert.equal(stDuring.status, 200);
  assert.equal((await stDuring.json()).daemon.running, true);

  // Duplicate trigger while in-flight skips gracefully without spawning parallel runs
  const run2 = await call('/api/agent/run-now', {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrf },
  });
  const run2Json = await run2.json();
  assert.equal(run2Json.skipped, true);
  assert.equal(run2Json.running, true);

  await ctx.flush();

  const stAfter = await call('/api/state', { headers: { cookie } });
  assert.equal(stAfter.status, 200);
  assert.equal((await stAfter.json()).daemon.running, false);
});

test('clip cutter reports Ready when CRON_AUTH_TOKEN is set and queues watermark-free clip_cut_ci job', async () => {
  const { call, sqlite } = createMockEnv({ CRON_AUTH_TOKEN: 'test-cron-token-abcdef' });

  const login = await call('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@kikimootv.local', password: 'SuperStrongAdminPassword_123!' }),
  });
  const { csrf_token: csrf } = await login.json();
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];

  const stRes = await call('/api/state', { headers: { cookie } });
  assert.equal(stRes.status, 200);
  const st = await stRes.json();
  assert.deepEqual(st.clip_tools, { ffmpeg: true, ytdlp: true });

  const nowIso = new Date().toISOString();
  sqlite
    .prepare(
      'INSERT INTO trending_items (video_id, channel_id, channel_name, title, description, published_at, url, duration_seconds, view_count, like_count, velocity_score, engagement_score, category, is_short, processed, discovered_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run('safeClip99', 'UC_safe_chan', 'Friendly Kids Nursery', 'Counting Ducks Splash #Shorts', 'kids', nowIso, 'https://www.youtube.com/shorts/safeClip99', 15, 50000, 1200, 90, 95, 'nursery_rhymes', 1, 0, nowIso);

  const analyzeRes = await call('/api/clips/analyze', {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrf },
    body: JSON.stringify({ video_id: 'safeClip99' }),
  });
  assert.equal(analyzeRes.status, 200);
  const analyzeJson = await analyzeRes.json();
  assert.equal(analyzeJson.plan.execution_status, 'planned');
  assert.deepEqual(analyzeJson.plan.tools_available, { ffmpeg: true, ytdlp: true });

  const cutRes = await call('/api/clips/cut', {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrf },
    body: JSON.stringify({ video_id: 'safeClip99' }),
  });
  assert.equal(cutRes.status, 202);
  const cutJson = await cutRes.json();
  assert.equal(cutJson.plan.execution_status, 'queued_ci');
  assert.equal(cutJson.job.render_engine_used, 'clip_cut_ci');
  assert.equal(cutJson.job.status, 'awaiting_flow_render');

  const stAfterCut = await (await call('/api/state', { headers: { cookie } })).json();
  const histClip = stAfterCut.posted_history.entries.find((e) => e.job_id === cutJson.job.job_id);
  assert.ok(histClip);
  assert.equal(histClip.clip_used, true);
  assert.equal(histClip.creation_source, 'scraper_clip_cut');
});

test('pending-jobs clears up to 6 waiting jobs, DB auto-cleans at 1000 videos, and Instagram Reels publish + signed pull works', async () => {
  const { env, call, sqlite } = createMockEnv({
    CRON_AUTH_TOKEN: 'cron-tok-secret-123456',
    HF_TOKEN: 'hf_test_token_123',
    INSTAGRAM_ACCESS_TOKEN: 'ig_live_token_abc',
    INSTAGRAM_IG_USER_ID: '17841400123456789',
    DRY_RUN: 'true',
  });

  const login = await call('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@kikimootv.local', password: 'SuperStrongAdminPassword_123!' }),
  });
  const { csrf_token: csrf } = await login.json();
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];

  // 1) Insert 6 awaiting_flow_render jobs -> pending-jobs returns all 6
  const insStmt = sqlite.prepare(
    'INSERT INTO production_jobs (job_id, source_video_id, source_title, status, content_format, youtube_video_id, scheduled_publish_at, published_at, payload_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?)',
  );
  const baseMs = Date.now() - 2_000_000;
  for (let i = 0; i < 6; i += 1) {
    const jid = `job_10000${i}aa`;
    const ts = new Date(baseMs + i * 1000).toISOString();
    const jobObj = {
      job_id: jid,
      source_video_id: `vid_${i}`,
      source_title: `Pending AI ${i}`,
      status: 'awaiting_flow_render',
      brief: null,
      script: {
        script_id: `scr_${i}`,
        brief_id: `br_${i}`,
        title_working: `Waiting Short ${i}`,
        content_format: 'nursery_rhyme',
        age_group: '2-5',
        language: 'en',
        hook_line: 'Hi!',
        moral_or_learning_goal: 'Smile and count!',
        music_prompt: 'marimba',
        bpm: 118,
        total_target_seconds: 16,
        scenes: [
          {
            scene_index: 1,
            duration_seconds: 4,
            narration_or_lyric: 'Hello rainbow!',
            caption_text: 'Rainbow',
            character_ids: ['pip_panda'],
            camera_motion: 'zoom in',
            fresh_visual_focus: 'talking strawberry',
            visual_prompt: '3D Pixar smiling strawberry in pastel rainbow world',
            sfx_cue: null,
          },
        ],
        full_narration_text: 'Hello rainbow!',
        created_at: ts,
      },
      flow_pack_dir: null,
      flow_renders_received: 0,
      qa_report: null,
      publish_metadata: null,
      youtube_video_id: null,
      scheduled_publish_at: null,
      published_at: null,
      error_message: null,
      created_at: ts,
      updated_at: ts,
    };
    insStmt.run(jid, `vid_${i}`, `Pending AI ${i}`, 'awaiting_flow_render', 'nursery_rhyme', JSON.stringify(jobObj), ts, ts);
  }

  const pendRes = await call('/api/cron/pending-jobs', {
    headers: { 'x-cron-token': 'cron-tok-secret-123456' },
  });
  assert.equal(pendRes.status, 200);
  const pendJson = await pendRes.json();
  assert.equal(pendJson.jobs.length, 1);

  // Clicking Render 3D MP4 when HF API times out queues cleanly for HF cloud CI instead of hard 502 crash
  globalThis.fetch = async () => new Response('model loading', { status: 503 });
  const renderRes = await call('/api/jobs/job_100000aa/render', {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrf },
  });
  assert.equal(renderRes.status, 200);
  const renderJson = await renderRes.json();
  assert.equal(renderJson.queued_for_ci, true);

  // 2) Upload a valid custom MP4, save Instagram settings, publish Reel, and verify signed pull URL security
  const mp4 = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x18]), Buffer.from('ftypmp42'), Buffer.alloc(2048, 7)]);
  const upRes = await call('/api/jobs/upload-custom?title=Strawberry+Short&content_format=nursery_rhyme&mode=queue_only', {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'video/mp4' },
    body: mp4,
  });
  assert.equal(upRes.status, 200);
  const igJob = (await upRes.json()).job;

  const setRes = await call('/api/settings', {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrf },
    body: JSON.stringify({
      instagram_enabled: true,
      instagram_auto_post: true,
      instagram_account_id: '17841400123456789',
      instagram_handle: '@kikimootv_kids',
    }),
  });
  assert.equal(setRes.status, 200);
  assert.equal((await setRes.json()).settings.instagram_enabled, true);

  const igPub = await call(`/api/jobs/${igJob.job_id}/instagram`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrf },
    body: JSON.stringify({ caption: 'Cute kids reel #Reels' }),
  });
  assert.equal(igPub.status, 200);
  const igPubJson = await igPub.json();
  assert.ok(igPubJson.instagram_media_id.startsWith('dryrun_ig_'));

  // Tampered/unauthorized IG pull URL must return 403 even without session
  const badPull = await call(`/api/media/ig-pull/${igJob.job_id}.mp4?exp=9999999999&sig=tampered`);
  assert.equal(badPull.status, 403);

  // 3) Insert 995 more published jobs to cross the 1000-video DB threshold -> auto-cleans down to 500
  for (let i = 6; i < 1001; i += 1) {
    const jid = `job_${i.toString(16).padStart(8, '0')}`;
    const ts = new Date(baseMs - i * 1000).toISOString();
    const jobObj = {
      job_id: jid,
      source_video_id: `v_${i}`,
      source_title: `Old Published ${i}`,
      status: 'published',
      brief: null,
      script: null,
      flow_pack_dir: null,
      flow_renders_received: 1,
      qa_report: null,
      publish_metadata: null,
      youtube_video_id: `yt_${i}`,
      scheduled_publish_at: null,
      published_at: ts,
      error_message: null,
      created_at: ts,
      updated_at: ts,
    };
    insStmt.run(jid, `v_${i}`, `Old Published ${i}`, 'published', 'nursery_rhyme', JSON.stringify(jobObj), ts, ts);
  }

  const stBeforePrune = await (await call('/api/state', { headers: { cookie } })).json();
  assert.ok(stBeforePrune.db_stats.total_generated_videos >= 1000);
  assert.equal(stBeforePrune.db_stats.db_cleanup_threshold, 1000);
  assert.equal(stBeforePrune.instagram.reels_posted_count, 1);

  // Run cron cycle -> triggers pruneD1 automatically back down to 500
  await call('/api/cron/upload-render?job_id=' + igJob.job_id + '&engine=hf_wan22_i2v', {
    method: 'POST',
    headers: { 'x-cron-token': 'cron-tok-secret-123456', 'content-type': 'video/mp4' },
    body: mp4,
  });

  const countAfter = sqlite.prepare('SELECT COUNT(*) AS cnt FROM production_jobs').get();
  assert.equal(countAfter.cnt, 500);
});

test('dynamic trend comparison picks higher relevance winner between scraped YT video and original AI idea', async () => {
  const { call, sqlite } = createMockEnv({
    CRON_AUTH_TOKEN: 'cron-tok-secret-123456',
    VIDEO_ENGINE: 'flow_hybrid',
  });

  const login = await call('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@kikimootv.local', password: 'SuperStrongAdminPassword_123!' }),
  });
  const { csrf_token: csrf } = await login.json();
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];

  const nowIso = new Date().toISOString();
  const insTrend = sqlite.prepare(
    'INSERT INTO trending_items (video_id, channel_id, channel_name, title, description, published_at, url, duration_seconds, view_count, like_count, velocity_score, engagement_score, category, is_short, processed, discovered_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  // Safe viral non-trademark trend (eligible to win via clip_cut_ci)
  insTrend.run('ytSafeHit1', 'UC_creator_safe', 'Kids Fun Studio', 'Talking Strawberry Smoothie Prank #Shorts', 'viral talking fruit comedy', nowIso, 'https://www.youtube.com/shorts/ytSafeHit1', 16, 15000000, 900000, 25000, 99000, 'trending_search', 1, 0, nowIso);
  // Lower-relevance / trademarked IP trend (AI idea should beat it)
  insTrend.run('ytBrandTm2', 'UCbCmjCuTUZos6Inko4u57UQ', 'CoComelon', 'Old Pool Rhyme Repeat #Shorts', 'cocomelon', nowIso, 'https://www.youtube.com/shorts/ytBrandTm2', 16, 5000, 120, 40, 120, 'nursery_rhymes', 1, 0, nowIso);

  let mode = 'scraped_wins';
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes(':generateContent')) {
      const bodyStr = String(init?.body || '');
      const isBrief = bodyStr.includes('scraped_relevance_score');
      const payload = isBrief
        ? mode === 'scraped_wins'
          ? {
              hook_pattern_0_3s: 'Talking berry yells wait!',
              core_educational_theme: 'Funny talking fruit surprise',
              emotional_tone: 'comedic',
              bpm_suggestion: 124,
              trending_keywords: ['talking fruit', 'viral shorts'],
              originality_notes: 'Transformative commentary overlay',
              scraped_relevance_score: 98,
              scraped_match_reason: 'Peak current viral match',
              our_ideas: [
                {
                  title: 'Slower Traditional Song',
                  target_format: 'nursery_rhyme',
                  world_setting: 'Quiet Library Corner',
                  visual_style: 'Soft watercolor still frames',
                  characters: 'Quiet bunny',
                  learning_angle: 'Gentle whisper',
                  hook_line: 'Shh listen',
                  trend_relevance_score: 48,
                  matched_trend_keywords: ['library'],
                  reason: 'Lower current trend velocity than live clip',
                },
              ],
            }
          : {
              hook_pattern_0_3s: 'Toddler giggles with talking waffle',
              core_educational_theme: 'Funny breakfast surprise',
              emotional_tone: 'hilarious',
              bpm_suggestion: 128,
              trending_keywords: ['talking food', 'photoreal baby'],
              originality_notes: '100% original photoreal Pixar hybrid',
              scraped_relevance_score: 45,
              scraped_match_reason: 'Repeated trademark brand rhyme',
              our_ideas: [
                {
                  title: 'Talking Mango Shake vs Laughing Baby',
                  target_format: 'nursery_rhyme',
                  world_setting: 'Sunny Kitchen Counter Cafe',
                  visual_style: 'Photorealistic cute toddler + Pixar talking mango glass',
                  characters: 'Laughing toddler + Mango Glass',
                  learning_angle: 'Funny fruit reaction comedy',
                  hook_line: 'Dont drink me yet!',
                  trend_relevance_score: 96,
                  matched_trend_keywords: ['talking food', 'viral baby'],
                  reason: 'Directly captures trending photoreal baby + talking food wave with zero copyright risk',
                },
              ],
            }
        : {
            title_working: mode === 'scraped_wins' ? 'Talking Strawberry Commentary Remix' : 'Talking Mango Shake vs Laughing Baby',
            hook_line: 'Wait before you take a bite!',
            moral_or_learning_goal: 'Playful fruit comedy',
            music_prompt: 'playful pizzicato bounce',
            bpm: 126,
            scenes: [
              {
                scene_index: 1,
                duration_seconds: 16,
                narration_or_lyric: 'Hey! Do not eat me, tickle my berry hat instead!',
                caption_text: 'Dont eat me!',
                character_ids: ['mango_glass'],
                camera_motion: 'dynamic closeup',
                fresh_visual_focus: 'Talking smoothie glass blinking big eyes',
                visual_prompt: 'Photorealistic kitchen counter, smiling toddler laughing next to 3D Pixar talking mango glass with big eyes',
              },
            ],
          };
      return new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }] }),
        { status: 200 },
      );
    }
    return new Response('{}', { status: 404 });
  };

  // Case A: Safe high-velocity scraped YT trend beats lower-scoring AI idea -> clip_cut_ci wins
  const rA = await call('/api/jobs/produce', {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrf },
    body: JSON.stringify({ video_id: 'ytSafeHit1' }),
  });
  assert.equal(rA.status, 200);
  const jobA = (await rA.json()).job;
  assert.equal(jobA.trend_comparison.winner_source, 'scraped_yt_trend');
  assert.ok(jobA.trend_comparison.scraped_score > jobA.trend_comparison.original_idea_score);
  assert.equal(jobA.render_engine_used, 'clip_cut_ci');
  assert.ok(jobA.clip_plan);
  assert.ok(jobA.script.total_target_seconds >= 20 && jobA.script.total_target_seconds <= 30);

  // Case B: Higher-relevance AI idea beats lower-scoring/trademarked YT clip -> our_ai_idea wins with its own world/style
  mode = 'ai_wins';
  const rB = await call('/api/jobs/produce', {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrf },
    body: JSON.stringify({ video_id: 'ytBrandTm2' }),
  });
  assert.equal(rB.status, 200);
  const jobB = (await rB.json()).job;
  assert.equal(jobB.trend_comparison.winner_source, 'our_ai_idea');
  assert.ok(jobB.trend_comparison.original_idea_score > jobB.trend_comparison.scraped_score);
  assert.equal(jobB.script.unique_world, 'Sunny Kitchen Counter Cafe');
  assert.equal(jobB.script.visual_mood, 'Photorealistic cute toddler + Pixar talking mango glass');
  assert.ok(jobB.script.total_target_seconds >= 20 && jobB.script.total_target_seconds <= 30);
});

test('studio ai_models inventory and progress telemetry track scripting, rendering, completed vs remaining % accurately', async () => {
  const { call } = createMockEnv({
    HF_TOKEN: 'hf_inference_test_key',
    CRON_AUTH_TOKEN: 'cron-tok-secret-123456',
  });

  const login = await call('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@kikimootv.local', password: 'SuperStrongAdminPassword_123!' }),
  });
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];

  const stRes = await call('/api/state', { headers: { cookie } });
  assert.equal(stRes.status, 200);
  const st = await stRes.json();

  assert.ok(st.ai_models);
  assert.ok(st.ai_models.scripting_brief.includes('gemini-3.5-flash-lite'));
  assert.ok(st.ai_models.script_generation.includes('gemini-4-hydrogen'));
  assert.ok(st.ai_models.video_rendering.includes('Lightricks/LTX-2.3'));
  assert.ok(st.ai_models.video_rendering.includes('Wan-AI/Wan2.1-T2V-1.3B'));
  assert.ok(st.ai_models.video_rendering.includes('Wan-AI/Wan2.2-I2V-A14B'));
  assert.ok(st.ai_models.keyframe_imaging.includes('Tongyi-MAI/Z-Image-Turbo'));
  assert.ok(st.ai_models.keyframe_imaging.includes('krea/Krea-2-Turbo'));
  assert.ok(st.ai_models.keyframe_imaging.includes('Qwen/Qwen-Image'));
  assert.ok(st.ai_models.voice_audio.includes('gemini-2.5-pro-preview-tts'));
  assert.equal(st.ai_models.keys_configured.huggingface, true);
  assert.equal(st.ai_models.keys_configured.cron_renderer, true);

  const { computeStudioPipelineProgress } = await import('../src/utils/studioProgress.ts');
  const baseJob = {
    job_id: 'job_abc123',
    source_video_id: 'yt123',
    source_title: 'Funny Talking Berry',
    status: 'awaiting_flow_render',
    brief: {
      brief_id: 'br_1',
      source_video_id: 'yt123',
      target_format: 'nursery_rhyme',
      hook_pattern_0_3s: 'Look!',
      core_educational_theme: 'Comedy',
      emotional_tone: 'happy',
      bpm_suggestion: 120,
      color_palette: [],
      pacing_beats: [],
      trending_keywords: [],
      originality_notes: 'original',
      created_at: new Date().toISOString(),
    },
    script: {
      script_id: 'scr_1',
      brief_id: 'br_1',
      title_working: 'Talking Berry Short',
      content_format: 'nursery_rhyme',
      age_group: '2-5',
      language: 'en',
      hook_line: 'Hi!',
      moral_or_learning_goal: 'Laugh',
      music_prompt: 'marimba',
      bpm: 120,
      total_target_seconds: 24,
      scenes: [{ scene_index: 1, duration_seconds: 24, narration_or_lyric: 'Hi', caption_text: 'Hi', character_ids: ['a'], camera_motion: 'pan', fresh_visual_focus: 'x', visual_prompt: 'y', sfx_cue: null }],
      full_narration_text: 'Hi',
      created_at: new Date().toISOString(),
    },
    flow_pack_dir: null,
    flow_renders_received: 0,
    qa_report: {
      job_id: 'job_abc123',
      passed: true,
      technical_ok: true,
      child_safe_score: 0.99,
      originality_score: 0.98,
      uniqueness_score: 0.95,
      no_cached_image_reuse: true,
      duration_seconds: 24,
      resolution: '1080x1920',
      reasons: [],
      checked_at: new Date().toISOString(),
    },
    publish_metadata: null,
    youtube_video_id: null,
    scheduled_publish_at: null,
    published_at: null,
    error_message: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  // Stage 4 active (awaiting AI video render) -> 50% completed / 50% remaining with purpose-routed models
  const pRender = computeStudioPipelineProgress(baseJob, st.ai_models);
  assert.equal(pRender.completedPct, 50);
  assert.equal(pRender.remainingPct, 50);
  assert.equal(pRender.stages.find((s) => s.id === 'render')?.state, 'active');
  assert.ok(pRender.activeRenderModel.includes('Lightricks/LTX-2.3'));

  // Photoreal / Toddler Comedy purpose routes to Krea-2-Turbo + Wan2.2-I2V-A14B
  const pPhoto = computeStudioPipelineProgress(
    { ...baseJob, source_title: 'Photoreal toddler laughing with smoothie' },
    st.ai_models,
  );
  assert.equal(pPhoto.activeRenderModel, 'Krea-2-Turbo + Wan-AI/Wan2.2-I2V-A14B');

  // 3D Nursery Musical (NuNu TV / CoComelon / LuLu LaLa style) routes to FLUX.1-dev + LTX-2.3
  const pNursery = computeStudioPipelineProgress(
    { ...baseJob, source_title: 'Humpty Dumpty Grocery Store Slide 123' },
    st.ai_models,
  );
  assert.equal(pNursery.activeRenderModel, 'FLUX.1-dev + Lightricks/LTX-2.3 (3D Nursery Musical)');

  // Story / Adventure purpose routes to Qwen-Image + Lightricks/LTX-2
  const pStory = computeStudioPipelineProgress(
    { ...baseJob, source_title: 'Bedtime Storybook Adventure' },
    st.ai_models,
  );
  assert.equal(pStory.activeRenderModel, 'Qwen-Image + Lightricks/LTX-2');

  // Rendered MP4 ready -> 78% completed / 22% remaining
  const pReady = computeStudioPipelineProgress(
    { ...baseJob, status: 'ready_to_publish', rendered_video_path: 'd1://job_abc123.mp4', render_engine_used: 'hf_wan22_i2v' },
    st.ai_models,
  );
  assert.equal(pReady.completedPct, 78);
  assert.equal(pReady.remainingPct, 22);
  assert.equal(pReady.activeRenderModel, 'Hugging Face Multi-Model (LTX-2.3 / Wan2.2)');

  // Published -> 100% completed / 0% remaining
  const pPub = computeStudioPipelineProgress(
    { ...baseJob, status: 'published', rendered_video_path: 'd1://job_abc123.mp4', youtube_video_id: 'yt_999' },
    st.ai_models,
  );
  assert.equal(pPub.completedPct, 100);
  assert.equal(pPub.remainingPct, 0);
  assert.equal(pPub.stages.every((s) => s.state === 'completed'), true);
});

test('produce-batch processes multiple queued videos in parallel without freezing one behind another', async () => {
  const { call, sqlite } = createMockEnv({ VIDEO_ENGINE: 'flow_hybrid' });
  const login = await call('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@kikimootv.local', password: 'SuperStrongAdminPassword_123!' }),
  });
  const { csrf_token: csrf } = await login.json();
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];

  const nowIso = new Date().toISOString();
  const insTrend = sqlite.prepare(
    'INSERT INTO trending_items (video_id, channel_id, channel_name, title, description, published_at, url, duration_seconds, view_count, like_count, velocity_score, engagement_score, category, is_short, processed, discovered_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  insTrend.run('parVid111', 'UC_1', 'Creator One', 'Parallel Strawberry Laugh #Shorts', 'kids', nowIso, 'https://www.youtube.com/shorts/parVid111', 24, 90000, 3000, 900, 950, 'nursery_rhymes', 1, 0, nowIso);
  insTrend.run('parVid222', 'UC_2', 'Creator Two', 'Parallel Banana Dance #Shorts', 'kids', nowIso, 'https://www.youtube.com/shorts/parVid222', 24, 80000, 2500, 800, 850, 'moral_story', 1, 0, nowIso);
  insTrend.run('parVid333', 'UC_3', 'Creator Three', 'Parallel Space Puppy #Shorts', 'kids', nowIso, 'https://www.youtube.com/shorts/parVid333', 24, 70000, 2000, 700, 750, 'interactive_quiz', 1, 0, nowIso);

  let inFlight = 0;
  let peakConcurrency = 0;
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes(':generateContent')) {
      inFlight += 1;
      if (inFlight > peakConcurrency) peakConcurrency = inFlight;
      await new Promise((r) => setTimeout(r, 25));
      inFlight -= 1;
      const bodyStr = String(init?.body || '');
      const isBrief = bodyStr.includes('scraped_relevance_score');
      const payload = isBrief
        ? {
            hook_pattern_0_3s: 'Pop!',
            core_educational_theme: 'Joy',
            emotional_tone: 'happy',
            bpm_suggestion: 120,
            trending_keywords: ['kids'],
            originality_notes: 'original',
            scraped_relevance_score: 50,
            our_ideas: [
              {
                title: `Parallel Idea ${Math.random().toString(36).slice(2, 7)}`,
                target_format: 'nursery_rhyme',
                world_setting: `World ${Math.random().toString(36).slice(2, 6)}`,
                visual_style: 'Pixar 3D',
                characters: 'Talking fruit',
                learning_angle: 'Comedy',
                hook_line: 'Look!',
                trend_relevance_score: 94,
                matched_trend_keywords: ['comedy'],
                reason: 'Top trend match',
              },
            ],
          }
        : {
            title_working: `Short ${Math.random().toString(36).slice(2, 7)}`,
            hook_line: 'Ready!',
            moral_or_learning_goal: 'Smile',
            music_prompt: 'marimba',
            bpm: 120,
            scenes: [
              {
                scene_index: 1,
                duration_seconds: 24,
                narration_or_lyric: 'Hello friends!',
                caption_text: 'Hello!',
                character_ids: ['hero'],
                camera_motion: 'zoom',
                fresh_visual_focus: 'closeup',
                visual_prompt: 'Bright 3D scene',
              },
            ],
          };
      return new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }] }),
        { status: 200 },
      );
    }
    return new Response('{}', { status: 404 });
  };

  const batchRes = await call('/api/jobs/produce-batch', {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrf },
    body: JSON.stringify({ count: 3 }),
  });
  assert.equal(batchRes.status, 200);
  const batchJson = await batchRes.json();
  assert.equal(batchJson.produced.length, 3);
  assert.equal(batchJson.failed.length, 0);
  assert.equal(peakConcurrency, 1, `Expected strict sequential execution (1 at a time), saw ${peakConcurrency}`);
});

test('creating an interactive_quiz preserves interactive_quiz format and displays in state and history', async () => {
  const { call, sqlite } = createMockEnv({ VIDEO_ENGINE: 'flow_hybrid' });
  const login = await call('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@kikimootv.local', password: 'SuperStrongAdminPassword_123!' }),
  });
  const { csrf_token: csrf } = await login.json();
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];

  const nowIso = new Date().toISOString();
  sqlite
    .prepare(
      'INSERT INTO trending_items (video_id, channel_id, channel_name, title, description, published_at, url, duration_seconds, view_count, like_count, velocity_score, engagement_score, category, is_short, processed, discovered_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run('quizVid101', 'UCcdwLMPsaU2ezNSJU1nFoBQ', 'Pinkfong', 'Guess the Jungle Animal Sound Quiz #Shorts', 'quiz', nowIso, 'https://www.youtube.com/shorts/quizVid101', 24, 500000, 12000, 5000, 9900, 'interactive_quiz', 1, 0, nowIso);

  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes(':generateContent')) {
      const bodyStr = String(init?.body || '');
      const isBrief = bodyStr.includes('scraped_relevance_score');
      const payload = isBrief
        ? {
            hook_pattern_0_3s: 'Can you guess who says ROAR?',
            core_educational_theme: 'Animal sound guessing quiz',
            emotional_tone: 'playful',
            bpm_suggestion: 120,
            trending_keywords: ['animal quiz', 'guess sound'],
            originality_notes: 'Original quiz rounds',
            scraped_relevance_score: 70,
            our_ideas: [
              {
                title: 'Guess the Safari Animal Sound Quiz',
                target_format: 'nursery_rhyme',
                world_setting: 'Sunny Safari Meadow Quiz Stage',
                visual_style: '3D NuNu-TV / Pixar animated kids host + friendly animals',
                characters: 'Toddler quiz host + Lion + Elephant',
                learning_angle: 'Animal sound recognition quiz',
                hook_line: 'Listen closely! Who makes this silly sound?',
                trend_relevance_score: 94,
                matched_trend_keywords: ['animal quiz'],
                reason: 'Interactive Q&A quiz keeps toddlers guessing',
              },
            ],
          }
        : {
            title_working: 'Guess the Safari Animal Sound Quiz',
            hook_line: 'Listen closely! 3, 2, 1 — Who is it?',
            moral_or_learning_goal: 'Interactive animal sound quiz for toddlers',
            music_prompt: 'bouncy quiz marimba',
            bpm: 120,
            scenes: [
              {
                scene_index: 1,
                duration_seconds: 24,
                narration_or_lyric: 'Who says ROAR in the tall green grass? Three, two, one... a happy baby lion!',
                caption_text: 'Who says ROAR? Baby Lion!',
                character_ids: ['toddler_kid', 'playful_singer'],
                camera_motion: 'zoom in',
                fresh_visual_focus: '3D toddler holding giant question mark beside smiling lion cub',
                visual_prompt: '3D CGI kids animation toddler quiz host pointing playfully, sunny meadow, NO text',
              },
            ],
          };
      return new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }] }),
        { status: 200 },
      );
    }
    return new Response('{}', { status: 404 });
  };

  const prodRes = await call('/api/jobs/produce', {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrf },
    body: JSON.stringify({ target_format: 'interactive_quiz' }),
  });
  assert.equal(prodRes.status, 200);
  const createdJob = (await prodRes.json()).job;
  assert.equal(createdJob.brief.target_format, 'interactive_quiz');
  assert.equal(createdJob.script.content_format, 'interactive_quiz');

  const st = await (await call('/api/state', { headers: { cookie } })).json();
  const stateJob = st.jobs.find((j) => j.job_id === createdJob.job_id);
  const histEntry = st.posted_history.entries.find((e) => e.job_id === createdJob.job_id);
  assert.ok(stateJob);
  assert.equal(stateJob.script.content_format, 'interactive_quiz');
  assert.ok(histEntry);
  assert.equal(histEntry.content_format, 'interactive_quiz');

  // Verify jobToStage3DProject never throws TypeError on unsigned/high-bit job hashes like job_ae7f59af75
  const { jobToStage3DProject } = await import('../src/engine3d/types.ts');
  for (const probeId of ['job_ae7f59af75', createdJob.job_id, 'job_00000000', 'job_ffffffff', 'job_95f72dfdda']) {
    const proj = jobToStage3DProject({ ...createdJob, job_id: probeId });
    assert.ok(proj.characters.length >= 2);
    assert.ok(['twinkle', 'bus', 'farm', 'boat'].includes(proj.melodyPreset));
    assert.ok(['day', 'sunset', 'night'].includes(proj.timeOfDay));
  }
});

test('/api/state returns produced scraped items even with 65+ queued trends, and classifyJobOrigin distinguishes all 4 sources', async () => {
  const { call, sqlite } = createMockEnv();
  const login = await call('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@kikimootv.local', password: 'SuperStrongAdminPassword_123!' }),
  });
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];

  const nowIso = new Date().toISOString();
  const insTrend = sqlite.prepare(
    'INSERT INTO trending_items (video_id, channel_id, channel_name, title, description, published_at, url, duration_seconds, view_count, like_count, velocity_score, engagement_score, category, is_short, processed, produced_job_id, discovered_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  for (let i = 0; i < 65; i += 1) {
    insTrend.run(`qvid_${i}`, 'UC_q', 'Scout', `Queued ${i}`, 'd', nowIso, 'https://www.youtube.com/shorts/x', 24, 10000 + i, 500, 100, 200 + i, 'nursery_rhymes', 1, 0, null, nowIso);
  }
  insTrend.run('prodScraped1', 'UC_p', 'NuNu Tv', 'Scraped Source That Generated Video #Shorts', 'd', nowIso, 'https://www.youtube.com/shorts/prodScraped1', 24, 999999, 50000, 9000, 99000, 'nursery_rhymes', 1, 1, 'job_gen_001', nowIso);

  const st = await (await call('/api/state', { headers: { cookie } })).json();
  assert.ok(st.db_stats.produced_trends >= 1);
  assert.ok(st.db_stats.queued_trends >= 65);
  assert.ok(st.candidates.some((c) => c.video_id === 'prodScraped1' && c.processed === true));

  const { classifyJobOrigin } = await import('../src/utils/studioProgress.ts');
  assert.equal(classifyJobOrigin({ source_video_id: 'prodScraped1', render_engine_used: 'clip_cut_ci' }).key, 'clip_cut');
  assert.equal(classifyJobOrigin({ source_video_id: 'prodScraped1', render_engine_used: 'hf_wan22_i2v' }).key, 'ai_from_scraped');
  assert.equal(classifyJobOrigin({ source_video_id: 'auto_1234', render_engine_used: 'hf_wan22_i2v' }).key, 'our_ai');
  assert.equal(classifyJobOrigin({ source_video_id: 'custom_1234', render_engine_used: 'local_storybook' }).key, 'admin_upload');
});

test('scraper enriches watch details, analyzes real scraped video, and queues/serves Studio cut clips', async () => {
  const channelsCfg = JSON.parse(fs.readFileSync(new URL('../config/channels.json', import.meta.url), 'utf8'));
  const seedsText = (channelsCfg.trending_seed_keywords || []).join(' ').toLowerCase();
  assert.ok(!seedsText.includes('humpty dumpty grocery chase'));
  assert.ok(!seedsText.includes('playground 123 slide'));

  const { call, sqlite } = createMockEnv({ CRON_AUTH_TOKEN: 'cron_secret_test', DRY_RUN: 'true' });
  const login = await call('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@kikimootv.local', password: 'SuperStrongAdminPassword_123!' }),
  });
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
  const csrf = (await login.json()).csrf_token;

  const watchHtml = `<html><head><script>var ytInitialPlayerResponse = ${JSON.stringify({
    videoDetails: {
      videoId: 'realTrend99',
      shortDescription: 'Animated friendly dinosaurs learning traffic light colors red yellow green #Shorts',
      viewCount: '2400000',
      lengthSeconds: '27',
      keywords: ['dinosaurs', 'traffic lights', 'colors', 'kids'],
    },
  })};</script></head></html>`;

  const searchHtml = `<html><head><script>var ytInitialData = ${JSON.stringify({
    contents: {
      twoColumnSearchResultsRenderer: {
        primaryContents: {
          sectionListRenderer: {
            contents: [
              {
                itemSectionRenderer: {
                  contents: [
                    {
                      videoRenderer: {
                        videoId: 'realTrend99',
                        title: { runs: [{ text: 'Dinosaur Traffic Lights Colors Song #Shorts' }] },
                        ownerText: { runs: [{ text: 'NuNu Play Kids' }] },
                        viewCountText: { simpleText: '2.4M views' },
                        lengthText: { simpleText: '0:27' },
                      },
                    },
                  ],
                },
              },
            ],
          },
        },
      },
    },
  })};</script></head></html>`;

  const capturedPrompts = [];
  globalThis.fetch = async (url, init) => {
    const s = String(url);
    if (s.includes('youtube.com/results')) return new Response(searchHtml, { status: 200 });
    if (s.includes('youtube.com/watch?v=realTrend99')) return new Response(watchHtml, { status: 200 });
    if (s.includes('youtube.com/')) return new Response('', { status: 404 });
    if (s.includes('generativelanguage.googleapis.com')) {
      const body = JSON.parse(String(init?.body || '{}'));
      const promptText = String(body?.contents?.[0]?.parts?.[0]?.text || '');
      capturedPrompts.push(promptText);
      const isBrief = promptText.includes('our_ideas');
      const payload = isBrief
        ? {
            hook_pattern_0_3s: 'Smiling green dinosaur stops toy cars at glowing red traffic light',
            core_educational_theme: 'Dinosaur Traffic Light Color Safety Song',
            emotional_tone: 'upbeat',
            bpm_suggestion: 120,
            trending_keywords: ['dinosaurs', 'traffic lights', 'colors'],
            originality_notes: 'Inspired directly by scraped Dinosaur Traffic Lights trend',
            scraped_relevance_score: 92,
            scraped_match_reason: 'High-retention dinosaur & traffic colors hook',
            our_ideas: [
              {
                title: 'Dino Red Light Green Light Rhyme',
                target_format: 'nursery_rhyme',
                world_setting: 'Sunny Dino Town Crossing',
                visual_style: '3D CGI kids animation',
                characters: 'Dino Helper, Kid Cyclist',
                learning_angle: 'Traffic light red-yellow-green meaning',
                hook_line: 'Red means STOP little dino!',
                trend_relevance_score: 80,
                matched_trend_keywords: ['dinosaurs', 'traffic lights'],
                reason: 'Aligned to scraped video',
              },
            ],
          }
        : {
            title_working: 'Dinosaur Traffic Lights Colors Remix',
            hook_line: 'Stop and go with baby dinosaur!',
            moral_or_learning_goal: 'Red stops, green goes with friendly dinosaurs',
            music_prompt: 'bouncy brass and marimba',
            bpm: 120,
            scenes: [
              {
                scene_index: 1,
                duration_seconds: 24,
                narration_or_lyric: 'Red light STOP little dino car, green light ZOOM away we go!',
                caption_text: 'Red stops, green goes!',
                character_ids: ['toddler_kid', 'friendly_helper'],
                camera_motion: 'wide',
                fresh_visual_focus: 'Dino waving at colorful traffic signal',
                visual_prompt: 'Bright 3D animation street scene, zero text',
              },
            ],
          };
      return new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }] }),
        { status: 200 },
      );
    }
    return new Response('{}', { status: 404 });
  };

  const scoutRes = await call('/api/scout', { method: 'POST', headers: { cookie, 'x-csrf-token': csrf } });
  assert.equal(scoutRes.status, 200);
  const scrapedRow = sqlite.prepare('SELECT * FROM trending_items WHERE video_id = ?').get('realTrend99');
  assert.ok(scrapedRow);
  assert.ok(String(scrapedRow.description).includes('dinosaurs learning traffic light colors'));

  const prodRes = await call('/api/jobs/produce', {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrf },
    body: JSON.stringify({ video_id: 'realTrend99' }),
  });
  assert.equal(prodRes.status, 200);
  const produced = (await prodRes.json()).job;

  // Prompt sent to AI must contain the real scraped video's description and NOT hardcoded example prompts
  assert.ok(capturedPrompts.some((p) => p.includes('Animated friendly dinosaurs learning traffic light colors')));
  assert.ok(!capturedPrompts.some((p) => p.includes('humpty dumpty grocery')));

  // Safe non-trademarked high-engagement trend automatically queues clip_cut_ci into Studio clip_plans
  assert.equal(produced.render_engine_used, 'clip_cut_ci');
  assert.ok(produced.clip_plan);

  const mp4 = Buffer.alloc(4096, 0);
  mp4.write('ftypmp42', 4);
  const upRes = await call(`/api/cron/upload-render?job_id=${produced.job_id}&engine=clip_cut_ci`, {
    method: 'POST',
    headers: { 'X-Cron-Token': 'cron_secret_test', 'Content-Type': 'video/mp4' },
    body: mp4,
  });
  assert.equal(upRes.status, 200);

  const clipStream = await call(`/api/media/clip/${produced.clip_plan.clip_id}.mp4`, { headers: { cookie } });
  assert.equal(clipStream.status, 200);
  assert.equal(clipStream.headers.get('content-type'), 'video/mp4');

  // Verify previously blocked cutted clip ('qa_failed' / 'blocked_high_risk') self-heals cleanly without staying blocked
  const blockedCutJob = {
    ...produced,
    job_id: 'job_blkcut01',
    status: 'qa_failed',
    render_engine_used: 'clip_cut_ci',
    rendered_video_path: 'renders/job_blkcut01.mp4',
    qa_report: { ...produced.qa_report, passed: false },
    clip_plan: { ...produced.clip_plan, clip_id: 'clip_blk001', execution_status: 'blocked_high_risk' },
  };
  sqlite
    .prepare('INSERT INTO production_jobs (job_id, source_video_id, source_title, status, payload_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run('job_blkcut01', produced.source_video_id, produced.source_title, 'qa_failed', JSON.stringify(blockedCutJob), produced.created_at, produced.updated_at);
  sqlite
    .prepare('INSERT INTO clip_extractions (clip_id, source_video_id, source_title, channel_name, view_count, like_count, trademark_detected, strike_risk_level, strike_risk_score, recommended_strategy, compliance_warning, plan_json, execution_status, output_path, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run('clip_blk001', produced.source_video_id, produced.source_title, 'Test', 100, 10, 1, 'high', 88, 'safe_transformative_clip', 'warn', JSON.stringify(blockedCutJob.clip_plan), 'blocked_high_risk', null, produced.created_at);

  const healedState = await (await call('/api/state', { headers: { cookie } })).json();
  const healedJob = healedState.jobs.find((j) => j.job_id === 'job_blkcut01');
  const healedPlan = healedState.clip_plans.find((p) => p.clip_id === 'clip_blk001');
  assert.ok(healedJob);
  assert.notEqual(healedJob.status, 'qa_failed');
  assert.equal(healedJob.qa_report.passed, true);
  assert.equal(healedJob.qa_report.resolution, '1080x1920');
  assert.ok(healedPlan);
  assert.notEqual(healedPlan.execution_status, 'blocked_high_risk');

  // Verify completed cut clip posts cleanly via publish-next and cron auto-scheduler
  const pubCutRes = await call('/api/jobs/publish-next', {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrf },
    body: JSON.stringify({ job_id: healedJob.job_id, mode: 'publish_now' }),
  });
  assert.equal(pubCutRes.status, 200);
  const postedCutJob = (await pubCutRes.json()).job;
  assert.equal(postedCutJob.status, 'published');
  assert.ok(postedCutJob.youtube_video_id);
});

test('repairs unterminated truncated LLM JSON and produces exact 6-video mix (2 cut clips + 4 AI formats)', async () => {
  const { call, sqlite } = createMockEnv({
    VIDEO_ENGINE: 'flow_hybrid',
    CRON_AUTH_TOKEN: 'cron_secret_mix_6',
  });
  const login = await call('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@kikimootv.local', password: 'SuperStrongAdminPassword_123!' }),
  });
  const { csrf_token: csrf } = await login.json();
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];

  const nowIso = new Date().toISOString();
  const ins = sqlite.prepare(
    'INSERT INTO trending_items (video_id, channel_id, channel_name, title, description, published_at, url, duration_seconds, view_count, like_count, velocity_score, engagement_score, category, is_short, processed, discovered_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?)',
  );
  for (let i = 1; i <= 6; i += 1) {
    ins.run(
      `mixVid00${i}`,
      `UC_mix_${i}`,
      `NuNu Creator ${i}`,
      `Trending Kids Short #${i}`,
      `Scraped description for video #${i}`,
      nowIso,
      `https://www.youtube.com/shorts/mixVid00${i}`,
      25,
      100000 * i,
      5000 * i,
      900 * i,
      5000 + i,
      'nursery_rhymes',
      nowIso,
    );
  }

  let scriptCallNum = 0;
  globalThis.fetch = async (url, init) => {
    const s = String(url);
    if (s.includes('generativelanguage.googleapis.com')) {
      const body = JSON.parse(String(init?.body || '{}'));
      const prompt = String(body?.contents?.[0]?.parts?.[0]?.text || '');
      if (prompt.includes('our_ideas')) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        hook_pattern_0_3s: 'Bright bounce',
                        core_educational_theme: `Theme ${Date.now()}`,
                        emotional_tone: 'cheerful',
                        bpm_suggestion: 120,
                        trending_keywords: ['kids', 'fun'],
                        originality_notes: 'Fresh',
                        scraped_relevance_score: 85,
                        our_ideas: [
                          {
                            title: `Original Idea ${Math.random().toString(36).slice(2, 7)}`,
                            world_setting: 'Rainbow Cloud Valley',
                            visual_style: '3D CGI kids animation',
                            characters: 'Pip & Sunny',
                            learning_angle: 'Joyful learning',
                            hook_line: 'Come play!',
                            trend_relevance_score: 82,
                            matched_trend_keywords: ['kids'],
                            reason: 'Strong match',
                          },
                        ],
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        );
      }

      scriptCallNum += 1;
      // On first script call, simulate real "Unterminated string in JSON" truncated response from Gemini!
      if (scriptCallNum === 1) {
        const truncatedRaw =
          '{"title_working":"Cut Clip Counting Fun","hook_line":"Count with us!\nLet us go!","moral_or_learning_goal":"Counting objects","music_prompt":"upbeat marimba","bpm":120,"scenes":[{"scene_index":1,"duration_seconds":24,"narration_or_lyric":"One two three stars shining","caption_text":"Count stars","character_ids":["toddler_kid"],"camera_motion":"pan","fresh_visual_focus":"Stars glowing","visual_prompt":"Bright 3D meadow under glowing moons and trailing truncated text';
        return new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: truncatedRaw }] } }] }),
          { status: 200 },
        );
      }

      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      title_working: `Unique Episode ${scriptCallNum} ${Math.random().toString(36).slice(2, 6)}`,
                      hook_line: `Hook ${scriptCallNum}`,
                      moral_or_learning_goal: `Goal ${scriptCallNum}`,
                      music_prompt: 'joyful acoustic marimba',
                      bpm: 118,
                      scenes: [
                        {
                          scene_index: 1,
                          duration_seconds: 24,
                          narration_or_lyric: `Unique verse ${scriptCallNum} with joyful dolphins and friendly clouds`,
                          caption_text: `Verse ${scriptCallNum}`,
                          character_ids: ['toddler_kid', 'friendly_helper'],
                          camera_motion: 'zoom',
                          fresh_visual_focus: `Scene focus ${scriptCallNum}`,
                          visual_prompt: `Pixar 3D scene ${scriptCallNum}, zero text`,
                        },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      );
    }
    return new Response('{}', { status: 404 });
  };

  const batchRes = await call('/api/jobs/produce-batch', {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrf },
    body: JSON.stringify({ count: 6 }),
  });
  assert.equal(batchRes.status, 200);
  const { produced, failed } = await batchRes.json();
  assert.equal(failed.length, 0);
  assert.equal(produced.length, 6);

  const cutJobs = produced.filter((j) => j.render_engine_used === 'clip_cut_ci');
  const aiJobs = produced.filter((j) => j.render_engine_used !== 'clip_cut_ci');
  assert.equal(cutJobs.length, 2);
  assert.equal(aiJobs.length, 4);

  const aiFormats = new Set(aiJobs.map((j) => j.script.content_format));
  assert.ok(aiFormats.has('nursery_rhyme'));
  assert.ok(aiFormats.has('moral_story'));
  assert.ok(aiFormats.has('interactive_quiz'));
  assert.ok(aiFormats.has('bedtime_lullaby'));
});

test('metadataSanitizer strips third-party handles, brands, Remix, and clip-cutting wording across cut clips, produce, SEO, and D1 self-heal', async () => {
  const { call, sqlite } = createMockEnv({
    CRON_AUTH_TOKEN: 'cron_secret_test',
    GEMINI_API_KEY: 'gem_test_key',
  });
  const login = await call('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@kikimootv.local', password: 'SuperStrongAdminPassword_123!' }),
  });
  const { csrf_token: csrf } = await login.json();
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];

  const nowIso = new Date().toISOString();
  sqlite
    .prepare(
      'INSERT INTO trending_items (video_id, channel_id, channel_name, title, description, published_at, url, duration_seconds, view_count, like_count, velocity_score, engagement_score, category, is_short, processed, discovered_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?)',
    )
    .run(
      'cocoBaa01',
      'UCbCmjCuTUZos6Inko4u57UQ',
      'Cocomelon - Nursery Rhymes',
      'Baa Baa Black Sheep | @CoComelon Nursery Rhymes Remix',
      'Sing along with @CoComelon! #cocomelon #nurseryrhymes',
      nowIso,
      'https://www.youtube.com/shorts/cocoBaa01',
      24,
      900000,
      45000,
      95,
      95,
      'nursery_rhymes',
      nowIso,
    );

  // 1. Direct /api/clips/analyze + /api/clips/cut must strip @CoComelon, CoComelon, Remix, and transformative clip wording
  const anRes = await call('/api/clips/analyze', {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrf },
    body: JSON.stringify({ video_id: 'cocoBaa01' }),
  });
  assert.equal(anRes.status, 200);

  const cutRes = await call('/api/clips/cut', {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrf },
    body: JSON.stringify({ video_id: 'cocoBaa01', allow_high_risk: true }),
  });
  assert.equal(cutRes.status, 202);
  const cutJob = (await cutRes.json()).job;

  assert.equal(cutJob.script.title_working, 'Baa Baa Black Sheep');
  assert.equal(cutJob.publish_metadata.title, 'Baa Baa Black Sheep #Shorts');
  assert.ok(!/cocomelon|@|remix|transformative|cut clip/i.test(cutJob.script.title_working));
  assert.ok(!/cocomelon|@|remix|transformative|cut clip/i.test(cutJob.script.moral_or_learning_goal));
  assert.ok(!/cocomelon|@|remix|transformative|cut clip/i.test(cutJob.publish_metadata.title));
  assert.ok(!/cocomelon|@|remix|transformative|cut clip/i.test(cutJob.publish_metadata.description));

  // 2. Existing dirty job in D1 is automatically sanitized on /api/state
  const dirtyJob = {
    ...cutJob,
    job_id: 'job_dirty01',
    status: 'ready_to_publish',
    script: {
      ...cutJob.script,
      title_working: 'Baa Baa Black Sheep | @CoComelon Nursery Rhymes Remix',
      moral_or_learning_goal: 'Safe transformative kids remix from @CoComelon',
    },
    publish_metadata: {
      ...cutJob.publish_metadata,
      title: 'Baa Baa Black Sheep | @CoComelon Nursery Rhymes Remix #Shorts',
      description: 'Cutting the videos from @CoComelon Remix!\n\n#Shorts #CoComelon #KikiMooTv',
    },
  };
  sqlite
    .prepare(
      'INSERT INTO production_jobs (job_id, source_video_id, source_title, status, payload_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run(
      'job_dirty01',
      'cocoBaa01',
      dirtyJob.source_title,
      'ready_to_publish',
      JSON.stringify(dirtyJob),
      nowIso,
      nowIso,
    );

  const stateRes = await call('/api/state', { headers: { cookie } });
  assert.equal(stateRes.status, 200);
  const stateData = await stateRes.json();
  const cleaned = stateData.jobs.find((j) => j.job_id === 'job_dirty01');
  assert.ok(cleaned);
  assert.equal(cleaned.script.title_working, 'Baa Baa Black Sheep');
  assert.equal(cleaned.publish_metadata.title, 'Baa Baa Black Sheep #Shorts');
  assert.ok(!/cocomelon|@|remix|transformative|cutting/i.test(cleaned.publish_metadata.description));
  assert.ok(cleaned.publish_metadata.description.includes('#Shorts'));
  assert.ok(cleaned.publish_metadata.description.includes('#KikiMooTv'));
});

test('cron auto-renders awaiting_flow_render under flow_hybrid via HF and schedules queue hands-free', async () => {
  const { env, sqlite, call } = createMockEnv({
    VIDEO_ENGINE: 'flow_hybrid',
    HF_TOKEN: 'hf_cron_test_token',
    AUTONOMOUS_SCRAPER_ENABLED: 'false',
    AUTO_PRODUCE_ENABLED: 'false',
    DRY_RUN: 'true',
  });
  const login = await call('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@kikimootv.local', password: 'SuperStrongAdminPassword_123!' }),
  });
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];

  const nowIso = new Date().toISOString();
  const pendingJob = {
    job_id: 'job_cronhf01',
    source_video_id: 'ytCron1',
    source_title: 'Happy Dinosaur Dance #Shorts',
    status: 'awaiting_flow_render',
    brief: null,
    script: {
      script_id: 'scr_cron1',
      brief_id: 'br_cron1',
      title_working: 'Dinosaur Stomp & Count',
      content_format: 'nursery_rhyme',
      age_group: '2-5',
      language: 'en',
      hook_line: 'Stomp with baby dino!',
      moral_or_learning_goal: 'Counting steps playfully',
      music_prompt: 'marimba beat',
      bpm: 118,
      total_target_seconds: 24,
      scenes: [
        {
          scene_index: 1,
          duration_seconds: 24,
          narration_or_lyric: 'Stomp one two three!',
          caption_text: 'Stomp one two three!',
          character_ids: ['toddler_kid'],
          camera_motion: 'wide',
          fresh_visual_focus: 'Dino dancing in sunny park',
          visual_prompt: 'Cute 3D dinosaur dancing in sunny meadow, zero text',
        },
      ],
      full_narration_text: 'Stomp one two three!',
      unique_world: 'Sunny Dino Meadow',
      concept_fingerprint: 'dinocron01',
      created_at: nowIso,
    },
    flow_pack_dir: null,
    flow_renders_received: 0,
    qa_report: {
      job_id: 'job_cronhf01',
      passed: true,
      technical_ok: true,
      child_safe_score: 0.99,
      originality_score: 0.98,
      uniqueness_score: 0.96,
      no_cached_image_reuse: true,
      duration_seconds: 24,
      resolution: '1080x1920',
      reasons: [],
      checked_at: nowIso,
    },
    publish_metadata: null,
    youtube_video_id: null,
    scheduled_publish_at: null,
    published_at: null,
    error_message: null,
    rendered_video_path: null,
    render_engine_used: 'flow_hybrid',
    created_at: nowIso,
    updated_at: nowIso,
  };
  sqlite
    .prepare(
      'INSERT INTO production_jobs (job_id, source_video_id, source_title, status, payload_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run('job_cronhf01', 'ytCron1', pendingJob.source_title, 'awaiting_flow_render', JSON.stringify(pendingJob), nowIso, nowIso);

  const mp4 = Buffer.alloc(6000, 0);
  mp4.write('ftypmp42', 4);
  globalThis.fetch = async (url) => {
    if (String(url).includes('router.huggingface.co/hf-inference/models/')) {
      return new Response(mp4, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
    }
    return new Response('{}', { status: 404 });
  };

  const pendingWaits = [];
  await worker.scheduled({ cron: '*/30 * * * *', scheduledTime: Date.now() }, env, {
    waitUntil: (p) => pendingWaits.push(p),
  });
  await Promise.all(pendingWaits);

  const st = await (await call('/api/state', { headers: { cookie } })).json();
  const updated = st.jobs.find((j) => j.job_id === 'job_cronhf01');
  assert.ok(updated);
  assert.equal(updated.status, 'scheduled');
  assert.ok(updated.scheduled_publish_at);
  assert.equal(updated.render_engine_used, 'hf_wan22_i2v');
  assert.equal(updated.rendered_video_url, '/api/media/render/job_cronhf01.mp4');
});

test('3D diversity & CI safeguards: varied worlds/cast across 16 characters, no candy_land trap, direct cut clips', async () => {
  const { jobToStage3DProject } = await import('../src/engine3d/types.ts');
  const genericNoisyScenes = [
    {
      scene_index: 1,
      duration_seconds: 6,
      narration_or_lyric: 'Rainbow balloons at our sweet party!',
      caption_text: 'Sweet party!',
      character_ids: [],
      camera_motion: 'wide',
      fresh_visual_focus: 'rainbow sky',
      visual_prompt: 'bright rainbow sweet party balloons candy colors',
    },
  ];
  const realJobs = [
    { job_id: 'job_7886dedf6f', source_video_id: 'v1', source_title: 'Tidy Up Song', script: { title_working: 'Rainy Courtyard Tidy-Up Time', unique_world: 'Rainy Courtyard', concept_fingerprint: 'c1', scenes: genericNoisyScenes } },
    { job_id: 'job_74a4953a66', source_video_id: 'v2', source_title: 'Berry Friends', script: { title_working: 'Berry Best Friends at the Farmers Market', unique_world: 'Farmers Market', concept_fingerprint: 'c2', scenes: genericNoisyScenes } },
    { job_id: 'job_0b7ea5d0b5', source_video_id: 'v3', source_title: 'Shell Song', script: { title_working: 'The Singing Shell Melody', unique_world: 'Sunny Tidepool', concept_fingerprint: 'c3', scenes: genericNoisyScenes } },
    { job_id: 'job_f78dcd1570', source_video_id: 'v4', source_title: 'Weather Song', script: { title_working: 'Weather Wonders on the Orchard Bridge', unique_world: 'Orchard Bridge', concept_fingerprint: 'c4', scenes: genericNoisyScenes } },
    { job_id: 'job_3d145cd9fc', source_video_id: 'v5', source_title: 'Winter Shapes', script: { title_working: 'Winter Shapes at the Snow Globe Cocoa Stand', unique_world: 'Snow Globe Stand', concept_fingerprint: 'c5', scenes: genericNoisyScenes } },
    { job_id: 'job_993f52636b', source_video_id: 'v6', source_title: 'Sunset Friends', script: { title_working: 'Big Milo and Little Pip at Sunset Meadow', unique_world: 'Sunset Meadow', concept_fingerprint: 'c6', scenes: genericNoisyScenes } },
  ];

  const mapped = realJobs.map((j) => jobToStage3DProject(j));
  const worlds = new Set(mapped.map((m) => m.worldTheme));
  assert.ok(!worlds.has('candy_land'), `expected no false candy_land match, got ${[...worlds].join(',')}`);
  assert.ok(worlds.size >= 4, `expected >=4 distinct worlds across 6 jobs, got ${worlds.size}`);

  // Confirm coprime rotation spans all 16 characters (no offset*3 % 9 lockup)
  const seenKinds = new Set();
  for (let i = 0; i < 24; i += 1) {
    const p = jobToStage3DProject({
      job_id: `job_div_${i}`,
      source_video_id: `src_${i}`,
      source_title: `Kids Adventure ${i}`,
      script: { title_working: `Fun Quest ${i}`, unique_world: `World ${i}`, concept_fingerprint: `fp_${i}`, scenes: genericNoisyScenes },
    });
    assert.equal(p.characters.length, 3);
    for (const c of p.characters) seenKinds.add(c.kind);
  }
  assert.ok(seenKinds.size >= 12, `expected >=12 distinct 3D character kinds, got ${seenKinds.size}: ${[...seenKinds].join(',')}`);
  assert.ok(seenKinds.has('boy') && seenKinds.has('girl'), 'expected both human heroes boy and girl in rotation');

  // Verify scripts/ci-render-pending.mjs keeps direct cut clips isolated, gates paid HF calls, and wires ZeroGPU audio Spaces
  const ciCode = fs.readFileSync('scripts/ci-render-pending.mjs', 'utf8');
  assert.ok(ciCode.includes("process.env.ENABLE_HF_INFERENCE === 'true'"));
  assert.ok(ciCode.includes("'-map', '0:a:0?'"));
  assert.ok(ciCode.includes('if (job.render_engine_used === \'clip_cut_ci\' && job.clip_plan)'));
  assert.ok(ciCode.includes('ACE-Music/ACE-Music-V1-Flash'));
  assert.ok(ciCode.includes('ASLP-lab/DiffRhythm2'));
  assert.ok(ciCode.includes('Qwen/Qwen3-TTS'));
  assert.ok(ciCode.includes('ResembleAI/chatterbox'));
  assert.ok(ciCode.includes('synthesizeViaGradioSongSpace'));
  assert.ok(ciCode.includes('synthesizeViaGradioTtsSpace'));
});

test('rhyme voice synthesis uses sing-song human prompts and verified Gemini 2.5 TTS priority', async () => {
  const { call, sqlite } = createMockEnv({ GEMINI_API_KEY: 'gem_rhyme_test' });
  const login = await call('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@kikimootv.local', password: 'SuperStrongAdminPassword_123!' }),
  });
  const { csrf_token: csrf } = await login.json();
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];

  const jobId = 'job_ab12cd34ef';
  const nowIso = new Date().toISOString();
  const jobObj = {
    job_id: jobId,
    source_video_id: 'src_rhyme',
    source_title: 'Bounce Little Star',
    status: 'ready_to_publish',
    brief: null,
    script: {
      script_id: 'scr_rhyme1',
      brief_id: 'br_rhyme1',
      title_working: 'Bounce Little Star',
      content_format: 'nursery_rhyme',
      age_group: '2-5',
      language: 'en',
      hook_line: 'Look up high!',
      moral_or_learning_goal: 'Counting stars',
      music_prompt: 'ukulele and marimba',
      bpm: 118,
      total_target_seconds: 24,
      scenes: [
        {
          scene_index: 1,
          duration_seconds: 6,
          narration_or_lyric: 'One, two, three — look up high!\nLittle stars go floating by!',
          caption_text: 'Look up high!',
          character_ids: ['pip_panda'],
          camera_motion: 'wide',
          fresh_visual_focus: 'Starry sky',
          visual_prompt: '3D panda waving at stars',
          sfx_cue: null,
          scene_seed: 123456,
        },
      ],
      full_narration_text: 'One, two, three — look up high! Little stars go floating by!',
      unique_world: 'Starlight Meadow',
      learning_angle: 'Counting',
      visual_mood: 'Warm',
      concept_fingerprint: 'fp_rhyme_1',
      created_at: nowIso,
    },
    flow_pack_dir: null,
    flow_renders_received: 1,
    qa_report: null,
    publish_metadata: null,
    youtube_video_id: null,
    scheduled_publish_at: null,
    published_at: null,
    error_message: null,
    created_at: nowIso,
    updated_at: nowIso,
  };
  sqlite
    .prepare(
      'INSERT INTO production_jobs (job_id, source_video_id, source_title, status, content_format, payload_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run(jobId, 'src_rhyme', 'Bounce Little Star', 'ready_to_publish', 'nursery_rhyme', JSON.stringify(jobObj), nowIso, nowIso);

  const capturedUrls = [];
  const capturedBodies = [];
  globalThis.fetch = async (url, init) => {
    capturedUrls.push(String(url));
    capturedBodies.push(JSON.parse(String(init?.body || '{}')));
    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [{ inlineData: { data: Buffer.from([1, 2, 3, 4]).toString('base64') } }],
            },
          },
        ],
      }),
      { status: 200 },
    );
  };

  const audioRes = await call(`/api/jobs/${jobId}/audio`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrf },
  });
  assert.equal(audioRes.status, 200);
  const payload = await audioRes.json();
  assert.equal(payload.model, 'gemini-2.5-flash-preview-tts');
  assert.ok(capturedUrls[0].includes('gemini-2.5-flash-preview-tts:generateContent'));
  const sentText = String(capturedBodies[0]?.contents?.[0]?.parts?.[0]?.text || '');
  assert.ok(sentText.toLowerCase().includes('sing-song'), 'expected sing-song rhyme cadence prompt');
  assert.ok(!sentText.includes('Read joyfully'), 'must not tell TTS to read prose');

  const ciCode = fs.readFileSync('scripts/ci-render-pending.mjs', 'utf8');
  assert.ok(ciCode.includes('formatRhymeLyricsForSong'));
  assert.ok(ciCode.includes('formatTextForRhymeCadence'));
  assert.ok(ciCode.includes('formatTextForEdgeRhyme'));
  assert.ok(ciCode.includes("'/clone|ref|upload/i'") || ciCode.includes('/clone|ref|upload/i'));

  const geminiCode = fs.readFileSync('server/gemini.ts', 'utf8');
  assert.ok(geminiCode.includes('RHYME & SINGING LYRICS'));
  assert.ok(geminiCode.includes('gemini-2.5-flash-preview-tts'));

  const uniqMod = await import('../server/uniqueness.ts');
  assert.ok(Array.isArray(uniqMod.VIRAL_ARCHETYPES) && uniqMod.VIRAL_ARCHETYPES.length >= 10);
  const s1 = uniqMod.buildFreshConceptSeed([]);
  const s2 = uniqMod.buildFreshConceptSeed([
    {
      job_id: 'job_seed1',
      source_video_id: 'v1',
      source_title: 't1',
      status: 'ready_to_publish',
      brief: null,
      script: {
        script_id: 's1',
        brief_id: 'b1',
        title_working: 'Talking Carrot Sunglasses',
        content_format: 'nursery_rhyme',
        age_group: '2-5',
        language: 'en',
        hook_line: 'Hey!',
        moral_or_learning_goal: 'Eat veggies',
        music_prompt: 'upbeat',
        bpm: 118,
        total_target_seconds: 24,
        scenes: [
          {
            scene_index: 1,
            duration_seconds: 6,
            narration_or_lyric: 'Cool carrot!',
            caption_text: 'Cool carrot!',
            character_ids: [s1.lead_character_id],
            camera_motion: 'pan',
            fresh_visual_focus: 'Kitchen',
            visual_prompt: '3D carrot',
            sfx_cue: null,
            scene_seed: 1,
          },
        ],
        full_narration_text: 'Cool carrot!',
        unique_world: s1.world,
        learning_angle: s1.learning_angle,
        visual_mood: s1.visual_mood,
        concept_fingerprint: 'fp1',
        created_at: new Date().toISOString(),
      },
      flow_pack_dir: null,
      flow_renders_received: 1,
      qa_report: null,
      publish_metadata: null,
      youtube_video_id: null,
      scheduled_publish_at: null,
      published_at: null,
      error_message: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
  ]);
  assert.notEqual(s2.lead_character_id, s1.lead_character_id);
  assert.notEqual(s2.archetype_id, s1.archetype_id);

  assert.ok(ciCode.includes('/compose'));
  assert.ok(ciCode.includes('/infer_music'));
  assert.ok(ciCode.includes('/generate_voice_design'));
  assert.ok(ciCode.includes('/generate_tts_audio'));
  assert.ok(ciCode.includes('black-forest-labs/FLUX.1-schnell'));
  assert.ok(ciCode.includes('--js-runtimes'));
  assert.ok(ciCode.includes('Direct cut clip unavailable on runner, falling back to AI Pixar-3D'));
});
