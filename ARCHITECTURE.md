# SecureStream — Architecture

> Secure intelligent video infrastructure (VdoCipher / Mux style, not YouTube).
> Upload a big premium video once → process it → protect it → stream it adaptively → search inside it with AI.
>
> **Rule of this project:** 100% free to build and run on your laptop, as simple as possible, but every feature from the slide is really implemented.
> Project name `securestream` is a placeholder. Rename freely.

Companion file: `BUILD_PLAN.md` (6 weeks, day by day, with links).

---

## 1. Scope: slide feature → what we actually build

| Slide feature | How we build it (simple + free) | Depth that goes on resume |
|---|---|---|
| Multipart / resumable upload | **tus protocol** (`@tus/server` mounted in Express, `tus-js-client` in browser) | Kill network mid-upload, reconnect, resumes from the last byte, even after closing the browser |
| Object-storage ingest | Storage kept behind one small path helper. Default = local disk (`data/`). Stretch = MinIO (S3 compatible, Docker) | Storage abstraction, swap-able backend |
| Transcoding job queue | **BullMQ + Redis**, 2 queues (`video`, `ai`), retries with backoff, progress reporting | Parent/child flow, N parallel workers, failure recovery |
| FFmpeg resolution ladder | 360p / 480p / 720p / 1080p (never above source height), H.264 + AAC | Ladder chosen from `ffprobe`, per-rendition jobs |
| HLS packaging | FFmpeg HLS VOD segments (6s) + hand-written master playlist | Master + variant playlists, keyframe-aligned segments |
| DASH | **Not built.** HLS + hls.js covers all modern browsers. One format done well > two done halfway | — |
| Signed playback authorization | Short-lived **playback JWT** bound to user + video + session | Token refresh through heartbeat, server-side revocation via Redis |
| Content protection | **AES-128 encrypted HLS segments**, key served only to valid sessions | Per-video key, key encrypted at rest (AES-256-GCM) |
| Viewer watermark | Moving overlay with viewer email + session id | Traceability of leaks (see limits in section 11) |
| Device controls | Max concurrent devices per user, heartbeat, kick oldest / block new | Redis TTL sessions, 409 `DEVICE_LIMIT` flow |
| Playback analytics + watch progress | Event batches from player → `playbackEvents`; resume position | Retention curve, quality distribution, watch time |
| Speech-to-text + subtitles | **whisper.cpp** via `nodejs-whisper` (local, free) → WebVTT | Word/segment timestamps, subtitle track in player |
| Chapters + topic extraction | LLM over ~5 minute transcript windows → JSON chapters | Chapter markers on the seek bar |
| Timestamped semantic search | Transcript chunks → local embeddings (`all-MiniLM-L6-v2`) → cosine search → jump to timestamp | Chunking with overlap, optional hybrid (keyword + vector) with RRF |
| Video-grounded Q&A | RAG: top chunks → LLM → answer with `[mm:ss]` citations | Grounded answers, clickable timestamps |
| Suspicious playback summaries | Rule engine writes `securityFlags`, LLM summarises them for admin | Explainable security signals |

---

## 2. Free stack

| Layer | Choice | Why | Cost |
|---|---|---|---|
| Frontend | React + Vite + JavaScript (JSX) + Tailwind, `hls.js`, `tus-js-client` | Simple, huge docs. UI is kept tiny (5 pages) | Free |
| Backend | Node.js 20+ + Express 4 + JavaScript (ES modules) | You are comfortable with backend | Free |
| DB | MongoDB (Docker, or Atlas M0 free cluster) | Matches your skills, flexible docs | Free |
| Queue | Redis (Docker) + BullMQ | Industry-standard Node queue | Free |
| Video | FFmpeg + ffprobe (installed locally) | The standard tool | Free |
| Upload | `@tus/server` + `tus-js-client` | Official resumable protocol, Node >= 20.19 | Free |
| Speech-to-text | `nodejs-whisper` (whisper.cpp, runs on CPU) | No API needed, timestamps included | Free |
| Embeddings | `@huggingface/transformers` + `Xenova/all-MiniLM-L6-v2` (384 dim, local) | No API, no limits | Free |
| LLM (chapters, Q&A, summaries) | Gemini API free tier (default) or Ollama (local fallback) | Free-tier limits change, so check AI Studio and keep provider switchable | Free |
| Local infra | Docker Compose with only 2 services: `mongo`, `redis` | Minimal | Free |

Hosting is not needed. Demo runs on localhost and is recorded as a video.

---

## 3. System overview

```mermaid
flowchart LR
  subgraph Browser
    U[Upload page<br/>tus-js-client]
    P[Player<br/>hls.js + watermark + heartbeat]
    S[Search / Ask panel]
  end

  subgraph API["API server (Express, :4000)"]
    A1[/auth, videos, ai, admin/]
    A2[/tus endpoint<br/>/api/uploads/]
    A3[/playback<br/>session + token/]
    A4[/stream<br/>m3u8, ts, key/]
  end

  subgraph Workers["Worker process (npm run worker, run N copies)"]
    W1[video queue<br/>probe, rendition, finalize]
    W2[ai queue<br/>transcribe, embed, chapters]
  end

  DB[(MongoDB)]
  R[(Redis<br/>BullMQ + sessions)]
  FS[(data/ disk<br/>uploads + HLS)]
  LLM[[Gemini free / Ollama]]

  U -- resumable PATCH --> A2 --> FS
  A2 -- onUploadFinish: enqueue probe --> R
  R --> W1 --> FS
  W1 --> DB
  W1 -- when ready: enqueue transcribe --> R
  R --> W2 --> DB
  W2 --> LLM
  P -- 1 POST playback --> A3 --> R
  P -- 2 token-guarded GET --> A4 --> FS
  P -- heartbeat + events --> A3 --> DB
  S --> A1 --> DB
  A1 --> LLM
```

### Playback sequence (the heart of the security story)

```mermaid
sequenceDiagram
  participant B as Browser (hls.js)
  participant API as API
  participant R as Redis
  participant FS as Disk

  B->>API: POST /api/videos/:id/playback {deviceId}  (login cookie)
  API->>API: check access (owner / allowlist / any_logged_in)
  API->>R: count active sessions for user
  alt over device limit
    API-->>B: 409 DEVICE_LIMIT {activeSessions}
  else ok
    API->>R: SET sess:{sid} (TTL 45s)
    API-->>B: {sessionId, token (5 min), manifestUrl, watermarkText, resumeAt}
  end
  B->>API: GET /stream/:id/master.m3u8  (Authorization: Bearer token)
  API->>API: verify JWT, check sess:{sid} exists
  API-->>B: master playlist
  B->>API: GET variant playlist, then key, then segments (same header)
  API-->>B: AES-128 key (only if session alive)
  loop every 15s
    B->>API: POST /playback/:sid/heartbeat {positionSec,...}
    API->>R: refresh TTL, maybe return refreshed token
  end
  B->>API: POST /playback/:sid/end
```

---

## 4. Folder structure (deliberately small)

```
securestream/
├─ docker-compose.yml              # mongo + redis only
├─ .env.example
├─ README.md                       # flow diagrams, run steps, demo gif, resume bullets
├─ server/
│  ├─ package.json                 # "type": "module", scripts: dev, worker
│  ├─ server.js                    # ENTRY: load config, connect Mongo, start session sweeper, app.listen
│  ├─ worker.js                    # ENTRY: connect Mongo, start BullMQ workers (run several copies to scale)
│  └─ src/
│     ├─ app.js                    # Express app only: tus mount, json, cookies, routes, errorHandler (never calls listen)
│     ├─ config/
│     │  └─ index.js               # loads root .env, env parsing, absolute data folder paths
│     ├─ db/
│     │  ├─ mongo.js               # mongoose connect
│     │  └─ redis.js               # ioredis connections (API + BullMQ)
│     ├─ models/                   # one mongoose schema per file
│     │  ├─ User.js
│     │  ├─ Video.js
│     │  ├─ Transcript.js
│     │  ├─ Chunk.js
│     │  ├─ PlaybackSession.js
│     │  ├─ WatchProgress.js
│     │  ├─ PlaybackEvent.js
│     │  └─ SecurityFlag.js
│     ├─ middleware/
│     │  ├─ auth.js                # requireAuth, requireAdmin
│     │  ├─ playbackToken.js       # requirePlaybackToken
│     │  ├─ rateLimit.js           # Redis counter limiter
│     │  └─ error.js               # asyncHandler, errorHandler, zod validate helper
│     ├─ routes/
│     │  ├─ auth.js
│     │  ├─ uploads.js             # tus server + hooks (onUploadCreate, onUploadFinish)
│     │  ├─ videos.js              # CRUD + status + reprocess
│     │  ├─ playback.js            # sessions, token, heartbeat, events, progress
│     │  ├─ stream.js              # m3u8 / ts / key / vtt (token guarded)
│     │  ├─ ai.js                  # transcript, chapters, search, ask
│     │  └─ admin.js               # analytics, flags, queue stats, security summary
│     ├─ queues/
│     │  └─ index.js               # queue names, FlowProducer, enqueue helpers
│     ├─ workers/
│     │  ├─ video.worker.js        # probe, rendition, finalize handlers
│     │  └─ ai.worker.js           # transcribe, embed, chapters handlers
│     └─ services/
│        ├─ ffmpeg.js              # probe, ladder, encode one rendition, master playlist
│        ├─ whisper.js             # audio extract + transcribe + vtt + chunking
│        ├─ embeddings.js          # local embed + cosine search (+ RRF in stretch)
│        ├─ llm.js                 # gemini | ollama switch, prompt helpers
│        └─ security.js            # token sign/verify, key encrypt/decrypt, session sweeper + flag rules
├─ client/
│  ├─ package.json
│  ├─ index.html                   # Vite entry html
│  ├─ vite.config.js               # proxies /api to :4000 (so everything is same-origin)
│  └─ src/
│     ├─ main.jsx                  # ReactDOM render
│     ├─ App.jsx                   # router + simple layout + tiny Toast
│     ├─ lib/
│     │  └─ api.js                 # fetch wrapper
│     ├─ pages/
│     │  ├─ Login.jsx
│     │  ├─ Library.jsx            # video grid + status badges + global search
│     │  ├─ Upload.jsx             # tus upload + progress + pipeline status
│     │  ├─ Watch.jsx              # player + chapters + search/ask panel
│     │  └─ Admin.jsx              # analytics, flags, queue stats
│     └─ components/
│        ├─ Player.jsx             # hls.js, heartbeat, events, subtitles
│        ├─ Watermark.jsx          # moving overlay
│        └─ SearchPanel.jsx        # semantic search + Q&A
└─ data/                           # gitignored, created at runtime
   ├─ uploads/                     # tus partial + finished files
   └─ videos/<videoId>/            # source.mp4, audio.wav, master.m3u8, 720p/..., subtitles.vtt
```

**How the entry files work**

- `server/server.js` is the only file that starts the HTTP server. `server/worker.js` is the only file that starts workers. Both just import from `src/`.
- `src/app.js` builds and exports the Express app but never calls `listen`.
- Plain JavaScript with ES modules: relative imports need the extension, for example `import User from './models/User.js'`.

```js
// server/server.js
import { config } from './src/config/index.js';      // loads the root .env first
import { connectMongo } from './src/db/mongo.js';
import { startSessionSweeper } from './src/services/security.js';
import app from './src/app.js';

await connectMongo();
startSessionSweeper();                                // setInterval that closes expired sessions
app.listen(config.port, () => console.log(`API on :${config.port}`));
```

```js
// server/src/app.js
import express from 'express';
import cookieParser from 'cookie-parser';
import { uploadsHandler } from './routes/uploads.js';
import authRoutes from './routes/auth.js';
// ...videos, playback, stream, ai, admin routes
import { errorHandler } from './middleware/error.js';

const app = express();

// tus must come BEFORE express.json() so the body parser never touches upload chunks
app.all('/api/uploads', uploadsHandler);
app.all('/api/uploads/*', uploadsHandler);

app.use(express.json());
app.use(cookieParser());
app.get('/api/health', /* mongo + redis ping + ffmpeg -version */);
app.use('/api/auth', authRoutes);
// app.use('/api/videos', videoRoutes) ... playback, stream, ai, admin
app.use(errorHandler);

export default app;
```

```js
// server/worker.js
import { config } from './src/config/index.js';
import { connectMongo } from './src/db/mongo.js';
import { startVideoWorker } from './src/workers/video.worker.js';
import { startAiWorker } from './src/workers/ai.worker.js';

await connectMongo();
startVideoWorker();
startAiWorker();
```

Use `express@4` (the `'/api/uploads/*'` wildcard is Express 4 syntax; Express 5 changed it).

Rules that keep it simple: no `controllers/` or `utils/` folders. One mongoose schema per file. One service per external tool. No state library on the client (plain `useState` + `fetch`).

---

## 5. Entities

| Entity | Collection | What it is |
|---|---|---|
| User | `users` | Account, role (`admin` uploads, `viewer` watches), device limit |
| Video | `videos` | One uploaded asset + its processing state, renditions, encryption info, chapters |
| Transcript | `transcripts` | Whisper output (segments with timestamps) for one video |
| Chunk | `chunks` | ~30s transcript windows with embedding vector (for search / RAG) |
| PlaybackSession | `playbackSessions` | One viewer on one device watching one video |
| WatchProgress | `watchProgress` | Last position per (user, video) |
| PlaybackEvent | `playbackEvents` | Raw analytics events from the player |
| SecurityFlag | `securityFlags` | Suspicious pattern detected by a rule |

```mermaid
erDiagram
  USER ||--o{ VIDEO : owns
  VIDEO ||--o| TRANSCRIPT : has
  VIDEO ||--o{ CHUNK : has
  USER ||--o{ PLAYBACK_SESSION : starts
  VIDEO ||--o{ PLAYBACK_SESSION : watched_in
  PLAYBACK_SESSION ||--o{ PLAYBACK_EVENT : emits
  USER ||--o{ WATCH_PROGRESS : has
  VIDEO ||--o{ WATCH_PROGRESS : tracked_in
  PLAYBACK_SESSION ||--o{ SECURITY_FLAG : triggers
```

### Video status machine

```
draft ──► uploading ──► uploaded ──► processing ──► ready
                │                        │
                └──────────► failed ◄────┘        (reprocess → processing)
```
`ready` means playable. AI steps (`ai.transcriptStatus`, `embeddingStatus`, `chaptersStatus`) continue after `ready`; the video is watchable while AI is still running.

---

## 6. MongoDB schemas (Mongoose, JavaScript)

One file per model in `server/src/models/` (`User.js`, `Video.js`, ...). The blocks below use a type-style notation only to describe the **shape** of each document. In code you write normal Mongoose schemas, for example:

```js
// server/src/models/User.js
import mongoose from 'mongoose';

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true },
    email: { type: String, required: true, unique: true, lowercase: true },
    passwordHash: { type: String, required: true },
    role: { type: String, enum: ['admin', 'viewer'], default: 'viewer' },
    maxDevices: { type: Number, default: 2 },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

export default mongoose.model('User', userSchema);
```

```ts
// ---------- users ----------
User {
  _id: ObjectId
  name: string
  email: string            // unique, lowercase
  passwordHash: string     // bcrypt
  role: 'admin' | 'viewer' // default 'viewer'
  maxDevices: number       // default 2
  createdAt: Date
}
// index: { email: 1 } unique

// ---------- videos ----------
Video {
  _id: ObjectId
  ownerId: ObjectId        // ref User
  title: string
  description?: string
  status: 'draft' | 'uploading' | 'uploaded' | 'processing' | 'ready' | 'failed'
  accessMode: 'owner_only' | 'allowlist' | 'any_logged_in'   // default 'allowlist'
  allowedUserIds: ObjectId[]

  source: {
    tusId?: string         // id from tus server
    originalName?: string
    sizeBytes?: number
    mimeType?: string
    path?: string          // data/videos/<id>/source.<ext>
  }

  probe?: {                // filled by ffprobe job
    durationSec: number
    width: number
    height: number
    fps: number
    videoCodec: string
    audioCodec?: string
    bitrate?: number
  }

  renditions: [{
    name: '360p' | '480p' | '720p' | '1080p'
    width: number
    height: number
    videoBitrateK: number  // 800 / 1400 / 2800 / 5000
    audioBitrateK: number  // 96 / 128
    status: 'queued' | 'encoding' | 'done' | 'failed'
    progress: number       // 0..100
    segmentCount?: number
    sizeBytes?: number
    error?: string
  }]
  masterPlaylistPath?: string

  encryption: {
    keyEnc: string         // AES-256-GCM encrypted 16-byte HLS key (base64)
    keyIv: string          // iv for the GCM wrapper (base64)
    keyTag: string         // GCM auth tag (base64)
  }

  ai: {
    transcriptStatus: 'pending' | 'running' | 'done' | 'failed' | 'skipped'
    embeddingStatus:  'pending' | 'running' | 'done' | 'failed' | 'skipped'
    chaptersStatus:   'pending' | 'running' | 'done' | 'failed' | 'skipped'
    language?: string
  }
  chapters: [{ title: string, startSec: number, endSec: number }]

  pipeline: [{             // simple audit trail shown on the Upload page
    step: string           // 'probe' | 'rendition:720p' | 'finalize' | 'transcribe' | ...
    status: 'queued' | 'running' | 'done' | 'failed'
    startedAt?: Date
    finishedAt?: Date
    error?: string
  }]
  error?: string
  createdAt: Date
  updatedAt: Date
  readyAt?: Date
}
// indexes: { ownerId: 1, createdAt: -1 }, { status: 1 }, { title: 'text' }

// ---------- transcripts ----------
Transcript {
  _id: ObjectId
  videoId: ObjectId        // unique
  language: string
  model: string            // e.g. 'base.en'
  segments: [{ start: number, end: number, text: string }]  // seconds
  vttPath: string          // data/videos/<id>/subtitles.vtt
  createdAt: Date
}
// index: { videoId: 1 } unique

// ---------- chunks (RAG units) ----------
Chunk {
  _id: ObjectId
  videoId: ObjectId
  idx: number              // order inside the video
  startSec: number
  endSec: number
  text: string
  embedding: number[]      // 384 floats, L2 normalised (cosine = dot product)
  embModel: string         // 'Xenova/all-MiniLM-L6-v2'
}
// indexes: { videoId: 1, idx: 1 }, { text: 'text' }  (text index used for hybrid search)

// ---------- playbackSessions ----------
PlaybackSession {
  _id: ObjectId            // this is the sessionId (sid)
  userId: ObjectId
  videoId: ObjectId
  deviceId: string         // random uuid kept in browser localStorage
  deviceLabel?: string     // from user agent, shown in "active devices"
  ip: string
  userAgent: string
  startedAt: Date
  lastHeartbeatAt: Date
  endedAt?: Date
  endReason?: 'ended' | 'expired' | 'kicked'
  lastPositionSec: number
  maxPositionSec: number
  watchedSec: number       // sum of heartbeat deltas while playing
  segmentRequests: number  // synced from Redis counter on end/expire
}
// indexes: { userId: 1, startedAt: -1 }, { videoId: 1, startedAt: -1 }

// ---------- watchProgress ----------
WatchProgress {
  userId: ObjectId
  videoId: ObjectId
  positionSec: number
  durationSec: number
  completed: boolean       // true when position >= 95% of duration
  updatedAt: Date
}
// index: { userId: 1, videoId: 1 } unique

// ---------- playbackEvents ----------
PlaybackEvent {
  _id: ObjectId
  sessionId: ObjectId
  videoId: ObjectId
  userId: ObjectId
  type: 'play' | 'pause' | 'seek' | 'quality_change' | 'buffer' | 'error' | 'ended'
  t: number                // playback position (sec) when it happened
  data?: { fromLevel?: number, toLevel?: number, bufferMs?: number, message?: string }
  ts: Date
}
// indexes: { videoId: 1, ts: -1 }, TTL { ts: 1 } expireAfterSeconds 90 days

// ---------- securityFlags ----------
SecurityFlag {
  _id: ObjectId
  videoId: ObjectId
  userId: ObjectId
  sessionId?: ObjectId
  rule: 'many_sessions' | 'many_devices' | 'segment_scraping' | 'token_ip_mismatch' | 'device_limit_hits'
  severity: 'low' | 'medium' | 'high'
  details: object          // numbers behind the decision, so it is explainable
  reviewed: boolean        // default false
  createdAt: Date
}
// indexes: { videoId: 1, createdAt: -1 }, { userId: 1, createdAt: -1 }
```

### Redis keys

| Key | Type | TTL | Purpose |
|---|---|---|---|
| `sess:{sid}` | string `userId|videoId|deviceId` | 45s, refreshed by heartbeat | A session is "alive" only while this key exists. Stream endpoints check it |
| `user:{uid}:sess` | set of sids | none (cleaned lazily) | Count active devices for the device limit |
| `segcount:{sid}` | counter | 1h | Segment requests per session (scraping rule) |
| `rl:login:{ip}` / `rl:playback:{uid}` | counter | 60s | Rate limits |
| `bull:video:*`, `bull:ai:*` | BullMQ internals | — | Queues |

---

## 7. API reference

Conventions: JSON everywhere. Errors look like `{ "error": { "code": "DEVICE_LIMIT", "message": "..." } }`. Auth = httpOnly cookie `token` (JWT, 7 days). Stream endpoints use a **different** token: the short-lived playback token in `Authorization: Bearer <token>`.

### 7.1 Auth

| Method + Path | Auth | Body | Success | Errors |
|---|---|---|---|---|
| `POST /api/auth/register` | none | `{name, email, password}` | `201 {user:{id,name,email,role}}` | `409 EMAIL_TAKEN`, `400 VALIDATION` |
| `POST /api/auth/login` | none | `{email, password}` | `200 {user}` + sets cookie | `401 BAD_CREDENTIALS`, `429` |
| `POST /api/auth/logout` | cookie | — | `204` | — |
| `GET /api/auth/me` | cookie | — | `200 {user}` | `401` |

First registered user becomes `admin` (simple bootstrap), the rest are `viewer`.

### 7.2 Videos and upload

| Method + Path | Auth | Body / Query | Success | Errors |
|---|---|---|---|---|
| `POST /api/videos` | admin | `{title, description?, accessMode?, allowedUserIds?}` | `201 {videoId, uploadEndpoint:"/api/uploads"}` creates `draft` video | `400` |
| `* /api/uploads/*` | cookie (admin) | tus protocol (`POST` create, `HEAD` offset, `PATCH` chunk). Metadata sent by client: `videoId`, `filename`, `filetype` | tus responses | `403` if not owner of `videoId` |
| `GET /api/videos` | cookie | `?q=&status=&page=1&limit=20` | `200 {items:[{id,title,status,durationSec,thumbnail?,progress}], total}` viewers only see videos they may access | — |
| `GET /api/videos/:id` | cookie | — | `200 {video}` (no encryption info ever returned) | `403`, `404` |
| `GET /api/videos/:id/status` | cookie (owner/admin) | — | `200 {status, pipeline[], renditions[], ai{}}`. Client polls every 2s | `404` |
| `PATCH /api/videos/:id` | admin | `{title?, description?, accessMode?, allowedUserIds?}` | `200 {video}` | `403`, `404` |
| `DELETE /api/videos/:id` | admin | — | `204`, deletes DB docs + `data/videos/<id>` | `404` |
| `POST /api/videos/:id/reprocess` | admin | `{from?: 'probe'|'transcribe'}` | `202 {status:'processing'}` | `409 ALREADY_PROCESSING` |

**tus hooks (server side, in `src/routes/uploads.js`)**
- `onUploadCreate`: verify cookie JWT is admin, `videoId` metadata exists and belongs to user, file size under `MAX_UPLOAD_GB`. Set `video.status='uploading'`, save `source.tusId`.
- `onUploadFinish`: move file to `data/videos/<id>/source.<ext>`, set `video.status='uploaded'`, enqueue `probe` job on `video` queue.

### 7.3 Playback (sessions, token, heartbeat)

**`POST /api/videos/:id/playback`** — cookie auth

Request
```json
{ "deviceId": "b3c1c0d2-5f7a-4a1d-9a77-2f6b1c0e9a11" }
```
Success `200`
```json
{
  "sessionId": "66f0c8...",
  "token": "<playback JWT, 5 min>",
  "expiresInSec": 300,
  "manifestUrl": "/api/stream/66f0a1.../master.m3u8",
  "subtitlesUrl": "/api/stream/66f0a1.../subtitles.vtt",
  "resumeAt": 1834.2,
  "watermarkText": "ishtikhar@example.com · 66f0c8",
  "heartbeatEverySec": 15
}
```
Errors
- `403 NO_ACCESS` (not owner, not in allowlist)
- `409 VIDEO_NOT_READY`
- `409 DEVICE_LIMIT` with body `{ "error":{...}, "activeSessions":[{"sessionId","deviceLabel","startedAt","lastSeenSec"}] }`. Client shows "Stop other device" buttons
- `429` rate limited

Server steps: check access → verify status `ready` → count live sessions (`user:{uid}:sess`, drop dead ones whose `sess:{sid}` expired) → if same `deviceId` already has a session, reuse/replace it; else if count >= `user.maxDevices` → 409 (and write `device_limit_hits` counter) → create `PlaybackSession` doc → `SET sess:{sid}` TTL 45s → sign token.

**`POST /api/playback/:sid/heartbeat`**
```json
{ "positionSec": 120.4, "playing": true, "levelHeight": 720, "bufferedSec": 14.2 }
```
→ `200 { "ok": true, "token": "<new JWT or null>" }`. Refreshes Redis TTL, updates `lastPositionSec`, `maxPositionSec`, `watchedSec`, upserts `WatchProgress`. Returns a fresh token when less than 60s are left on the current one. `410 SESSION_ENDED` if the session was kicked/expired (player must stop).

**`POST /api/playback/:sid/events`** — batch analytics
```json
{ "events": [ { "type": "seek", "t": 300.1, "ts": "2026-12-14T10:00:00Z" },
              { "type": "quality_change", "t": 310, "data": { "fromLevel": 1, "toLevel": 2 } } ] }
```
→ `202`. Max 50 events per call. Server overrides `userId/videoId` from the session.

**`POST /api/playback/:sid/end`** → `204`. Marks `endedAt`, `endReason:'ended'`, removes Redis keys, runs end-of-session flag rules.

**`GET /api/playback/sessions`** → `200 { sessions:[…active sessions of current user…] }`
**`DELETE /api/playback/sessions/:sid`** → `204`. User kicks one of their own devices (`endReason:'kicked'`).
**`GET /api/videos/:id/progress`** → `200 { positionSec, durationSec, completed }`

### 7.4 Stream (token guarded, no cookie needed)

All require `Authorization: Bearer <playback token>`, URL `:videoId` must equal token `vid`, and `sess:{sid}` must exist in Redis. Every call increments `segcount:{sid}`.

| Method + Path | Returns |
|---|---|
| `GET /api/stream/:videoId/master.m3u8` | Master playlist (`application/vnd.apple.mpegurl`) |
| `GET /api/stream/:videoId/:rendition/index.m3u8` | Variant playlist (contains `#EXT-X-KEY` pointing to `/api/stream/:videoId/key`) |
| `GET /api/stream/:videoId/:rendition/:segment` | Encrypted `.ts` segment |
| `GET /api/stream/:videoId/key` | 16 raw bytes (`application/octet-stream`, `Cache-Control: no-store`) |
| `GET /api/stream/:videoId/subtitles.vtt` | WebVTT (also guarded; `<track>` loads via blob URL fetched with the header) |

Errors: `401 TOKEN_INVALID`, `401 TOKEN_EXPIRED`, `403 TOKEN_VIDEO_MISMATCH`, `410 SESSION_ENDED`, `404`.
Path safety: `rendition` must match `^(360p|480p|720p|1080p)$` and `segment` must match `^seg_\d{5}\.ts$` (blocks `../`).

### 7.5 AI

| Method + Path | Auth | Body / Query | Success |
|---|---|---|---|
| `GET /api/videos/:id/transcript` | cookie + access | — | `200 {language, segments:[{start,end,text}]}` |
| `GET /api/videos/:id/chapters` | cookie + access | — | `200 {chapters:[{title,startSec,endSec}]}` |
| `GET /api/videos/:id/search` | cookie + access | `?q=where are closures explained&k=5` | `200 {results:[{start,end,text,score}]}` |
| `GET /api/search` | cookie | `?q=...&k=10` | `200 {results:[{videoId,title,start,end,text,score}]}` only over videos user may access |
| `POST /api/videos/:id/ask` | cookie + access | `{question}` | `200 {answer, citations:[{start,end,text}]}` |

Errors: `409 AI_NOT_READY` (embeddings not done yet), `429` (LLM free-tier limit, show friendly message), `502 LLM_FAILED`.

Example `ask` response
```json
{
  "answer": "Closures are explained around 01:17:34, where the instructor shows a counter function keeping access to its outer variable [01:17:34].",
  "citations": [ { "start": 4654.2, "end": 4684.0, "text": "…closures preserve access to the lexical environment…" } ]
}
```

### 7.6 Admin and analytics

| Method + Path | Auth | Success |
|---|---|---|
| `GET /api/admin/videos/:id/analytics` | admin | `200 {views, uniqueViewers, watchTimeSec, avgWatchPct, completionRate, qualityDistribution:{"360p":12,"720p":55,...}, retention:[{bucketPct:0,viewers:10},{bucketPct:10,viewers:9},…], bufferEvents, errors}` |
| `GET /api/admin/flags` | admin | `?videoId=&reviewed=false` → `200 {items:[SecurityFlag]}` |
| `PATCH /api/admin/flags/:id` | admin | `{reviewed:true}` → `200` |
| `POST /api/admin/videos/:id/security-summary` | admin | `200 {summary, flagCount}` LLM-written plain-English summary of the last 7 days of flags |
| `GET /api/admin/queues` | admin | `200 {video:{waiting,active,completed,failed}, ai:{…}}` (from BullMQ `getJobCounts`) |
| `GET /api/health` | none | `200 {ok:true, mongo:true, redis:true, ffmpeg:true}` |

---

## 8. Upload design (resumable)

1. Admin creates video (`POST /api/videos`) → gets `videoId`.
2. Browser uses `tus-js-client`: `endpoint:'/api/uploads'`, `chunkSize: 8MB`, `retryDelays:[0,1000,3000,5000,10000]`, `metadata:{videoId, filename, filetype}`, `storeFingerprintForResuming:true`.
3. On network loss the client retries automatically. After browser close, `findPreviousUploads()` + `resumeFromPreviousUpload()` continues from the stored offset.
4. `@tus/server` with `FileStore({directory: data/uploads})` is mounted at `/api/uploads` with `server.handle(req,res)`. If you later run behind a proxy, disable request buffering.
5. `onUploadFinish` → move file, enqueue `probe`.

Demo for the video: upload an 8GB file, disable Wi-Fi at ~40%, re-enable, watch the progress bar continue (not restart).

---

## 9. Processing pipeline (BullMQ)

### Queues and jobs

| Queue | Job name | Concurrency | What it does |
|---|---|---|---|
| `video` | `probe` | 2 | `ffprobe` → fill `probe`, validate (has video stream, duration > 0), pick renditions, create encryption key, create **flow**: parent `finalize`, children `rendition` x N |
| `video` | `rendition` | **1 per worker process** | Encode one rendition to encrypted HLS. FFmpeg already uses all CPU cores, so scale by running more worker processes, not by raising concurrency |
| `video` | `finalize` | 2 | Runs only after all children succeeded (FlowProducer). Writes `master.m3u8`, sets `status='ready'`, deletes temp key files, enqueues `transcribe` |
| `ai` | `transcribe` | 1 | Extract 16kHz mono WAV, run whisper, save `Transcript` + `subtitles.vtt`, enqueue `embed` |
| `ai` | `embed` | 1 | Chunk transcript, embed chunks, save `Chunk` docs, enqueue `chapters` |
| `ai` | `chapters` | 1 | LLM chapter titles, save to `video.chapters` |

Defaults for all jobs: `attempts: 3`, `backoff: {type:'exponential', delay: 5000}`, `removeOnComplete: {age: 3600}`, `removeOnFail: false` (so you can inspect). Modern BullMQ does not need a `QueueScheduler`.

Each job updates `video.pipeline[]` (`running` → `done`/`failed`). On final failure the worker's `failed` handler sets `video.status='failed'` + `error`.

### Ladder rules
```
renditions = [
  { name:'360p',  h:360,  v:800,  a:96  },
  { name:'480p',  h:480,  v:1400, a:128 },
  { name:'720p',  h:720,  v:2800, a:128 },
  { name:'1080p', h:1080, v:5000, a:128 },
]
keep only those with h <= source height   (if source is 480p → 360p + 480p; always keep at least one)
```
Width = `-2` (auto, even number) to keep aspect ratio.

### FFmpeg commands

Probe
```bash
ffprobe -v error -print_format json -show_format -show_streams source.mp4
```

One encrypted rendition (run per rendition job)
```bash
ffmpeg -y -i source.mp4 \
  -vf scale=-2:720 \
  -c:v libx264 -preset veryfast -profile:v main \
  -b:v 2800k -maxrate 2996k -bufsize 4200k \
  -g 144 -keyint_min 144 -sc_threshold 0 \
  -c:a aac -b:a 128k -ac 2 \
  -hls_time 6 -hls_playlist_type vod \
  -hls_key_info_file /tmp/<videoId>/enc.keyinfo \
  -hls_segment_filename data/videos/<videoId>/720p/seg_%05d.ts \
  data/videos/<videoId>/720p/index.m3u8
```
- `-g 144` with 24 fps = keyframe every 6s so segment boundaries land on keyframes (use `fps * 6`; compute from `probe.fps`).
- `enc.keyinfo` (3 lines): line 1 = key URI written into playlist: `/api/stream/<videoId>/key`; line 2 = local path of the temp key file; line 3 = optional IV (hex). The temp key file is recreated from the DB (decrypt `keyEnc`) before encoding and deleted in a `finally` block.

Progress: parse FFmpeg stderr `time=HH:MM:SS.xx`, divide by `probe.durationSec`, call `job.updateProgress(pct)` and write `renditions[i].progress` at most once every 2s.

Master playlist (written by Node in `finalize`)
```
#EXTM3U
#EXT-X-VERSION:3
#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=640x360
360p/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=1600000,RESOLUTION=854x480
480p/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720
720p/index.m3u8
```
`BANDWIDTH` = (video + audio bitrate) * 1000 * 1.1 overhead.

Audio for AI
```bash
ffmpeg -y -i source.mp4 -vn -ar 16000 -ac 1 -c:a pcm_s16le data/videos/<videoId>/audio.wav
```

### Files on disk
```
data/videos/<videoId>/
  source.mp4
  audio.wav
  master.m3u8
  360p/index.m3u8  360p/seg_00001.ts ...
  480p/ ...  720p/ ...  1080p/ ...
  subtitles.vtt
```
The source file is kept (needed for `reprocess`). Delete it only if the admin chooses "remove source" (optional).

---

## 10. AI design

### 10.1 Transcription (`services/whisper.js`)
- `nodejs-whisper`, model `base.en` (or `small` for better accuracy; `tiny.en` for fast dev). It runs on CPU, so develop on 5-10 minute videos and only test long videos once.
- Output: segments `{start,end,text}` + `.vtt`. Save as `Transcript`.
- Language: English first. Later set `language:'auto'`.

### 10.2 Chunking
- Walk segments, group until ~30 seconds / ~120 words, with ~5s overlap into the next chunk.
- Each chunk keeps `startSec`, `endSec` (used for "jump to timestamp").

### 10.3 Embeddings (`services/embeddings.js`)
- `pipeline('feature-extraction','Xenova/all-MiniLM-L6-v2')` from `@huggingface/transformers`, options `{pooling:'mean', normalize:true}` → 384 numbers per chunk.
- Normalised vectors → cosine similarity = dot product. Load once at worker start (first load downloads the model).
- Search: embed the query → load all chunks of the video (a 1h lecture is about 120-250 chunks) → compute dot products in Node → top K. For cross-library search, limit to accessible `videoId`s. This is simple and fast enough up to tens of thousands of chunks. Upgrade path (not needed now): Atlas Vector Search index (`$vectorSearch`).
- **Hybrid (stretch):** also run a MongoDB `$text` search on `chunks.text`, then merge the two ranked lists with Reciprocal Rank Fusion: `score = Σ 1/(60 + rank)`.

### 10.4 Q&A (RAG) — `POST /api/videos/:id/ask`
1. Embed question → top 5 chunks.
2. Prompt:
```
You answer questions about one video using ONLY the transcript excerpts below.
If the answer is not in the excerpts, say you could not find it in this video.
Cite timestamps like [mm:ss] after each claim.

EXCERPTS:
[01:17:34] ...text...
[00:12:05] ...text...

QUESTION: <question>
```
3. Return `answer` + `citations` (the chunks that were sent). The client turns `[mm:ss]` into buttons that seek the player.

### 10.5 Chapters
- Take transcript windows of ~5 minutes → ask LLM: "Return JSON `{title}` (max 6 words) for this part". Validate with a JSON parse; on failure retry once, then fall back to the first sentence of the window.
- Store `[{title,startSec,endSec}]`. Player shows markers.

### 10.6 Suspicious playback summary
Rules (run on session end + by a cron-like call every 10 minutes in the API process, simple `setInterval`):

| Rule | Trigger | Severity |
|---|---|---|
| `many_sessions` | > 10 sessions created by one user in 1h | medium |
| `many_devices` | > 3 distinct `deviceId` or > 3 distinct IP for one user in 1h | high |
| `segment_scraping` | segment requests per second of watched time above 3x the expected (`segcount` vs `watchedSec / 6`) | high |
| `token_ip_mismatch` | stream request IP differs from IP used to create the session | medium |
| `device_limit_hits` | 5+ `409 DEVICE_LIMIT` in 1h | low |

The admin button calls the LLM with the raw flag JSON for the last 7 days and returns a short paragraph with who, what, and what to check. Rules decide, the LLM only explains.

### 10.7 LLM provider switch (`services/llm.js`)
`LLM_PROVIDER=gemini|ollama`. One function: `generate(prompt, {json?: boolean}) → string`. Free-tier limits and model names change, so set `GEMINI_MODEL` in `.env` from what AI Studio currently offers. Catch 429 and return a clear message instead of crashing the worker (retry with backoff in BullMQ).

---

## 11. Playback security design

### Threat model (what we defend, honestly)
| Threat | Defense | Residual risk |
|---|---|---|
| Someone downloads the `.ts` files or shares the playlist URL | Segments are AES-128 encrypted. Key and every playlist/segment need a valid session token | A logged-in viewer with dev-tools can still capture while a session is alive |
| Link sharing | Token is short lived (5 min) and tied to `sid`; session dies 45s after heartbeats stop | — |
| Account sharing | Max devices, heartbeat, `many_devices` flag | Can't stop two friends watching at different times |
| Scraping all segments quickly | `segcount` rule + rate limit | Slow scraping still looks like normal watching |
| Screen recording / leak | Viewer-specific moving watermark (email + session) → traceable | A watermark deters, it doesn't prevent |
| Path traversal / IDOR | Strict regex on params, access check on every playback request | — |

**Be honest on the resume and in interviews:** this is AES-128 HLS with tokenised key delivery, the same approach many smaller platforms use. It is *not* hardware DRM (Widevine / FairPlay). The watermark here is a client-side overlay (deterrent + traceability), not a burned-in per-viewer re-encode.

### Token details
- Playback JWT, HS256, secret `PLAYBACK_SECRET` (different from the login secret).
- Claims: `sub` (userId), `vid`, `sid`, `did` (deviceId), `iat`, `exp` = +300s.
- Verification order in `requirePlaybackToken` (`src/middleware/playbackToken.js`): signature + exp → `vid` equals URL → `GET sess:{sid}` exists → (flag only) IP match.
- Refresh: heartbeat response includes a new token when < 60s left; `hls.js` reads the latest token from a ref on every request via `xhrSetup`.

### Key protection
- One random 16-byte key per video, generated in `probe`. Stored as AES-256-GCM ciphertext using `MASTER_KEY` (32 bytes from env). Never returned by any JSON endpoint.
- Plain key exists only: (a) in a temp file during a rendition encode, deleted in `finally`; (b) in memory while serving `/key`.

### Watermark
`Watermark.jsx` draws absolutely positioned text over the video (email + short session id, 40% opacity) and moves it to a new random position every ~20 seconds. Also re-renders if removed (a `MutationObserver` re-adds it). Keep it small; it is a deterrent.

### Device control
- `deviceId` = random UUID in `localStorage`.
- Limit = `user.maxDevices` (default 2). Same `deviceId` starting a new playback replaces its old session. Different device over the limit → `409 DEVICE_LIMIT` with the list so the user can stop one.
- Heartbeat every 15s, TTL 45s: a closed tab frees the slot automatically within 45 seconds.

---

## 12. Analytics

Collected from heartbeat + events. Computed on demand with Mongo aggregation (no separate pipeline).

- **Views:** count of sessions with `watchedSec >= 10`.
- **Watch time:** sum of `watchedSec`.
- **Retention curve:** split duration into 10 buckets; for each bucket count sessions with `maxPositionSec` past the bucket start.
- **Quality distribution:** count `quality_change` target levels + heartbeat `levelHeight`.
- **Buffer ratio:** sum `buffer.bufferMs` / watch time.
- **Resume:** `WatchProgress` per user, `completed` at 95%.

---

## 13. Config (`.env.example`)

```
PORT=4000
MONGO_URL=mongodb://localhost:27017/securestream
REDIS_URL=redis://localhost:6379
JWT_SECRET=change-me
PLAYBACK_SECRET=change-me-too
MASTER_KEY=<64 hex chars = 32 bytes>
MAX_UPLOAD_GB=10
DATA_DIR=./data                # relative to the repo root (config/index.js resolves it)
WHISPER_MODEL=base.en
LLM_PROVIDER=gemini            # or ollama
GEMINI_API_KEY=
GEMINI_MODEL=                  # pick a current free model from AI Studio
OLLAMA_URL=http://localhost:11434
OLLAMA_MODEL=
```

`docker-compose.yml` (only 2 services)
```yaml
services:
  mongo:
    image: mongo:7
    ports: ["27017:27017"]
    volumes: ["mongo_data:/data/db"]
  redis:
    image: redis:7-alpine
    ports: ["6379:6379"]
volumes:
  mongo_data:
```

Run commands
```
docker compose up -d
cd server && npm run dev       # API on :4000  (node --watch server.js)
cd server && npm run worker    # run in 2-3 terminals to demo scaling  (node worker.js)
cd client && npm run dev       # UI on :5173 (proxy /api → :4000)
```

---

## 14. Error handling rules

- Every route wrapped in one `asyncHandler`; one `errorHandler` returns the `{error:{code,message}}` shape.
- Validation with `zod` on every body/query.
- Worker jobs are idempotent: re-running `rendition` deletes the old folder for that rendition first; `embed` deletes old chunks for the video first.
- Never log tokens, keys, or passwords.
- Delete video = delete DB docs + disk folder + Redis session keys.

---

## 15. Testing and measurement (what you will show on resume)

Keep tests few but meaningful (`vitest`):
1. Token: expired token rejected, wrong `vid` rejected.
2. Device limit: 3rd device gets 409, same device replaces its session.
3. Path safety: `../` segment name rejected.
4. Chunker: output chunks have increasing times and overlap.
5. Cosine search: known query returns the expected chunk.

Benchmarks to record in README:
| Metric | How to measure | Target |
|---|---|---|
| Resumable upload | 8GB file, cut network at ~40%, resume | resumes from offset, total time recorded |
| Renditions per video | count in `renditions[]` | 3-4 |
| Worker scaling | encode same 10 min video with 1, 2, 3 worker processes | show time dropping |
| Startup time | time from clicking play to first frame on localhost | under 2s (say "localhost", not "CDN") |
| Search quality | 10 hand-made questions, how many top-3 hits land within 30s of the true answer | report the number |
| Security | curl a `.ts` without token → 401; with another video's token → 403; after session end → 410 | all pass |

---

## 16. Non-goals (to keep scope honest)

DASH, DRM (Widevine/FairPlay), live streaming, CDN deployment, payments, multi-tenant organisations, thumbnails sprite sheets (a single poster frame via `ffmpeg -ss 5 -frames:v 1` is enough), microservices. Mention these as "future work" in the README.
