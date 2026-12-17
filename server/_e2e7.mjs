const t1 = Date.now();
try {
  const r = await fetch("http://localhost:5007/api/ai/extract-profile", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: "I am a student from Bihar, need scholarship for college" }),
  });
  const b = await r.json().catch(() => ({}));
  console.log("AI", r.status, ((Date.now() - t1) / 1000).toFixed(1) + "s",
    "| schemes:", b.schemes?.length,
    "| rerankerActive:", b.meta?.rerankerActive,
    "| first:", b.schemes?.[0]?.name,
    "| err:", b.error || "-");
} catch (e) { console.log("AI ERR", e.message); }
