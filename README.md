# KikiMooTv — YouTube Kids Shorts Multi-Agent Pipeline

A full-stack Node.js, Express, and React web studio that operates the 8-agent YouTube Kids Shorts pipeline: monitoring reference kids channels via 0-quota RSS feeds, deconstructing high-velocity trends into 100% original 9:16 storyboards, enforcing COPPA/IP originality QA gates, and scheduling Shorts on clean 2-hour UTC slots.

## Architecture (8 Agents)

1. **Channel & Trend Scout**: Polls curated YouTube channels (`config/channels.json`) via 0-quota RSS feeds with optional 1-unit `videos.list` enrichment and velocity scoring.
2. **Clip Deconstructor**: Extracts structural hooks, pacing, and educational themes into an original `CreativeBrief` across four weighted formats (`nursery_rhyme`, `moral_story`, `interactive_quiz`, `bedtime_lullaby`).
3. **Kids Scriptwriter**: Composes original scripts and 9:16 storyboards using `config/character_bible.json` (`Pip`, `Milo`, `Sunny`) with similarity deduplication.
4. **Audio Producer**: Prepares kids narration/singing, instrumental music cues, and `-14 LUFS` audio master specifications.
5. **Visual Producer**: Supports automated `gemini_omni` mode or `flow_hybrid` mode (exports Google Flow Studio `PROMPTS.md` packs and resumes assembly once renders are ready).
6. **Assembler & QA Gatekeeper**: Generates `.srt` captions and gates outputs for 1080×1920 vertical specs, blocked-term screening, COPPA child safety, and IP originality.
7. **Trending SEO & Publisher**: Generates policy-compliant metadata (`selfDeclaredMadeForKids=true`, `containsSyntheticMedia`, 3–5 hashtags) and schedules/publishes on N-hour UTC boundaries with daily quota accounting.
8. **Performance Analyst**: Records Shorts retention and swipe-stay metrics to dynamically tune format rotation weights.

## Quick Start

```bash
npm install
npm run dev
```

The Express + Vite server listens on `http://0.0.0.0:3000`.

### Build & Type Check

```bash
npm run build
npm run lint
```
