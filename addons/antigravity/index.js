// Antigravity addon: watches transcript.jsonl under ~/.gemini/antigravity*/brain/
// and reports live thinking, answers, tool work logs, questions, completion, errors, model, and CTX.
const { AntigravitySource } = require("./source");

const LIVE = new Set(["thinking", "writing", "running"]);

exports.activate = (ctx) => {
  const {
    brainDirs = "auto",
    staleSeconds = 180,
    toolLogs = true,
    showStepUpdates = false,
  } = ctx.settings;

  const src = new AntigravitySource({
    brainDirs,
    toolLogs,
    showStepUpdates,
  });
  let last = null;

  function publish() {
    const a = last;
    if (!a) return;
    if (!a.available) {
      ctx.update({ online: false, activity: null, signal: null, note: a.reason });
      return;
    }
    const fresh = !!a.lastTs && Date.now() - a.lastTs < staleSeconds * 1000;
    let signal = a.pending ? { kind: a.pending.kind, text: a.pending.text, ts: a.pending.ts } : null;
    if (!fresh && signal && signal.kind !== "question") signal = null;
    ctx.update({
      online: true,
      activity: fresh && LIVE.has(a.activity) ? a.activity : "idle",
      signal,
      tail: fresh ? a.lastText : "",
      tailKind: fresh ? a.lastTextKind : null,
      role: a.conversationId ? "AGY" : null,
      model: a.model || null,
      contextTokens: a.contextTokens,
      note: null,
    });
  }

  src.on("state", (s) => { last = s; publish(); });
  src.on("event", (e) => ctx.event({ type: e.type, text: e.text }));
  src.on("work", (w) => {
    if (toolLogs !== false && typeof ctx.work === "function") ctx.work(w.text);
  });
  src.on("error", (e) => ctx.log("watch error:", e.message));
  src.start();

  const timer = setInterval(publish, 15000);
  return () => { clearInterval(timer); src.stop(); };
};
