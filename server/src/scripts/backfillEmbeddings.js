// Backfills missing description/eligibility embeddings (e.g. after a sync
// resets them because the source text changed).
import dotenv from "dotenv";
dotenv.config();

const { updateMissingEmbeddings } = await import(
  "../services/ai/embeddingService.js"
);
const { default: prisma } = await import("../config/prisma.js");

await updateMissingEmbeddings();
await prisma.$disconnect();
process.exit(0);
