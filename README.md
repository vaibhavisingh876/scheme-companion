# Scheme Companion

Scheme Companion is an AI-powered web application that helps users discover Indian government welfare schemes based on their personal profile and natural-language requirements.

The application combines large language models, semantic search, eligibility filtering, and a PostgreSQL-backed scheme database to provide relevant and personalized scheme recommendations.

## Live Demo

https://scheme-companion.vercel.app/

For a custom frontend domain, add its origin to the backend's `CORS_ORIGINS`
environment variable as a comma-separated list (for example,
`https://app.example.com,https://staging.example.com`). The backend also allows
this project's Vercel preview deployments.

## Overview

Finding the right government scheme can be difficult because users often do not know the exact scheme name or the eligibility criteria they need to search for.

Scheme Companion allows users to describe their situation in natural language, for example:

> I am a student from Uttar Pradesh looking for scholarship schemes.

The system extracts relevant information from the user's message, retrieves candidates with semantic and PostgreSQL full-text search, fuses and reranks them, then verifies persisted per-scheme eligibility rules against the profile.

The application supports both English and Hinglish queries.

## Features

* Natural-language scheme discovery
* English and Hinglish profile extraction
* AI-powered personalized recommendations
* Semantic similarity search using text embeddings
* Eligibility-based filtering
* State, gender, education, income and caste filtering
* Occupation-aware recommendations
* Intent- and purpose-aware filtering for targeted requests
* Rate-limited API endpoints
* Duplicate removal
* Scheme bookmarking for authenticated users
* PostgreSQL database with Prisma ORM
* MyScheme data ingestion and synchronization
* Automatic generation of missing scheme embeddings after synchronization
* Responsive React frontend with React Router pages (landing, AI search, saved schemes, auth, scheme details)

## How It Works

The recommendation flow can be summarized as:

```text
User query -> Groq profile extraction -> MiniLM query embedding
     |                                      |
     +------ PostgreSQL full-text search ---+
                        |
          RRF fusion (up to 200 candidates)
                        |
       Cross-encoder rerank (top 50 only)
                        |
        Intent / domain filters + dedupe
                        |
  Persisted eligibility rules on Scheme (reuse / on-demand / queue)
                        |
     Deterministic match / no-match / unknown
                        |
      Eligibility-first ranking (up to 20)
```

## AI Recommendation Pipeline

### 1. Profile Extraction

The user can provide an unstructured query instead of manually filling a form.

For example:

```text
I am a 21 year old student from Delhi from an OBC family.
I want financial assistance for higher education.
```

The backend sends the natural-language input to a Groq-powered LLM which extracts structured information such as:

* Age
* Gender
* State
* Occupation
* Education level
* Income
* Caste category
* Primary intent

The extracted profile is then validated before being used by the recommendation system.

### 2. Query Construction

The structured profile and original user message are converted into a searchable text representation.

This allows the recommendation system to consider both explicit profile information and the user's original intent.

### 3. Hybrid Retrieval and Reranking

Scheme Companion uses the `Xenova/all-MiniLM-L6-v2` embedding model to convert query and scheme text into numerical vectors.

The system calculates cosine similarity between the user's query embedding and stored scheme embeddings. In parallel, PostgreSQL full-text search matches scheme names, eligibility text, descriptions, and benefits. Reciprocal Rank Fusion combines both ranked lists without comparing their raw scores.

This allows semantically related schemes to be discovered even when the user does not use the exact terminology present in the scheme data.

The fused candidate pool is reranked with the local `Xenova/ms-marco-MiniLM-L-6-v2` cross-encoder. It loads on first use and runs through the Transformers.js dependency already used for embeddings. Only the top 50 fused candidates are reranked; the remaining RRF tail is dropped rather than appended, so weakly relevant schemes cannot re-enter the shortlist. Set `RERANKER_ENABLED=false` to disable it or `RERANKER_MODEL` to select another compatible model. If model loading fails, recommendations fall back to the RRF ranking. Both the embedding and reranker models run in a worker thread, so inference never blocks other API requests, and reranking is capped by `RERANK_TIME_BUDGET_MS` (default 6000); candidates beyond the budget keep their RRF order.

### 4. Eligibility Filtering

Semantic similarity alone is not enough because a scheme may be highly relevant but still unavailable to a particular user.

The system therefore applies eligibility rules based on available scheme information, including:

* Age
* Income
* Gender
* Education
* Caste category
* State

Structured catalogue checks remove clear conflicts. Detailed rules are extracted by Groq from each scheme's raw eligibility text and persisted on the scheme row itself (`eligibilityRules` JSON plus `eligibilitySourceHash`, `eligibilityStatus`, model version, attempt, and timestamp columns). Rules exist only after Groq has actually been called for that scheme; bulk normalization never populates them.

The request path reuses persisted rules whose source hash still matches the current eligibility text. By default a bounded synchronous extraction warms one missing scheme (`ELIGIBILITY_ON_DEMAND_BATCH`, default 1) and the remainder join a paced background queue, so repeated requests and repeated users do not trigger repeat Groq calls. Validation happens before persistence; extraction failures are recorded as attempts and eventually stop retrying.

Tuning knobs: `ELIGIBILITY_ON_DEMAND=false` disables synchronous extraction, `ELIGIBILITY_ON_DEMAND_BATCH` (default 1), `ELIGIBILITY_ON_DEMAND_TIMEOUT_MS` (default 8000), `ELIGIBILITY_ON_DEMAND_MIN_INTERVAL_MS` (default 1000), `ELIGIBILITY_MIN_INTERVAL_MS` (default 20000, background pacing), `ELIGIBILITY_RETRY_COOLDOWN_MS` (default 1800000, retry window after exhausted attempts), `ELIGIBILITY_DAILY_LIMIT_PAUSE_MS` (default 900000, pause when Groq's daily token cap is reached), and `GROQ_ELIGIBILITY_MODEL` (defaults to `openai/gpt-oss-120b`).

When a scheme's eligibility text changes, its stored hash no longer matches and the rules are reset for re-extraction; unrelated updates (description, links, etc.) keep the existing rules.

Verification is deterministic. A scheme is labeled `match` only when a stated rule is confirmed; missing, ambiguous, or non-machine-checkable criteria produce `unknown` and are never treated as confirmed eligibility. Confirmed conflicts produce `no_match` and are excluded.

### 5. Eligibility-First Ranking

There is no composite scoring formula. Final order is:

```text
1. Exclude no_match
2. Confirmed match before unknown
3. Within each status group, cross-encoder score decides
4. Fall back to RRF order when the reranker is unavailable
```

The UI relevance percentage is display-only: it maps the cross-encoder logit through a sigmoid, or normalizes the RRF score when reranking is inactive.

### 6. Result Quality Controls

Before returning recommendations, the system also performs:

* Intent and domain filtering (study abroad, widow support, medical/cancer, loans, startup, etc.)
* Duplicate removal
* Eligibility-first ranking

The system returns up to 20 recommendations, or fewer when the shortlist is smaller.

### 7. Retrieval Quality

The pipeline is measured against 30 hand-labelled queries over the 5,276 active schemes in the catalogue (2026-12-10). Each query has a frozen profile, so the benchmark isolates retrieval and never calls Groq. The eval reuses the production state filter, vector ranking, keyword search, RRF, and reranker through shared modules rather than reimplementing them.

Results at top 5 (macro average over queries):

| Configuration | Hit@5 | Recall@5 | MRR@10 | nDCG@5 | Mean ms |
|---|---|---|---|---|---|
| Embeddings only | 73.3% | 44.3% | 0.563 | 0.424 | 21 |
| Keyword only | 66.7% | 37.4% | 0.535 | 0.370 | 362 |
| Hybrid RRF | 80.0% | 49.9% | 0.589 | 0.464 | 370 |
| Hybrid RRF + cross-encoder | **93.3%** | **61.2%** | **0.744** | **0.598** | 1,744 |

Reranking raises top-5 recall from 44.3% to 61.2% (+16.8 points) and Hit@5 from 73.3% to 93.3% (+20.0 points) over embeddings alone. Top-10 recall is 78.8%. The cost is latency: the cross-encoder adds roughly 1.4 seconds per query on this machine.

The numbers are reproducible with `npm run eval:retrieval` in `server/` against a populated database; the runner writes `server/eval/results/retrieval-latest.json` with per-query rankings. Labels are keyed by `externalId`, so they survive scheme ID changes.

## Data Source and Ingestion

Scheme data is collected from the MyScheme data source.

The backend contains an ingestion pipeline that:

1. Fetches scheme listings and detailed records
2. Retrieves detailed scheme information
3. Normalizes the data
4. Stores schemes in PostgreSQL
5. Tracks source metadata and synchronization state
6. Updates existing schemes when their source data changes
7. Generates embeddings for schemes that are missing them

A scheduled synchronization job runs periodically to keep the database updated.

## Tech Stack

### Frontend

* React
* Vite
* Tailwind CSS
* React Router
* Axios

### Backend

* Node.js
* Express.js
* Prisma
* PostgreSQL

### AI and Machine Learning

* Groq API
* `openai/gpt-oss-120b`
* `Xenova/all-MiniLM-L6-v2` embeddings (384 dimensions)
* `Xenova/ms-marco-MiniLM-L-6-v2` local cross-encoder reranking
* PostgreSQL full-text search and Reciprocal Rank Fusion
* Cosine similarity with separate eligibility verification
* Persisted per-scheme Groq eligibility rules stored on the Scheme row (JSON + source hash) with hash-based invalidation

### Authentication

* JWT-based authentication
* bcrypt password hashing

### Data and Background Processing

* MyScheme data source
* Prisma ORM
* node-cron

## Project Structure

```text
scheme-companion/
|
├── client/
│   ├── src/
│   │   ├── components/
│   │   ├── pages/
│   │   ├── services/
│   │   ├── context/
│   │   └── ...
│   ├── package.json
│   └── vite.config.js
│
├── server/
│   ├── src/
│   │   ├── config/          (Prisma client setup)
│   │   ├── controllers/
│   │   ├── routes/
│   │   ├── middleware/
│   │   ├── services/
│   │   │   └── ai/
│   │   │       ├── groqService.js
│   │   │       ├── embeddingService.js / embeddingModel.js
│   │   │       └── recommendation/   (retrieval, ranking, eligibility, ...)
│   │   ├── validators/
│   │   ├── ingestion/       (MyScheme sync, cron)
│   │   ├── cache/           (candidate snapshot data)
│   │   ├── scripts/         (setup:hybrid, warm:eligibility, backfill)
│   │   ├── utils/
│   │   └── index.js
│   │
│   ├── prisma/
│   │   ├── schema.prisma
│   │   └── migrations/
│   ├── test/                (Node test runner unit tests)
│   ├── eval/                (retrieval benchmark)
│   │
│   └── package.json
│
└── README.md
```

## Backend Architecture

The backend follows a layered architecture:

```text
Routes
  |
  v
Controllers
  |
  v
Services
  |
  +---- AI Services
  |
  +---- Filtering
  |
  +---- Ranking
  |
  +---- Database
  |
  v
Prisma / PostgreSQL
```

Routes handle incoming requests, controllers coordinate application logic, and services contain the recommendation, filtering, AI, and ingestion logic.

## API Endpoints

### General

| Method | Endpoint | Description        |
| ------ | -------- | ------------------ |
| GET    | `/`      | Health check       |

### Schemes

| Method | Endpoint       | Description                                        |
| ------ | -------------- | -------------------------------------------------- |
| GET    | `/api/schemes` | Fetch paginated active schemes (`page`, `limit`)   |

### AI

| Method | Endpoint                  | Description                                                                 |
| ------ | ------------------------- | --------------------------------------------------------------------------- |
| POST   | `/api/ai/extract-profile` | Run the recommendation pipeline for a `{ "message": "..." }` body; returns the extracted `profile`, ranked `schemes`, and `meta` |

### Authentication

| Method | Endpoint             | Description                   |
| ------ | -------------------- | ----------------------------- |
| POST   | `/api/auth/register` | Register a new user           |
| POST   | `/api/auth/login`    | Authenticate an existing user |

### Bookmarks

| Method | Endpoint                   | Description                            |
| ------ | -------------------------- | -------------------------------------- |
| GET    | `/api/bookmarks`           | Get the authenticated user's bookmarks |
| POST   | `/api/bookmarks`           | Save a scheme                          |
| DELETE | `/api/bookmarks/:schemeId` | Remove a saved scheme                  |

## Database

The application uses PostgreSQL with Prisma ORM.

The database contains models for core application entities such as:

* Users
* Schemes
* Bookmarks
* Scheme sources
* Raw scheme data
* Synchronization jobs

Scheme records contain the raw eligibility text, Groq-extracted eligibility rule columns (`eligibilityRules`, source hash, status, model version, attempts), and the searchable text and embeddings used by the recommendation system. There is no separate eligibility-rules table; the rules live on the Scheme row.

Bookmarks use a user-scheme relationship so that authenticated users can save and manage schemes.

## Authentication and Security

The application uses JWT-based authentication for protected operations.

Authentication flow:

```text
Register / Login
      |
      v
JWT Token
      |
      v
Client Storage
      |
      v
Authorization Header
      |
      v
JWT Verification Middleware
      |
      v
Protected Routes
```

Passwords are hashed before being stored.

Protected bookmark routes require a valid authentication token.

The backend also validates AI-extracted profile data before using it in the recommendation pipeline.

## Environment Variables

### Server

Create a `.env` file inside the `server` directory. The server exits on startup if any required variable is missing.

Required:

```env
DATABASE_URL=your_postgresql_connection_string
JWT_SECRET=your_jwt_secret
GROQ_API_KEY=your_groq_api_key
MYSCHEME_API_KEY=your_myscheme_api_key
```

Optional:

```env
PORT=5000
NODE_ENV=development
ENABLE_CRON=false                  # true enables the scheduled MyScheme sync (every 6 hours)
CORS_ORIGINS=https://app.example.com,https://staging.example.com

# Reranker (defaults shown)
RERANKER_ENABLED=true              # false disables the cross-encoder
RERANKER_MODEL=Xenova/ms-marco-MiniLM-L-6-v2
RERANK_INPUT=50                   # candidates sent to the cross-encoder
RERANK_BATCH_SIZE=16              # passages per inference round trip
RERANK_TIME_BUDGET_MS=6000        # cap reranking per request; remainder keeps RRF order (0 = no cap)
VECTOR_TOP_K=100
KEYWORD_TOP_K=100
CANDIDATE_POOL=200

# Groq (defaults shown)
GROQ_ELIGIBILITY_MODEL=openai/gpt-oss-120b
GROQ_BASE_URL=                     # only needed for a Groq-compatible proxy

# Eligibility extraction tuning (defaults shown)
ELIGIBILITY_ON_DEMAND=true
ELIGIBILITY_ON_DEMAND_BATCH=1
ELIGIBILITY_ON_DEMAND_TIMEOUT_MS=3000
ELIGIBILITY_ON_DEMAND_MIN_INTERVAL_MS=1000
ELIGIBILITY_MIN_INTERVAL_MS=20000
ELIGIBILITY_RETRY_COOLDOWN_MS=1800000
ELIGIBILITY_DAILY_LIMIT_PAUSE_MS=900000
ELIGIBILITY_REUSE_PREVIOUS_RULES=true
ELIGIBILITY_WARM_ENABLED=true
ELIGIBILITY_WARM_BATCH=100
```

### Client

Create a `.env` file inside the `client` directory.

```env
VITE_API_URL=http://localhost:5000/api
```

Do not commit real API keys, database credentials, or JWT secrets to the repository.

## Local Setup

### 1. Clone the repository

```bash
git clone https://github.com/vaibhavisingh876/scheme-companion.git
cd scheme-companion
```

### 2. Install frontend dependencies

```bash
cd client
npm install
```

### 3. Install backend dependencies

```bash
cd ../server
npm install
```

### 4. Configure environment variables

Create the required `.env` files in `client` and `server`.

### 5. Generate Prisma Client

```bash
npx prisma generate
```

### 6. Apply the database schema

```bash
npx prisma migrate deploy
npm run setup:hybrid
```

### 7. Start the backend

```bash
npm run dev
```

### 8. Start the frontend

Open another terminal:

```bash
cd client
npm run dev
```

The frontend will be available through the Vite development server.

## Useful Commands

### Frontend

```bash
cd client

npm install
npm run dev
npm run build
npm run lint
npm run preview
```

### Backend

```bash
cd server

npm install
npm run dev
npm start
npx prisma generate
npx prisma migrate deploy
npm run setup:hybrid
npm run warm:eligibility -- 100
npm test
npm run eval:retrieval
```

`npm start` applies reviewed Prisma migrations, then runs `setup:hybrid` to ensure the weighted PostgreSQL GIN full-text index before starting the server. The eligibility rule columns on `Scheme` are created by the Prisma migrations, not by the setup script. Eligibility warming makes Groq extraction calls, so run it deliberately and use a limit when evaluating; it fills `Scheme.eligibilityRules` opportunistically and never during bulk normalization.

`npm test` runs the backend unit suite with the Node.js test runner. It uses fake database and LLM adapters, so it does not need a live PostgreSQL instance or a Groq API key.

`npm run eval:retrieval` runs the retrieval benchmark against the live catalogue. It needs a populated database (`DATABASE_URL`) and the local embedding and reranker models; no Groq key is used. Pass `-- --queries q01,q02` for a subset, `-- --limit 5` for a smaller candidate sample, and `-- --out path.json` to change the output file. The run requires the reranker to be active and all gold labels to resolve; use `-- --allow-missing-labels` or `-- --allow-unreranked` to override those guards when debugging.

## Background Synchronization

The backend contains a scheduled MyScheme synchronization job.

The synchronization process is designed to periodically update scheme information and maintain the local database.

The cron configuration runs the synchronization every six hours when enabled (`ENABLE_CRON=true`). Each scheduled run also backfills embeddings for schemes that are missing them, refreshes the in-memory candidate cache, and runs a bounded eligibility-warm pass over pending schemes (`ELIGIBILITY_WARM_BATCH`, default 100 per run).

For local development, cron execution can be disabled through the environment configuration.

## Design Goals

Scheme Companion is designed around three main principles:

### Accessibility

Users should not need to know the exact name of a government scheme to find relevant assistance.

### Personalization

Recommendations should consider the user's individual circumstances rather than relying only on keyword matching.

### Reliability

AI-generated information is combined with structured eligibility rules and database-backed scheme information to reduce irrelevant recommendations.

## Future Improvements

Potential future improvements include:

* Improved multilingual support
* More detailed eligibility explanations
* Better recommendation feedback loops
* Additional government data sources
* Improved scheme freshness monitoring
* Advanced recommendation personalization
* Integration tests against a live database and Groq API
* Improved observability for ingestion and recommendation pipelines

## Deployment

The frontend is deployed on Vercel and the backend as a separate Node.js service with a PostgreSQL database.

**Frontend (Vercel)**

- Root directory: `client/`
- Build command: `npm run build` (Vite output)
- Environment variable: `VITE_API_URL` set to the backend URL including `/api` (for example `https://your-backend.example.com/api`)

**Backend (for example Render, or any Node.js host)**

- Root directory: `server/`
- Build command: `npm install` (the `postinstall` script runs `prisma generate`)
- Start command: `npm start` — applies Prisma migrations (`prisma migrate deploy`), ensures the full-text GIN index (`setup:hybrid`), then starts the server. Do not start with plain `node src/index.js` in production, or database migrations will be skipped and Scheme queries can fail on schema drift.
- Set all required environment variables listed above (`DATABASE_URL`, `JWT_SECRET`, `GROQ_API_KEY`, `MYSCHEME_API_KEY`) and `NODE_ENV=production`.
- The embedding and reranker models download from Hugging Face on first use, so the first AI request on a fresh instance is slow; on small instances (512 MB RAM) consider `RERANKER_ENABLED=false` to reduce memory use.

### Free-tier tuning (Render, 512 MB)

The embedding and cross-encoder models now run in a worker thread, so a slow AI
request no longer blocks the rest of the API. On a free instance the CPU is
still the bottleneck; these environment variables keep queries within seconds:

```env
RERANK_INPUT=30
RERANK_TIME_BUDGET_MS=4000
ELIGIBILITY_ON_DEMAND=false
```

- `ELIGIBILITY_ON_DEMAND=false` removes the synchronous Groq extraction from the
  request path; rules are still filled in by the paced background queue and are
  reused by later requests.
- `RERANKER_ENABLED=false` is the last resort: it removes the cross-encoder
  entirely (lowest latency, lower top-5 recall).
- The model cache lives under `node_modules`, so every deploy re-downloads the
  models on first use. An external keep-warm ping (for example a free cron
  service hitting `/` every 10 minutes) avoids Render's spin-down and the
  repeated cold start.

Production deployments require the appropriate environment variables and database configuration.

## License

This project is developed as a personal/academic software project.

## Author

Vaibhavi Singh


