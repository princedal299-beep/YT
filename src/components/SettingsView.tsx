import React, { useEffect, useState } from 'react';
import { Lock, Save, ShieldCheck } from 'lucide-react';
import miloImg from '../assets/images/char_milo_elephant_1797228711682.jpg';
import pipImg from '../assets/images/char_pip_panda_1797228710874.jpg';
import sunnyImg from '../assets/images/char_sunny_star_1797228712693.jpg';
import type { PipelineRuntimeSettings, PipelineSnapshot } from '../types';

interface SettingsViewProps {
  data: PipelineSnapshot;
  busyAction: string | null;
  onSaveSettings: (patch: Partial<PipelineRuntimeSettings>) => void;
  onUnblockSecurityTarget: (targetKey: string) => void;
}

const CHARACTER_PORTRAITS: Record<string, string> = {
  pip_panda: pipImg,
  milo_elephant: miloImg,
  sunny_star: sunnyImg,
};

export const SettingsView: React.FC<SettingsViewProps> = ({
  data,
  busyAction,
  onSaveSettings,
  onUnblockSecurityTarget,
}) => {
  const [publishInterval, setPublishInterval] = useState(data.settings.publish_interval_hours);
  const [videosPerDay, setVideosPerDay] = useState(data.settings.videos_per_day ?? 6);
  const [scoutInterval, setScoutInterval] = useState(data.settings.scout_interval_minutes ?? 30);
  const [autonomousScraper, setAutonomousScraper] = useState(
    data.settings.autonomous_scraper_enabled ?? true,
  );
  const [autoProduce, setAutoProduce] = useState(data.settings.auto_produce_enabled ?? false);
  const [publishLoop, setPublishLoop] = useState(
    data.settings.publish_triggered_loop_enabled ?? true,
  );
  const [dailyOriginal, setDailyOriginal] = useState(data.settings.daily_original_count ?? 4);
  const [dailyClip, setDailyClip] = useState(data.settings.daily_clip_count ?? 2);
  const [freeTierMode, setFreeTierMode] = useState(data.settings.free_tier_mode ?? true);
  const [targetBuffer, setTargetBuffer] = useState(data.settings.target_buffer_size);
  const [videoEngine, setVideoEngine] = useState<'gemini_omni' | 'flow_hybrid'>(
    data.settings.video_engine,
  );
  const [humanApproval, setHumanApproval] = useState(data.settings.human_approval_required);
  const [preSchedule, setPreSchedule] = useState(data.settings.use_pre_scheduled_publish_at);
  const [dailyQuota, setDailyQuota] = useState(data.settings.youtube_daily_quota_limit);
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setPublishInterval(data.settings.publish_interval_hours);
    setVideosPerDay(data.settings.videos_per_day ?? 6);
    setScoutInterval(data.settings.scout_interval_minutes ?? 30);
    setAutonomousScraper(data.settings.autonomous_scraper_enabled ?? true);
    setAutoProduce(data.settings.auto_produce_enabled ?? false);
    setPublishLoop(data.settings.publish_triggered_loop_enabled ?? true);
    setDailyOriginal(data.settings.daily_original_count ?? 4);
    setDailyClip(data.settings.daily_clip_count ?? 2);
    setFreeTierMode(data.settings.free_tier_mode ?? true);
    setTargetBuffer(data.settings.target_buffer_size);
    setVideoEngine(data.settings.video_engine);
    setHumanApproval(data.settings.human_approval_required);
    setPreSchedule(data.settings.use_pre_scheduled_publish_at);
    setDailyQuota(data.settings.youtube_daily_quota_limit);
  }, [data.settings]);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    onSaveSettings({
      publish_interval_hours: publishInterval,
      videos_per_day: videosPerDay,
      scout_interval_minutes: scoutInterval,
      autonomous_scraper_enabled: autonomousScraper,
      auto_produce_enabled: autoProduce,
      publish_triggered_loop_enabled: publishLoop,
      daily_original_count: dailyOriginal,
      daily_clip_count: dailyClip,
      free_tier_mode: freeTierMode,
      target_buffer_size: targetBuffer,
      video_engine: videoEngine,
      human_approval_required: humanApproval,
      use_pre_scheduled_publish_at: preSchedule,
      youtube_daily_quota_limit: dailyQuota,
    });
  };

  return (
    <div className="space-y-6">
      {/* Locked Character Bible */}
      <section className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="pb-4 border-b border-slate-100">
          <h2 className="text-base font-semibold text-slate-900">
            {data.character_bible.brand_name} — Character Reference Sheets Only
          </h2>
          <p className="text-xs text-slate-600 mt-1 leading-relaxed">
            <span className="font-medium text-slate-800">Visual Style Anchor:</span>{' '}
            {data.character_bible.visual_style_anchor}
          </p>
          <p className="text-xs text-slate-500 mt-1.5">
            Reference portraits below are strictly for character consistency in prompts. They are never reused or cached as video frames—every Short scene renders a fresh visual world with a unique seed.
          </p>
        </div>

        <div className="mt-5 grid grid-cols-1 md:grid-cols-3 gap-6">
          {data.character_bible.characters.map((char) => {
            const imgUrl = CHARACTER_PORTRAITS[char.id];
            const showFallback = !imgUrl || brokenImages[char.id];
            return (
              <div key={char.id} className="space-y-3">
                <div className="aspect-square rounded-xl overflow-hidden bg-slate-100 border border-slate-200">
                  {showFallback ? (
                    <div className="w-full h-full flex flex-col items-center justify-center bg-gradient-to-br from-amber-50 to-sky-50 p-4 text-center">
                      <span className="text-lg font-semibold text-slate-800">{char.name}</span>
                      <span className="text-xs text-slate-500 mt-1">{char.species}</span>
                    </div>
                  ) : (
                    <img
                      src={imgUrl}
                      alt={`${char.name} — ${char.species}`}
                      referrerPolicy="no-referrer"
                      onError={() => setBrokenImages((prev) => ({ ...prev, [char.id]: true }))}
                      className="w-full h-full object-cover"
                    />
                  )}
                </div>

                <div>
                  <div className="flex items-baseline justify-between gap-2">
                    <h3 className="text-sm font-semibold text-slate-900">{char.name}</h3>
                    <span className="text-xs text-slate-500">{char.species} · Ref Sheet</span>
                  </div>
                  <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                    {char.visual_description}
                  </p>
                  <p className="text-xs text-slate-500 mt-1.5">
                    Voice: {char.voice_persona}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Anti-Repetition & Fresh Visuals Policy */}
      <section className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="pb-4 border-b border-slate-100 flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Anti-Repetition &amp; Fresh Visuals Policy
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Every Short automatically rotates into an unused storybook setting, learning angle, visual mood, and per-scene seed with automatic novelty retries.
            </p>
          </div>
          <span className="text-xs font-mono tabular-nums text-emerald-700 font-medium whitespace-nowrap">
            {data.uniqueness_stats?.cached_frame_reuse_allowed === false
              ? '0% Cached Image Reuse Enforced'
              : 'Fresh Visuals Enforced'}
          </span>
        </div>

        <div className="mt-4 grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
          <div>
            <p className="font-medium text-slate-500">Storybook World Rotation</p>
            <p className="text-base font-semibold font-mono tabular-nums text-slate-900 mt-1">
              {data.uniqueness_stats?.unique_worlds_used ?? 0} / {data.uniqueness_stats?.total_worlds_bank ?? 16} worlds used
            </p>
            <p className="text-slate-500 mt-1">
              Exhausts unused environments before any setting can ever repeat.
            </p>
          </div>

          <div>
            <p className="font-medium text-slate-500">Concept Overlap Gate</p>
            <p className="text-base font-semibold font-mono tabular-nums text-slate-900 mt-1">
              &le; 35% max overlap
            </p>
            <p className="text-slate-500 mt-1">
              Compares against the last 50 Shorts and auto-retries up to 3 times if concepts feel similar.
            </p>
          </div>

          <div>
            <p className="font-medium text-slate-500">Static Asset Guard</p>
            <p className="text-base font-semibold text-emerald-700 mt-1">
              No Cached Frames Allowed
            </p>
            <p className="text-slate-500 mt-1">
              QA blocks any scene prompt referencing static reference images or repeating identical scene descriptions.
            </p>
          </div>
        </div>
      </section>

      {/* Pipeline Controls & Guardrails */}
      <section className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="pb-4 border-b border-slate-100">
          <h2 className="text-base font-semibold text-slate-900">
            Autonomous Cadence &amp; Video Engine Settings
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Configure Google Flow hybrid workflow vs. automated Omni mode, 4-hour schedule interval (6 Shorts/day inside free 10,000 YouTube quota), and safety approval gates.
          </p>
        </div>

        <form onSubmit={handleSave} className="mt-5 grid grid-cols-1 md:grid-cols-2 gap-5">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              Video Generation Engine
            </label>
            <select
              value={videoEngine}
              onChange={(e) => setVideoEngine(e.target.value as 'gemini_omni' | 'flow_hybrid')}
              className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm focus:border-slate-900 focus:outline-none"
            >
              <option value="flow_hybrid">Google Flow Studio Hybrid Pack (Export Prompts + Render Drop-In)</option>
              <option value="gemini_omni">Automated 24/7 Gemini Omni Flash</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              Publish Interval (Hours)
            </label>
            <input
              type="number"
              min={1}
              max={24}
              value={publishInterval}
              onChange={(e) => setPublishInterval(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm font-mono tabular-nums focus:border-slate-900 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              Target Buffer Queue Size (Shorts)
            </label>
            <input
              type="number"
              min={4}
              max={72}
              value={targetBuffer}
              onChange={(e) => setTargetBuffer(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm font-mono tabular-nums focus:border-slate-900 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              Daily Video Goal (Videos / Day)
            </label>
            <input
              type="number"
              min={1}
              max={24}
              value={videosPerDay}
              onChange={(e) => setVideosPerDay(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm font-mono tabular-nums focus:border-slate-900 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              24/7 Trend Scraper Interval (Minutes)
            </label>
            <input
              type="number"
              min={5}
              max={240}
              value={scoutInterval}
              onChange={(e) => setScoutInterval(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm font-mono tabular-nums focus:border-slate-900 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              YouTube Daily Quota Limit (1,600 units/upload)
            </label>
            <input
              type="number"
              min={1600}
              max={200000}
              step={1000}
              value={dailyQuota}
              onChange={(e) => setDailyQuota(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm font-mono tabular-nums focus:border-slate-900 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              Daily Original Shorts (Our Videos)
            </label>
            <input
              type="number"
              min={0}
              max={24}
              value={dailyOriginal}
              onChange={(e) => setDailyOriginal(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm font-mono tabular-nums focus:border-slate-900 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              Daily Top-Trend Best-Clip Slots
            </label>
            <input
              type="number"
              min={0}
              max={24}
              value={dailyClip}
              onChange={(e) => setDailyClip(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm font-mono tabular-nums focus:border-slate-900 focus:outline-none"
            />
          </div>

          <div className="md:col-span-2 rounded-lg bg-slate-50 border border-slate-200 px-4 py-3 text-xs text-slate-700 flex flex-wrap items-center justify-between gap-3">
            <span>
              <span className="font-semibold text-slate-900">Today&apos;s Mix:</span>{' '}
              {data.daily_mix
                ? `${data.daily_mix.original_count_today}/${data.daily_mix.original_target} Original · ${data.daily_mix.clip_count_today}/${data.daily_mix.clip_target} Top-Trend Clip Slots · Next: ${data.daily_mix.next_slot_kind === 'complete' ? 'Daily goal met' : data.daily_mix.next_slot_kind === 'clip_trend' ? 'Top-Trend Best-Clip' : 'Original Short'}`
                : `${dailyOriginal} Original + ${dailyClip} Top-Trend Clip Slots / day (${publishInterval}h gap)`}
            </span>
            <span className="font-mono text-[11px] text-slate-600">
              Providers: Gemini {data.provider_status?.gemini ? 'ON' : 'OFF'} · OpenRouter{' '}
              {data.provider_status?.openrouter ? 'ON' : 'OFF'} · HuggingFace{' '}
              {data.provider_status?.huggingface ? 'ON' : 'OFF'}
            </span>
          </div>

          <div className="md:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
            <label className="inline-flex items-center gap-2.5 text-sm text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={publishLoop}
                onChange={(e) => setPublishLoop(e.target.checked)}
                className="rounded border-slate-300 text-slate-900 focus:ring-slate-900"
              />
              Publish-triggered loop: start next video right after each publish (4h gap)
            </label>

            <label className="inline-flex items-center gap-2.5 text-sm text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={freeTierMode}
                onChange={(e) => setFreeTierMode(e.target.checked)}
                className="rounded border-slate-300 text-slate-900 focus:ring-slate-900"
              />
              Free-tier mode (1-call scripts + free fallbacks, skip paid Omni video)
            </label>

            <label className="inline-flex items-center gap-2.5 text-sm text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={autonomousScraper}
                onChange={(e) => setAutonomousScraper(e.target.checked)}
                className="rounded border-slate-300 text-slate-900 focus:ring-slate-900"
              />
              Enable 24/7 background trend scraper &amp; DB queue
            </label>

            <label className="inline-flex items-center gap-2.5 text-sm text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={autoProduce}
                onChange={(e) => setAutoProduce(e.target.checked)}
                className="rounded border-slate-300 text-slate-900 focus:ring-slate-900"
              />
              Bulk auto-generate 6-video batch on daemon ticks (off to save quota)
            </label>

            <label className="inline-flex items-center gap-2.5 text-sm text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={humanApproval}
                onChange={(e) => setHumanApproval(e.target.checked)}
                className="rounded border-slate-300 text-slate-900 focus:ring-slate-900"
              />
              Require human approval gate before scheduling
            </label>

            <label className="inline-flex items-center gap-2.5 text-sm text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={preSchedule}
                onChange={(e) => setPreSchedule(e.target.checked)}
                className="rounded border-slate-300 text-slate-900 focus:ring-slate-900"
              />
              Pre-schedule into clean UTC publishAt slots
            </label>
          </div>

          <div className="md:col-span-2 pt-2">
            <button
              type="submit"
              disabled={busyAction !== null}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-slate-900 text-white text-sm font-medium hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
            >
              <Save className="w-4 h-4" />
              Save Pipeline Settings
            </button>
          </div>
        </form>
      </section>

      {/* Admin RBAC & Security Guardrails */}
      <section className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="pb-4 border-b border-slate-100 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <Lock className="w-4 h-4 text-slate-700" />
              Admin-Only RBAC &amp; Web Security Guardrails
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Strict fail-closed access control: only an authenticated <span className="font-mono font-semibold">admin</span> can access API routes, media previews, or pipeline controls.
            </p>
          </div>
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-xs font-medium whitespace-nowrap">
            <ShieldCheck className="w-3.5 h-3.5" />
            Admin Enforced
          </span>
        </div>

        <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
          <div>
            <p className="font-medium text-slate-500">Required Role</p>
            <p className="text-sm font-semibold font-mono text-slate-900 mt-1">
              {data.security?.role_required ?? 'admin'} (RBAC)
            </p>
          </div>
          <div>
            <p className="font-medium text-slate-500">Session &amp; CSRF</p>
            <p className="text-sm font-semibold text-emerald-700 mt-1">
              HttpOnly HMAC + CSRF Token
            </p>
          </div>
          <div>
            <p className="font-medium text-slate-500">Brute-Force &amp; Flood Shield</p>
            <p className="text-sm font-semibold font-mono text-slate-900 mt-1">
              {data.security?.rate_limit_login ?? '3 failed attempts -> IP & email block'}
            </p>
          </div>
          <div>
            <p className="font-medium text-slate-500">Cron Auth Token</p>
            <p className="text-sm font-semibold text-slate-900 mt-1">
              {data.security?.cron_token_set ? 'Configured' : 'Dev-only (set CRON_AUTH_TOKEN for prod)'}
            </p>
          </div>
        </div>

        {/* Blocked IPs, Emails & Fingerprints */}
        <div className="mt-6 pt-5 border-t border-slate-100 space-y-3">
          <h3 className="text-xs font-semibold text-slate-800 uppercase tracking-wide">
            Blocked IPs, Emails &amp; Client Fingerprints ({data.security?.blocked_targets?.length ?? 0})
          </h3>
          {(data.security?.blocked_targets?.length ?? 0) === 0 ? (
            <p className="text-xs text-slate-500">
              No blocked IPs or emails right now. Any aggressive login or panel flood triggers an automatic 24h block.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-100 text-slate-500">
                    <th className="py-2 pr-4">Type</th>
                    <th className="py-2 px-4">Target</th>
                    <th className="py-2 px-4">Reason</th>
                    <th className="py-2 px-4">Expires (UTC)</th>
                    <th className="py-2 pl-4 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.security?.blocked_targets?.map((entry) => (
                    <tr key={entry.target_key}>
                      <td className="py-2 pr-4 font-mono uppercase text-red-700 font-semibold">
                        {entry.target_type}
                      </td>
                      <td className="py-2 px-4 font-mono text-slate-900">{entry.target_value}</td>
                      <td className="py-2 px-4 text-slate-600">{entry.reason}</td>
                      <td className="py-2 px-4 font-mono text-slate-500">
                        {entry.expires_at ? entry.expires_at.slice(0, 16).replace('T', ' ') : 'Permanent'}
                      </td>
                      <td className="py-2 pl-4 text-right">
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() => onUnblockSecurityTarget(entry.target_key)}
                          className="text-xs font-medium text-slate-700 hover:text-slate-900 underline"
                        >
                          Unblock
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Recent Intrusion Events */}
        {(data.security?.recent_events?.length ?? 0) > 0 && (
          <div className="mt-5 pt-4 border-t border-slate-100 space-y-2">
            <h3 className="text-xs font-semibold text-slate-800 uppercase tracking-wide">
              Recent Security &amp; Intrusion Events
            </h3>
            <div className="space-y-1.5 max-h-48 overflow-y-auto text-xs">
              {data.security?.recent_events?.slice(0, 10).map((ev) => (
                <div
                  key={ev.event_id}
                  className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 rounded-lg px-3 py-2"
                >
                  <span className="font-mono text-slate-700">
                    [{ev.created_at.slice(0, 19).replace('T', ' ')}] {ev.event_type} · IP {ev.ip_address}
                    {ev.email ? ` · ${ev.email}` : ''}
                  </span>
                  <span className="text-slate-600">{ev.detail}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
