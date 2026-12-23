export type ContentFormat =
  | 'nursery_rhyme'
  | 'moral_story'
  | 'interactive_quiz'
  | 'bedtime_lullaby';

export type JobStatus =
  | 'pending_deconstruction'
  | 'brief_ready'
  | 'script_ready'
  | 'awaiting_flow_render'
  | 'qa_failed'
  | 'awaiting_human_approval'
  | 'ready_to_publish'
  | 'scheduled'
  | 'published'
  | 'rejected';

export type TrendSourceMethod = 'rss' | 'youtube_api' | 'keyword_search' | 'manual';
export type TrendQueueStatus = 'queued' | 'in_batch' | 'produced' | 'skipped';

export interface ChannelSource {
  name: string;
  channel_id: string;
  category: string;
  priority: number;
  enabled: boolean;
}

export interface CharacterProfile {
  id: string;
  name: string;
  species: string;
  visual_description: string;
  voice_persona: string;
  personality: string;
}

export interface CharacterBible {
  brand_name: string;
  visual_style_anchor: string;
  characters: CharacterProfile[];
}

export interface TrendCandidate {
  video_id: string;
  channel_id: string;
  channel_name: string;
  title: string;
  description: string;
  published_at: string;
  url: string;
  duration_seconds: number | null;
  view_count: number;
  like_count: number;
  velocity_score: number;
  engagement_score?: number;
  category: string;
  is_short: boolean;
  processed: boolean;
  discovered_at: string;
  source_method?: TrendSourceMethod;
  queue_status?: TrendQueueStatus;
  batch_number?: number | null;
  produced_job_id?: string | null;
  last_refreshed_at?: string | null;
}

export interface CreativeBrief {
  brief_id: string;
  source_video_id: string;
  target_format: ContentFormat;
  hook_pattern_0_3s: string;
  core_educational_theme: string;
  emotional_tone: string;
  bpm_suggestion: number;
  color_palette: string[];
  pacing_beats: string[];
  trending_keywords: string[];
  originality_notes: string;
  created_at: string;
}

export interface StoryboardScene {
  scene_index: number;
  duration_seconds: number;
  narration_or_lyric: string;
  caption_text: string;
  character_ids: string[];
  camera_motion: string;
  visual_prompt: string;
  sfx_cue?: string | null;
  scene_seed?: number;
  fresh_visual_focus?: string;
}

export type ViralArchetype =
  | 'talking_veggie'
  | 'slide_counting'
  | 'good_habit'
  | 'oops_comedy'
  | 'animal_action';

export interface KidsScript {
  script_id: string;
  brief_id: string;
  title_working: string;
  content_format: ContentFormat;
  age_group: string;
  language: string;
  hook_line: string;
  moral_or_learning_goal: string;
  music_prompt: string;
  bpm: number;
  total_target_seconds: number;
  scenes: StoryboardScene[];
  full_narration_text: string;
  created_at: string;
  unique_world?: string;
  learning_angle?: string;
  visual_mood?: string;
  concept_fingerprint?: string;
  viral_archetype?: string;
  hero_character_anchor?: string;
  suno_style_prompt?: string;
  suno_lyrics?: string;
  negative_prompt?: string;
}

export interface QAReport {
  job_id: string;
  passed: boolean;
  technical_ok: boolean;
  child_safe_score: number;
  originality_score: number;
  uniqueness_score?: number;
  no_cached_image_reuse?: boolean;
  duration_seconds: number;
  resolution: string;
  reasons: string[];
  checked_at: string;
}

export interface PublishMetadata {
  title: string;
  description: string;
  tags: string[];
  hashtags: string[];
  self_declared_made_for_kids: true;
  contains_synthetic_media: boolean;
  publish_at_utc: string | null;
}

export interface TrademarkHazardZone {
  start_sec: number;
  end_sec: number;
  hazard_type:
    | 'channel_intro'
    | 'logo_watermark'
    | 'trademark_character'
    | 'end_screen'
    | 'copyright_music';
  reason: string;
}

export interface SafeClipSegment {
  start_sec: number;
  end_sec: number;
  duration_sec: number;
  crop_region: string;
  ffmpeg_crop_filter: string;
  audio_action: 'strip_and_replace_original_tts';
  visual_transform: string;
  reason_safe: string;
}

export interface SafeClipPlan {
  clip_id: string;
  source_video_id: string;
  source_title: string;
  channel_name: string;
  view_count: number;
  like_count: number;
  trademark_detected: boolean;
  strike_risk_level: 'low' | 'medium' | 'high';
  strike_risk_score: number;
  recommended_strategy: 'safe_transformative_clip' | 'recreate_original_ai_only';
  compliance_warning: string;
  excluded_zones: TrademarkHazardZone[];
  recommended_clips: SafeClipSegment[];
  ffmpeg_command_preview: string;
  execution_status: 'planned' | 'rendered' | 'queued_ci' | 'completed' | 'blocked_high_risk' | 'tools_missing';
  output_path: string | null;
  tools_available: { ffmpeg: boolean; ytdlp: boolean };
  created_at: string;
}

export interface TrendComparisonResult {
  winner_source: 'scraped_yt_trend' | 'our_ai_idea';
  winner_score: number;
  scraped_score: number;
  original_idea_score: number;
  scraped_video_id: string | null;
  scraped_title: string | null;
  original_idea_title: string;
  matched_trend_keywords: string[];
  reason: string;
  compared_at: string;
}

export interface ProductionJob {
  job_id: string;
  source_video_id: string;
  source_title: string;
  status: JobStatus;
  brief: CreativeBrief | null;
  script: KidsScript | null;
  flow_pack_dir: string | null;
  flow_renders_received: number;
  qa_report: QAReport | null;
  publish_metadata: PublishMetadata | null;
  youtube_video_id: string | null;
  scheduled_publish_at: string | null;
  published_at: string | null;
  error_message: string | null;
  clip_plan?: SafeClipPlan | null;
  rendered_video_path?: string | null;
  rendered_video_url?: string | null;
  render_engine_used?:
    | 'gemini_omni'
    | 'hf_wan22_i2v'
    | 'gemini_pixar_motion'
    | 'threejs_3d'
    | 'storybox_motion'
    | 'local_storybook'
    | 'flow_hybrid'
    | 'clip_cut_ci'
    | null;
  upload_mode?: 'youtube_live' | 'dry_run' | null;
  sample_video_url?: string | null;
  instagram_media_id?: string | null;
  instagram_published_at?: string | null;
  instagram_permalink?: string | null;
  trend_comparison?: TrendComparisonResult | null;
  created_at: string;
  updated_at: string;
}

export interface AuthSessionState {
  authenticated: boolean;
  role: 'admin' | null;
  username: string | null;
  email?: string | null;
  csrf_token: string | null;
  session_token?: string | null;
  expires_at?: string;
  auth_configured: boolean;
}

export interface SecurityBlockEntry {
  target_key: string;
  target_type: 'ip' | 'email' | 'fingerprint';
  target_value: string;
  reason: string;
  blocked_at: string;
  expires_at: string | null;
}

export interface SecurityEventEntry {
  event_id: string;
  event_type: string;
  ip_address: string;
  email: string | null;
  path: string | null;
  detail: string;
  created_at: string;
}

export interface PipelineRuntimeSettings {
  publish_interval_hours: number;
  videos_per_day: number;
  target_buffer_size: number;
  min_buffer_alert: number;
  scout_interval_minutes: number;
  autonomous_scraper_enabled: boolean;
  auto_produce_enabled: boolean;
  publish_triggered_loop_enabled?: boolean;
  daily_original_count?: number;
  daily_clip_count?: number;
  free_tier_mode?: boolean;
  last_loop_triggered_at?: string | null;
  video_engine: 'gemini_omni' | 'flow_hybrid';
  human_approval_required: boolean;
  use_pre_scheduled_publish_at: boolean;
  contains_synthetic_media: boolean;
  youtube_daily_quota_limit: number;
  default_age_group: string;
  default_language: string;
  instagram_enabled?: boolean;
  instagram_account_id?: string;
  instagram_handle?: string;
  instagram_auto_post?: boolean;
}

export interface DailyMixStatus {
  date_utc: string;
  videos_per_day: number;
  publish_interval_hours: number;
  original_target: number;
  clip_target: number;
  original_count_today: number;
  clip_count_today: number;
  total_count_today: number;
  remaining_original_today: number;
  remaining_clip_today: number;
  next_slot_kind: 'original' | 'clip_trend' | 'complete';
  next_slot_utc: string;
  loop_enabled: boolean;
  last_loop_triggered_at: string | null;
}

export interface QuotaStatus {
  date_utc: string;
  used_units: number;
  daily_limit: number;
  remaining_units: number;
  remaining_uploads: number;
  uploads_needed_daily: number;
  units_needed_daily: number;
}

export interface PerformanceRecord {
  id: string;
  youtube_video_id: string;
  job_id: string;
  content_format: ContentFormat;
  views: number;
  likes: number;
  avg_view_percentage: number;
  viewed_vs_swiped_rate: number;
  captured_at: string;
}

export interface AuditFixItem {
  id: string;
  component: string;
  severity: string;
  summary: string;
}

export interface ScraperRunRecord {
  run_id: string;
  trigger_type: 'daemon_24x7' | 'manual' | 'cron';
  started_at: string;
  finished_at: string;
  videos_scanned: number;
  new_trends_saved: number;
  enriched_with_stats: number;
  batch_produced_count: number;
  warnings: string[];
}

export interface PostedHistoryEntry {
  history_id: string;
  job_id: string;
  source_video_id: string;
  source_title: string;
  title: string;
  content_format: ContentFormat;
  unique_world: string;
  concept_fingerprint: string;
  posted_date_utc: string;
  scheduled_or_posted_at: string;
  status: JobStatus;
  youtube_video_id: string | null;
  max_similarity: number;
  uniqueness_score: number;
  closest_title: string | null;
  is_similar_flag: boolean;
  similarity_reasons: string[];
  clip_used: boolean;
  creation_source?: 'scraper_clip_cut' | 'ai_3d_generated' | 'admin_upload';
  render_engine_used?: ProductionJob['render_engine_used'];
  instagram_media_id?: string | null;
  instagram_published_at?: string | null;
  trend_winner?: 'scraped_yt_trend' | 'our_ai_idea' | null;
  relevance_score?: number | null;
}

export interface DailyPostingSummary {
  date_utc: string;
  total_count: number;
  daily_goal: number;
  published_count: number;
  scheduled_count: number;
  ready_count: number;
  similar_flagged_count: number;
  format_counts: Record<ContentFormat, number>;
}

export interface DbStats {
  total_trends: number;
  queued_trends: number;
  in_batch_trends: number;
  produced_trends: number;
  total_batches: number;
  total_scraper_runs: number;
  total_clip_plans: number;
  total_generated_videos?: number;
  db_cleanup_threshold?: number;
}

export interface DaemonStatus {
  enabled: boolean;
  auto_produce_enabled: boolean;
  running: boolean;
  interval_minutes: number;
  last_tick_at: string | null;
  next_tick_at: string | null;
  last_error: string | null;
}

export interface AiModelsInventory {
  scripting_brief: string[];
  script_generation: string[];
  keyframe_imaging: string[];
  video_rendering: string[];
  voice_audio: string[];
  clip_remix: string[];
  keys_configured: {
    gemini: boolean;
    huggingface: boolean;
    openrouter: boolean;
    cron_renderer: boolean;
    youtube: boolean;
    instagram: boolean;
  };
}

export interface PipelineSnapshot {
  channels: ChannelSource[];
  trending_seed_keywords: string[];
  character_bible: CharacterBible;
  settings: PipelineRuntimeSettings;
  candidates: TrendCandidate[];
  jobs: ProductionJob[];
  format_weights: Record<ContentFormat, number>;
  quota: QuotaStatus;
  buffer_depth: number;
  next_slot_utc: string;
  performance: PerformanceRecord[];
  last_scouted_at: string | null;
  audit_fixes: AuditFixItem[];
  uniqueness_stats?: {
    total_worlds_bank: number;
    unique_worlds_used: number;
    recent_worlds: string[];
    cached_frame_reuse_allowed: boolean;
  };
  db_stats?: DbStats;
  scraper_runs?: ScraperRunRecord[];
  posted_history?: {
    entries: PostedHistoryEntry[];
    daily: DailyPostingSummary[];
  };
  clip_plans?: SafeClipPlan[];
  clip_tools?: { ffmpeg: boolean; ytdlp: boolean };
  ai_models?: AiModelsInventory;
  daily_mix?: DailyMixStatus;
  provider_status?: {
    gemini: boolean;
    openrouter: boolean;
    huggingface: boolean;
    youtube: boolean;
  };
  daemon?: DaemonStatus;
  instagram?: {
    enabled: boolean;
    auto_post: boolean;
    account_id: string;
    handle: string;
    token_configured: boolean;
    reels_posted_count: number;
  };
  security?: {
    rbac_enforced: boolean;
    role_required: string;
    csrf_protected: boolean;
    http_only_session: boolean;
    rate_limit_login: string;
    panel_flood_guard?: string;
    cron_token_set: boolean;
    blocked_targets?: SecurityBlockEntry[];
    recent_events?: SecurityEventEntry[];
  };
}

export const FORMAT_LABELS: Record<ContentFormat, string> = {
  nursery_rhyme: 'Nursery Rhyme',
  moral_story: 'Moral Story',
  interactive_quiz: 'Interactive Quiz',
  bedtime_lullaby: 'Bedtime Lullaby',
};

export const STATUS_LABELS: Record<JobStatus, string> = {
  pending_deconstruction: 'Pending',
  brief_ready: 'Brief Ready',
  script_ready: 'Script Ready',
  awaiting_flow_render: 'Awaiting AI Render',
  qa_failed: 'QA Blocked',
  awaiting_human_approval: 'Needs Approval',
  ready_to_publish: 'Ready to Schedule',
  scheduled: 'Scheduled',
  published: 'Published',
  rejected: 'Rejected',
};

export interface MediaQualityCheck {
  id: string;
  label: string;
  status: 'pass' | 'warn' | 'fail' | 'pending';
  measured: string;
  detail: string;
}

export interface MediaVideoStreamInfo {
  has_video: boolean;
  codec: string | null;
  profile: string | null;
  width: number | null;
  height: number | null;
  aspect_ratio: string | null;
  fps: number | null;
  pixel_format: string | null;
  bitrate_bps: number | null;
}

export interface MediaAudioStreamInfo {
  has_audio: boolean;
  codec: string | null;
  sample_rate_hz: number | null;
  channels: number | null;
  channel_layout: string | null;
  bitrate_bps: number | null;
}

export interface MediaInspectReport {
  job_id: string;
  exists: boolean;
  file_name: string | null;
  file_size_bytes: number | null;
  container_format: string | null;
  duration_sec: number | null;
  overall_bitrate_bps: number | null;
  quality_grade: string;
  quality_level: 'pass' | 'warn' | 'fail' | 'pending';
  video: MediaVideoStreamInfo;
  audio: MediaAudioStreamInfo;
  checks: MediaQualityCheck[];
  engine_used: ProductionJob['render_engine_used'] | null;
  render_warning: string | null;
  srt_exists: boolean;
  srt_url: string | null;
  video_url: string | null;
  music_bed_url: string;
  music_bed_preset: string;
  music_bed_bpm: number;
  gemini_key_configured: boolean;
  ffmpeg_available: boolean;
  ffprobe_available: boolean;
  probed_at: string;
}
