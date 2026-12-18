// ─── Load environment variables first ──────────────────────────────────
import dotenv from "dotenv";
dotenv.config();

import express from "express";
import cors from "cors";
import prisma from "./config/prisma.js";

import { startMySchemeCron } from "./ingestion/jobs/myschemeCron.js";
import { warmCandidateCache } from "./services/ai/recommendation/recommendationService.js";
import { preloadInference } from "./services/ai/inferenceClient.js";
import { preloadReranker } from "./services/ai/recommendation/reranker.js";

import schemeRoutes from "./routes/schemeRoutes.js";
import aiRoutes from "./routes/aiRoutes.js";
import authRoutes from "./routes/authRoutes.js";
import bookmarkRoutes from "./routes/bookmarkRoutes.js";

import { apiLimiter } from "./middleware/rateLimiter.js";

// ─── Validate required environment variables ────────────────────────────
const requiredEnvVars = [
  "DATABASE_URL",
  "JWT_SECRET",
  "GROQ_API_KEY",
  "MYSCHEME_API_KEY",
];

const missing = requiredEnvVars.filter((key) => !process.env[key]);

if (missing.length > 0) {
  console.error(
    `❌ Missing required environment variables: ${missing.join(", ")}`
  );
  process.exit(1);
}

// ─── Express app ────────────────────────────────────────────────────────
const app = express();

app.set("trust proxy", 1);

// ─── Allowed Frontend Origins ───────────────────────────────────────────
const allowedOrigins = new Set([
  "https://scheme-companion.vercel.app",

  // Local development
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  ...(process.env.CORS_ORIGINS || "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
]);

const isAllowedOrigin = (origin) => {
  if (allowedOrigins.has(origin)) return true;

  // Allow Vercel preview deployments for this project, but not arbitrary Vercel apps.
  return /^https:\/\/scheme-companion(?:-[a-z0-9-]+)?\.vercel\.app$/i.test(origin);
};

// ─── CORS ────────────────────────────────────────────────────────────────
app.use(
  cors({
    origin: function (origin, callback) {
      // Allow requests without an origin
      if (!origin) {
        return callback(null, true);
      }

      if (isAllowedOrigin(origin)) {
        return callback(null, true);
      }

      console.warn(`🚫 CORS blocked origin: ${origin}`);
      return callback(new Error("CORS Policy Violation"));
    },

    methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],

    allowedHeaders: [
      "Content-Type",
      "Authorization",
    ],

    credentials: true,

    optionsSuccessStatus: 204,
  })
);

// ─── Body Parser ─────────────────────────────────────────────────────────
app.use(express.json());

// ─── Rate Limiter ───────────────────────────────────────────────────────
app.use(apiLimiter);

// ─── Request Logger (only in development) ──────────────────────────────
if (process.env.NODE_ENV !== "production") {
  app.use((req, res, next) => {
    console.log(
      `🔥 [${new Date().toISOString()}] REQUEST: ${req.method} ${req.url}`
    );
    next();
  });
}

// ─── Routes ─────────────────────────────────────────────────────────────
app.use("/api/schemes", schemeRoutes);
app.use("/api/ai", aiRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/bookmarks", bookmarkRoutes);

// ─── Health Check ───────────────────────────────────────────────────────
app.get("/", (req, res) => {
  res.status(200).json({
    status: "healthy",
    service: "Scheme Companion API Core",
  });
});

// ─── Global Error Handler ───────────────────────────────────────────────
app.use((err, req, res, next) => {
  console.error("🛑 Unhandled Core Pipeline Crash:", err.stack);

  res.status(err.status || 500).json({
    success: false,
    error:
      process.env.NODE_ENV === "production"
        ? "Internal Server Error"
        : err.message,
  });
});

// ─── Start Cron Scheduler ───────────────────────────────────────────────
// When enabled, the cron is started AFTER the boot warm/preload chain in
// app.listen below. Starting the stale-sync immediately at boot makes the
// catalog sync (5k+ enrichments) compete with the model preload for CPU and
// memory on small instances, starving the first AI requests.
if (process.env.ENABLE_CRON !== "true") {
  console.log(
    "⏸️ Cron is disabled (set ENABLE_CRON=true to enable)"
  );
}

// ─── Start Server ───────────────────────────────────────────────────────
const PORT = process.env.PORT || 5000;

// Supabase may retire idle pooled connections. Probe periodically and ask
// Prisma to reconnect after a dropped connection so the API can recover.
const startDatabaseKeepalive = () => {
  let checking = false;
  let databaseAvailable = true;

  const checkConnection = async () => {
    if (checking) return;
    checking = true;
    try {
      await prisma.$queryRaw`SELECT 1`;
      if (!databaseAvailable) console.log("✅ Database connection restored");
      databaseAvailable = true;
    } catch (error) {
      if (databaseAvailable) {
        console.warn("⚠️ Database connection dropped; attempting reconnect:", error.message);
      }
      databaseAvailable = false;

      try {
        await prisma.$connect();
        await prisma.$queryRaw`SELECT 1`;
        databaseAvailable = true;
        console.log("✅ Database connection restored");
      } catch (reconnectError) {
        console.warn("⚠️ Database reconnect failed; will retry:", reconnectError.message);
      }
    } finally {
      checking = false;
    }
  };

  const timer = setInterval(checkConnection, 30000);
  timer.unref();
};

app.listen(PORT, "0.0.0.0", () => {
  console.log(`🚀 Server running on port ${PORT}`);
  startDatabaseKeepalive();
  // Warm the catalogue, then preload both AI models sequentially. Loading
  // them here (off the request path) keeps the first AI request fast and
  // avoids a long event-loop block mid-request on small instances.
  void warmCandidateCache()
    .then(async () => {
      try {
        await preloadInference({ embedding: true, reranker: false });
        console.log("🤖 Embedding model preloaded.");
      } catch (err) {
        console.warn("⚠️ Embedding preload skipped:", err.message);
      }
      try {
        await preloadReranker();
        console.log("🤖 Reranker preloaded.");
      } catch (err) {
        console.warn("⚠️ Reranker preload skipped:", err.message);
      }
    })
    .catch((err) => console.warn("⚠️ Model preload chain failed:", err.message))
    .finally(() => {
      // Start the scheduler (and its stale-boot-sync) only once the catalogue
      // is warm and both models are resident, so boot work never overlaps.
      if (process.env.ENABLE_CRON === "true") {
        console.log("⏰ Cron enabled – starting scheduler...");
        startMySchemeCron();
      }
    });
});
