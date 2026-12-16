# SecureStream — Flow Diagrams

Secure intelligent video infrastructure: **upload → transcode → protect → deliver → understand**.
This README is the visual map of the project. Details live in `ARCHITECTURE.md` (schemas, APIs) and `BUILD_PLAN.md` (6-week plan).

> Diagrams are written in Mermaid. They render automatically on GitHub, and in VS Code with a Mermaid preview extension.

**Contents**
1. [Big picture](#1-big-picture)
2. [Video status lifecycle](#2-video-status-lifecycle)
3. [Resumable upload flow](#3-resumable-upload-flow)
4. [Processing pipeline (queues and workers)](#4-processing-pipeline-queues-and-workers)
5. [Transcode job detail (one rendition)](#5-transcode-job-detail-one-rendition)
6. [Secure playback sequence](#6-secure-playback-sequence)
7. [Device limit and session lifecycle](#7-device-limit-and-session-lifecycle)
8. [Stream request guard (every m3u8, key, segment)](#8-stream-request-guard)
9. [Encryption key lifecycle](#9-encryption-key-lifecycle)
10. [AI ingestion pipeline](#10-ai-ingestion-pipeline)
11. [Semantic search flow](#11-semantic-search-flow)
12. [Video Q&A (RAG) flow](#12-video-qa-rag-flow)
13. [Analytics and heartbeat data flow](#13-analytics-and-heartbeat-data-flow)
14. [Suspicious playback detection flow](#14-suspicious-playback-detection-flow)
15. [Data model (ER diagram)](#15-data-model-er-diagram)
16. [Folder structure](#16-folder-structure)
17. [Run locally](#17-run-locally)

---

## 1. Big picture

```mermaid
flowchart LR
  subgraph Browser
    U["Upload page<br/>tus-js-client"]
    P["Player<br/>hls.js + watermark + heartbeat"]
    S["Search / Ask panel"]
    AD["Admin page"]
  end

  subgraph API["API server - Express :4000"]
    A1["auth, videos, ai, admin routes"]
    A2["tus endpoint<br/>/api/uploads"]
    A3["playback routes<br/>session + token + heartbeat"]
    A4["stream routes<br/>m3u8, ts, key, vtt"]
  end

  subgraph Workers["Worker processes - npm run worker x N"]
    W1["video queue<br/>probe, rendition, finalize"]
    W2["ai queue<br/>transcribe, embed, chapters"]
  end

  DB[("MongoDB")]
  R[("Redis<br/>BullMQ + live sessions")]
  FS[("data/ on disk<br/>uploads + HLS output")]
  LLM[["Gemini free tier / Ollama"]]

  U -->|"resumable PATCH"| A2 --> FS
  A2 -->|"onUploadFinish: enqueue probe"| R
  R --> W1
  W1 --> FS
  W1 --> DB
  W1 -->|"video ready: enqueue transcribe"| R
  R --> W2
  W2 --> DB
  W2 --> LLM
  P -->|"1. create playback session"| A3 --> R
  P -->|"2. token guarded GET"| A4 --> FS
  P -->|"heartbeat + events"| A3 --> DB
  S --> A1 --> DB
  A1 --> LLM
  AD --> A1
```

---

## 2. Video status lifecycle

```mermaid
stateDiagram-v2
  [*] --> draft: POST /api/videos
  draft --> uploading: tus upload created
  uploading --> uploaded: upload finished
  uploaded --> processing: probe job starts
  processing --> ready: finalize done
  uploading --> failed: error
  processing --> failed: job failed after 3 attempts
  failed --> processing: reprocess
  ready --> processing: reprocess
  ready --> [*]
```

AI steps (`transcript`, `embedding`, `chapters`) keep running after `ready`. The video is watchable while AI is still working.

---

## 3. Resumable upload flow

```mermaid
sequenceDiagram
  participant A as Admin browser
  participant API as API + tus server
  participant FS as data/uploads
  participant R as Redis queue

  A->>API: POST /api/videos {title}
  API-->>A: {videoId, uploadEndpoint}
  A->>API: tus POST create upload (metadata: videoId, filename)
  API->>API: onUploadCreate: admin? owner of videoId? size limit?
  API-->>A: 201 Location /api/uploads/id
  loop each 8 MB chunk
    A->>API: PATCH chunk (Upload-Offset)
    API->>FS: append bytes
    API-->>A: 204 new offset
  end
  Note over A,API: Network drops at 40 percent
  A--xAPI: connection lost
  A->>API: HEAD /api/uploads/id (after reconnect or after reopening browser)
  API-->>A: Upload-Offset = last saved byte
  A->>API: PATCH continues from that offset
  API->>API: onUploadFinish: move to data/videos/id/source.mp4
  API->>R: enqueue probe job
  API-->>A: upload complete, status = uploaded
```

---

## 4. Processing pipeline (queues and workers)

```mermaid
flowchart TD
  F["onUploadFinish"] --> PR

  subgraph VQ["Queue: video"]
    PR["probe<br/>ffprobe, validate, make AES key,<br/>choose renditions, create flow"]
    PR --> R1["rendition 360p"]
    PR --> R2["rendition 480p"]
    PR --> R3["rendition 720p"]
    PR --> R4["rendition 1080p<br/>only if source is 1080p or higher"]
    R1 --> FIN
    R2 --> FIN
    R3 --> FIN
    R4 --> FIN
    FIN["finalize<br/>runs only after ALL renditions are done<br/>write master.m3u8, status = ready"]
  end

  FIN --> TR

  subgraph AQ["Queue: ai"]
    TR["transcribe<br/>audio.wav, whisper, vtt"] --> EM["embed<br/>chunk + embeddings"] --> CH["chapters<br/>LLM titles"]
  end

  W1(["Worker A"]) -.takes jobs.-> VQ
  W2(["Worker B"]) -.takes jobs.-> VQ
  W3(["Worker C"]) -.takes jobs.-> VQ
```

Run `npm run worker` in 1, 2, 3 terminals and record the total encode time. That table goes in your README benchmarks.

### Retry and failure handling

```mermaid
flowchart LR
  J["Job runs"] --> OK{"Success?"}
  OK -- yes --> D["Mark pipeline step done"]
  OK -- no --> A{"Attempts left?<br/>max 3"}
  A -- yes --> B["Wait: exponential backoff<br/>5s, 10s, 20s"] --> J
  A -- no --> X["video.status = failed<br/>error message saved"]
  X --> RP["Admin: POST /reprocess"] --> J
```

---

## 5. Transcode job detail (one rendition)

```mermaid
flowchart TD
  S["rendition job starts"] --> C1["Delete old rendition folder<br/>(idempotent)"]
  C1 --> C2["Decrypt video key from DB<br/>using MASTER_KEY"]
  C2 --> C3["Write temp enc.key + enc.keyinfo"]
  C3 --> C4["Spawn ffmpeg<br/>scale, H.264 + AAC, 6s segments,<br/>keyframes aligned, AES-128 via hls_key_info_file"]
  C4 --> C5["Parse stderr time= to percent"]
  C5 --> C6["job.updateProgress and<br/>video.renditions progress every 2s"]
  C4 --> C7{"ffmpeg exit code 0?"}
  C7 -- yes --> C8["Rename status = done<br/>save segmentCount, sizeBytes"]
  C7 -- no --> C9["Throw error, BullMQ retries"]
  C8 --> C10["finally: delete temp key files"]
  C9 --> C10
```

---

## 6. Secure playback sequence

```mermaid
sequenceDiagram
  participant B as Browser (hls.js)
  participant API as API
  participant R as Redis
  participant FS as Disk

  B->>API: POST /api/videos/:id/playback {deviceId} (login cookie)
  API->>API: access check: owner, allowlist or any_logged_in
  API->>API: video status must be ready
  API->>R: live sessions for this user
  alt over device limit
    API-->>B: 409 DEVICE_LIMIT + list of active devices
  else allowed
    API->>R: SET sess:sid with 45s TTL
    API-->>B: sessionId, playback token (5 min), manifestUrl, watermarkText, resumeAt
  end

  B->>API: GET master.m3u8 (Authorization: Bearer token)
  API->>API: verify token and session alive
  API->>FS: read playlist
  API-->>B: master playlist
  B->>API: GET 720p/index.m3u8
  API-->>B: variant playlist with EXT-X-KEY
  B->>API: GET /key
  API-->>B: 16 raw key bytes (no-store)
  B->>API: GET segments seg_00001.ts ...
  API-->>B: encrypted segments
  Note over B: hls.js decrypts and plays

  loop every 15 seconds
    B->>API: POST heartbeat {position, playing, level}
    API->>R: refresh TTL of sess:sid
    API-->>B: ok + new token if less than 60s left
  end

  B->>API: POST /playback/:sid/end (sendBeacon on tab close)
  API->>R: delete session keys
```

---

## 7. Device limit and session lifecycle

```mermaid
flowchart TD
  S["POST /playback"] --> Q1{"Same deviceId<br/>already has a session?"}
  Q1 -- yes --> REP["Replace old session"] --> NEW
  Q1 -- no --> Q2{"Live sessions<br/>less than maxDevices?"}
  Q2 -- yes --> NEW["Create PlaybackSession<br/>SET sess:sid TTL 45s<br/>sign token"]
  Q2 -- no --> L["409 DEVICE_LIMIT<br/>count device_limit_hits"]
  L --> M["UI modal: Stop this device"]
  M --> K["DELETE /playback/sessions/:sid"]
  K --> S
```

```mermaid
stateDiagram-v2
  [*] --> Active: session created
  Active --> Active: heartbeat every 15s refreshes TTL
  Active --> Ended: user closes player (end)
  Active --> Expired: no heartbeat for 45s
  Active --> Kicked: user stops this device
  Ended --> [*]
  Expired --> [*]
  Kicked --> [*]
```

After `Ended`, `Expired` or `Kicked`: stream requests return **410 SESSION_ENDED** and the player must stop.

---

## 8. Stream request guard

Every playlist, key, subtitle and segment request goes through this check.

```mermaid
flowchart TD
  REQ["GET /api/stream/videoId/..."] --> H{"Authorization<br/>header present?"}
  H -- no --> E1["401 TOKEN_INVALID"]
  H -- yes --> V{"JWT signature<br/>and expiry valid?"}
  V -- no --> E2["401 TOKEN_INVALID or TOKEN_EXPIRED"]
  V -- yes --> M{"token.vid equals<br/>URL videoId?"}
  M -- no --> E3["403 TOKEN_VIDEO_MISMATCH"]
  M -- yes --> S{"Redis sess:sid<br/>exists?"}
  S -- no --> E4["410 SESSION_ENDED"]
  S -- yes --> P{"rendition and segment names<br/>match strict regex?"}
  P -- no --> E5["400 or 404"]
  P -- yes --> I["INCR segcount:sid<br/>check IP, flag if different"]
  I --> OK["Serve file from disk"]
```

---

## 9. Encryption key lifecycle

```mermaid
flowchart LR
  G["probe job<br/>random 16 byte key"] --> E["Encrypt with AES-256-GCM<br/>using MASTER_KEY from env"]
  E --> DB[("videos.encryption<br/>ciphertext, iv, tag")]
  DB --> D1["rendition job:<br/>decrypt to temp file"]
  D1 --> FF["ffmpeg encrypts segments"]
  FF --> DEL["delete temp file"]
  DB --> D2["GET /key:<br/>decrypt in memory"]
  D2 --> TOK{"valid token +<br/>live session?"}
  TOK -- yes --> SEND["send 16 raw bytes<br/>Cache-Control: no-store"]
  TOK -- no --> DENY["401 / 403 / 410"]
```

The key is never returned by any JSON endpoint and never stored on disk longer than one encode job.

---

## 10. AI ingestion pipeline

```mermaid
flowchart TD
  RD["Video ready"] --> T1["Extract audio<br/>16 kHz mono WAV"]
  T1 --> T2["Whisper on CPU<br/>segments with timestamps"]
  T2 --> T3[("transcripts<br/>segments")]
  T2 --> T4["subtitles.vtt"]
  T3 --> C1["Chunker<br/>about 30s windows, 5s overlap"]
  C1 --> C2["Embed each chunk<br/>MiniLM, 384 numbers, normalised"]
  C2 --> C3[("chunks<br/>text, start, end, embedding")]
  T3 --> H1["Split into 5 minute windows"]
  H1 --> H2["LLM: short chapter title per window"]
  H2 --> H3{"Valid JSON?"}
  H3 -- yes --> H4[("videos.chapters")]
  H3 -- no --> H5["Fallback: first sentence of window"] --> H4
```

---

## 11. Semantic search flow

```mermaid
flowchart LR
  Q["User types:<br/>where are closures explained?"] --> E["Embed query<br/>same MiniLM model"]
  E --> L["Load chunks of the video<br/>from MongoDB"]
  L --> S["Dot product with every chunk<br/>(cosine, vectors are normalised)"]
  S --> T["Top K chunks"]
  T --> R["Result list with mm:ss badges"]
  R --> C["Click result"]
  C --> J["video.currentTime = start<br/>player jumps to the moment"]
```

Optional hybrid upgrade (stretch week):

```mermaid
flowchart LR
  Q["Query"] --> V["Vector top K"]
  Q --> K["Mongo text search top K"]
  V --> F["Reciprocal Rank Fusion<br/>score = sum of 1 / (60 + rank)"]
  K --> F
  F --> OUT["Final ranked list"]
```

---

## 12. Video Q&A (RAG) flow

```mermaid
sequenceDiagram
  participant U as Viewer
  participant API as API
  participant DB as MongoDB chunks
  participant L as LLM (Gemini free / Ollama)

  U->>API: POST /videos/:id/ask {question}
  API->>API: embeddingStatus is done?
  API->>DB: load chunks, rank by similarity
  DB-->>API: top 5 chunks
  API->>API: sort excerpts by time, build prompt<br/>"answer ONLY from excerpts, cite [mm:ss]"
  API->>L: generate(prompt)
  alt LLM ok
    L-->>API: answer text with [mm:ss] markers
    API-->>U: {answer, citations}
    U->>U: click [mm:ss] button, player seeks
  else rate limited
    L-->>API: 429
    API-->>U: friendly message, try again later
  end
```

---

## 13. Analytics and heartbeat data flow

```mermaid
flowchart TD
  PL["Player events:<br/>play, pause, seek,<br/>quality_change, buffer, error, ended"] --> BQ["Client batches events<br/>every 10s"]
  BQ --> EP["POST /playback/:sid/events"]
  EP --> EV[("playbackEvents<br/>TTL 90 days")]

  HB["Heartbeat every 15s<br/>position, playing, level"] --> HP["POST /playback/:sid/heartbeat"]
  HP --> SE[("playbackSessions<br/>watchedSec, maxPositionSec")]
  HP --> WP[("watchProgress<br/>resume position")]

  EV --> AG["Mongo aggregation"]
  SE --> AG
  AG --> M1["Views, unique viewers"]
  AG --> M2["Watch time, completion rate"]
  AG --> M3["Retention curve: 10 buckets"]
  AG --> M4["Quality distribution, buffer ratio"]
  M1 --> ADM["Admin page"]
  M2 --> ADM
  M3 --> ADM
  M4 --> ADM

  WP --> RES["Next playback returns resumeAt<br/>player starts about 5s before last position"]
```

---

## 14. Suspicious playback detection flow

```mermaid
flowchart TD
  subgraph Signals
    S1["Sessions created per hour"]
    S2["Distinct deviceId / IP per hour"]
    S3["segcount vs watchedSec / 6"]
    S4["Request IP vs session IP"]
    S5["409 DEVICE_LIMIT count"]
  end

  S1 --> R1{"more than 10?"}
  S2 --> R2{"more than 3?"}
  S3 --> R3{"above 3x expected?"}
  S4 --> R4{"different IP?"}
  S5 --> R5{"5 or more?"}

  R1 -- yes --> F1["flag many_sessions - medium"]
  R2 -- yes --> F2["flag many_devices - high"]
  R3 -- yes --> F3["flag segment_scraping - high"]
  R4 -- yes --> F4["flag token_ip_mismatch - medium"]
  R5 -- yes --> F5["flag device_limit_hits - low"]

  F1 --> DB[("securityFlags<br/>with numbers in details")]
  F2 --> DB
  F3 --> DB
  F4 --> DB
  F5 --> DB

  DB --> ADM["Admin flags table<br/>mark reviewed"]
  DB --> SUM["Button: Security summary<br/>LLM explains last 7 days in plain English"]
```

Rules decide. The LLM only explains.

---

## 15. Data model (ER diagram)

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

  USER {
    ObjectId id
    string name
    string email
    string passwordHash
    string role
    number maxDevices
  }
  VIDEO {
    ObjectId id
    ObjectId ownerId
    string title
    string status
    string accessMode
    object probe
    array renditions
    object encryption
    object ai
    array chapters
    array pipeline
  }
  TRANSCRIPT {
    ObjectId videoId
    string language
    array segments
    string vttPath
  }
  CHUNK {
    ObjectId videoId
    number idx
    number startSec
    number endSec
    string text
    array embedding
  }
  PLAYBACK_SESSION {
    ObjectId id
    ObjectId userId
    ObjectId videoId
    string deviceId
    string ip
    number watchedSec
    number maxPositionSec
    string endReason
  }
  WATCH_PROGRESS {
    ObjectId userId
    ObjectId videoId
    number positionSec
    boolean completed
  }
  PLAYBACK_EVENT {
    ObjectId sessionId
    string type
    number t
    object data
  }
  SECURITY_FLAG {
    ObjectId videoId
    ObjectId userId
    string rule
    string severity
    object details
    boolean reviewed
  }
```

Redis (not in Mongo): `sess:{sid}` (45s TTL), `user:{uid}:sess`, `segcount:{sid}`, rate-limit counters, BullMQ queues.

---

## 16. Folder structure

```
securestream/
├─ docker-compose.yml              # mongo + redis only
├─ .env.example
├─ README.md                       # this file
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

Plain JavaScript (ES modules). `server.js` and `worker.js` are the only entry files, everything else lives in `src/`.

---

## 17. Run locally

```bash
docker compose up -d            # mongo + redis
cd server && npm run dev        # API on :4000
cd server && npm run worker     # run in 2-3 terminals to see scaling
cd client && npm run dev        # UI on :5173 (proxies /api to :4000)
```

Requirements: Node 20.19+, Docker, FFmpeg + ffprobe on PATH. Copy `.env.example` to `.env` and fill secrets.

### Honest limits (keep these in the final README)

- AES-128 HLS with tokenised key delivery. This is **not** hardware DRM (Widevine / FairPlay).
- The watermark is a client-side overlay: a deterrent and a way to trace leaks, not a burned-in per-viewer encode.
- Startup time numbers are from localhost, not a CDN.
- DASH, live streaming and CDN deployment are future work.
