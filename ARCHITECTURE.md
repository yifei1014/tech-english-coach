# Tech English Coach PWA — System Architecture Specification (Designed by Carbon)

## 1. Product Vision
A dedicated, installable mobile-first Progressive Web App (PWA) for a **Tech / Engineering / Data** job seeker that unifies:
1. **Multimodal Chat & Voice-Bubble Sparring (打字 + 语音条双向对练)** — Type text, dictate, or hold-to-send WeChat-style voice bubbles; get realistic tech roleplay + surgical `1–2处地道升级` cards + spoken English playback.
2. **Full-Duplex Real-Time Voice Call (实时双工语音通话)** — Powered by Gemini Live API (`@google/genai` `ai.live.connect`, 16kHz PCM mic stream in, 24kHz PCM gapless playback out, instant barge-in interruption, live subtitles, and **in-call Function Calling** that silently logs mistakes & phrases without manual effort).
3. **Writing Polish Studio (文案急救工作台)** — Instant idiomatic rewrites for Resume Bullets, Slack/Teams messages, Emails, and LinkedIn with primary + alternative tone + upgrade rationale.
4. **Spaced Mistake Flashcards & 4-Stage Mentor Ladder (错题闪卡 & 阶梯进阶)** — Tracks recurring Chinglish (`🔴 未攻克 → 🟡 改善中 → 🟢 已内化`), Personal Phrasebook, and Stage 1–4 progression.
5. **Zero-Manual-Sync Shared Brain (0 手动同步共享大脑)** — Bidirectionally synced across:
   - **Local Antigravity Bridge (`/api/memory`)**: Directly reads/writes `/home/antigravity/tech-english-coach/references/brain_state.json` AND auto-renders Markdown files (`learner_memory.md`, `custom_materials.md`) for Antigravity's `tech-english-coach` skill.
   - **Serverless Cloud Bridge (GitHub Private Gist REST API)**: Auto-pulls on app launch/focus and auto-pushes (debounced 1.5s + on call hangup) to `tech-english-coach-brain.json` in a private Gist, which Antigravity also reads/writes via `scripts/sync_cloud_memory.mjs`.
   - **1-Scan Phone Pairing (`#connect=<base64url>`)**: Encodes API & sync credentials in client-only URL hash fragment (never sent over HTTP), immediately consumed into `localStorage` and scrubbed via `history.replaceState`.

## 2. Module Boundaries & Subagent Ownership

### Shared Contract (Owned by Carbon)
- `src/types.ts`: Canonical data models (`BrainState`, `MistakeItem`, `PhraseItem`, `ChatMessage`, `PolishResult`, `AppConfig`) and exact interfaces (`IStorageService`, `IGeminiTextService`, `IGeminiLiveService`).

### Workstream A — Foundation, Backend Bridge, AI & Sync Engines (`flash` Subagent)
- `package.json`, `tsconfig.json`, `vite.config.ts`: Vite + TypeScript + `@google/genai` setup, including Vite server middleware plugin (`server/memoryBridgePlugin.ts`).
- `server/memoryBridgePlugin.ts`: Exposes `GET /api/memory` and `POST /api/memory`, persisting `/home/antigravity/tech-english-coach/references/brain_state.json` and auto-syncing human-readable `learner_memory.md` and `custom_materials.md`.
- `src/services/storageService.ts`: Implements `IStorageService` (seed state, deduplicated mistake tracking, spaced mastery promotion `red -> yellow -> green`, `/api/memory` sync, GitHub Gist REST sync, `#connect=` hash pairing).
- `src/services/geminiTextService.ts`: Implements `IGeminiTextService` (auto-probes `v1beta/models` for best text & live models, multimodal text/audio coaching with structured JSON schema, writing polish, browser/Gemini TTS, plus rich interactive Demo Mode when no API key is configured yet).
- `src/services/geminiLiveService.ts`: Implements `IGeminiLiveService` using `@google/genai` `ai.live.connect` (`responseModalities: ['AUDIO']`, `inputAudioTranscription: {}`, `outputAudioTranscription: {}`, WebAudio 16kHz PCM capture + 24kHz PCM playback + barge-in queue clear, non-blocking/async function declarations `record_mistake` & `save_phrase` wired directly into `storageService`, plus graceful simulated/WebSpeech fallback in Demo Mode so users can test the call UX even before entering a key).

### Workstream B — Mobile PWA Shell, Vanilla CSS Design System & Views (`flash` Subagent)
- `index.html`, `public/manifest.webmanifest`, `public/sw.js`, `public/icon.svg`: Installable iOS/Android PWA setup with viewport-fit=cover.
- `src/styles/tokens.css`, `src/styles/layout.css`, `src/styles/components.css`: Pure Vanilla CSS design system. Crisp editorial warm-ivory & deep-slate aesthetic with emerald/amber accents (NO Tailwind, NO purple-on-dark, NO gradient text, NO glowing borders, NO bento clutter).
- `src/components/PracticeView.ts`: Hybrid text + push-to-talk voice-bubble chat, scenario pills (`智能开练`, `面试实战`, `日常口语`, `微练习`), inline surgical upgrade cards, 1-tap `📞 实时语音通话` launcher.
- `src/components/LiveCallOverlay.ts`: Full-screen real-time voice call experience with organic canvas audio visualizer, live subtitle toggle, in-call text input option, auto-logged mistake toast pills, mute & hangup summary.
- `src/components/PolishView.ts`: Resume / Slack / Email / LinkedIn writing studio.
- `src/components/MemoryView.ts`: Stage 1–4 progression tracker, interactive 3D flip-card mistake review, and Phrasebook with audio playback.
- `src/components/MaterialsSettingsView.ts`: Target JD / Resume / STAR story editor, Gemini API Key verifier, GitHub Gist 1-click setup, QR/Link phone pairing generator, and real-time sync badge.
- `src/main.ts`: App bootstrapper wiring `storageService`, `geminiTextService`, and `geminiLiveService` into the 4-tab mobile navigation shell.

### Workstream C — Integration QA, Antigravity Skill Sync & Live Server (`flash` Subagent)
- `/home/antigravity/tech-english-coach/scripts/sync_cloud_memory.mjs` & updated `/home/antigravity/tech-english-coach/SKILL.md` so Antigravity automatically reads/writes `brain_state.json` + Gist.
- Full TypeScript verification (`npx tsc --noEmit` & `npm run build`), UI/API smoke check, and starting the Vite dev server.
