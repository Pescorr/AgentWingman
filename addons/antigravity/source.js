// Reads Antigravity (CLI / 2.0 / IDE) transcript.jsonl files and turns the most recently active
// conversation into a status object plus per-tool work log events ("作業内容" overlay route).
// Read-only: never writes to Antigravity's files or hooks.json.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { EventEmitter } = require("events");

const PRODUCT_DIRS = ["antigravity-cli", "antigravity", "antigravity-ide"];
const TRANSCRIPT_TAIL = path.join(".system_generated", "logs", "transcript.jsonl");

function findBrainDirs() {
  const home = os.homedir();
  if (!home) return [];
  const found = [];
  for (const prod of PRODUCT_DIRS) {
    const dir = path.join(home, ".gemini", prod, "brain");
    if (fs.existsSync(dir)) found.push(dir);
  }
  return found;
}

function resolveBrainDirs(setting) {
  if (!setting || setting === "auto") return findBrainDirs();
  const list = Array.isArray(setting) ? setting : [setting];
  return list
    .map((p) => String(p || "").trim())
    .filter(Boolean)
    .map((p) => (p.startsWith("~") ? path.join(os.homedir(), p.slice(1)) : p))
    .filter((p) => fs.existsSync(p));
}

function clip(raw, max = 64) {
  const s = String(raw || "").replace(/\s+/g, " ").trim();
  return s.length > max ? s.slice(0, Math.max(1, max - 1)) + "…" : s;
}

function shortPath(raw) {
  const clean = String(raw || "").trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (!clean) return "";
  const parts = clean.split("/").filter(Boolean);
  if (parts.length <= 2) return clip(clean, 56);
  return clip(parts.slice(-2).join("/"), 56);
}

// Antigravity's transcript.jsonl stores tool_calls[].args values as JSON-encoded strings.
function parseArg(v) {
  if (v === null || v === undefined) return "";
  if (typeof v !== "string") return v;
  const trimmed = v.trim();
  if (!trimmed) return "";
  try {
    return JSON.parse(trimmed);
  } catch {
    return v;
  }
}

function strArg(args, ...keys) {
  if (!args || typeof args !== "object") return "";
  for (const k of keys) {
    if (args[k] !== undefined && args[k] !== null) {
      const val = parseArg(args[k]);
      if (typeof val === "string" && val.trim()) return val.trim();
    }
  }
  return "";
}

function extractQuestionText(args) {
  if (!args || typeof args !== "object") return "";
  const raw = parseArg(args.questions);
  if (Array.isArray(raw) && raw.length > 0) {
    const first = raw[0];
    if (first && typeof first.question === "string" && first.question.trim()) {
      return clip(first.question, 160);
    }
  }
  return strArg(args, "question", "prompt", "message");
}

const TOOL_LABELS = {
  read_file: "📄 読込",
  view_file: "📄 読込",
  edit_file: "✏️ 編集",
  replace_file_content: "✏️ 編集",
  multi_replace_file_content: "✏️ 編集",
  write_file: "📝 作成",
  write_to_file: "📝 作成",
  list_dir: "📂 一覧",
  find_by_name: "🔍 検索",
  grep_search: "🔍 検索",
};

function describeToolCall(tc, { showStepUpdates = false } = {}) {
  if (!tc || !tc.name) return null;
  const name = String(tc.name);
  const args = tc.args && typeof tc.args === "object" ? tc.args : {};

  if (name === "update_steps") {
    return showStepUpdates ? { category: "steps", text: "☑️ ステップ更新" } : null;
  }
  if (name === "call_mcp_tool") {
    const server = clip(strArg(args, "ServerName", "serverName") || "mcp", 24);
    const tool = clip(strArg(args, "ToolName", "toolName"), 36);
    const detail = tool ? `${server} / ${tool}` : server;
    return { category: "mcp", text: `🔌 MCP: ${detail}` };
  }
  if (name === "read_resource" || name === "list_resources") {
    const server = clip(strArg(args, "ServerName", "serverName") || "mcp", 24);
    const uri = clip(strArg(args, "Uri", "uri"), 32);
    return { category: "mcp", text: `🔌 MCP: ${uri ? `${server} / ${uri}` : server}` };
  }
  if (name === "run_command") {
    const summary = strArg(args, "toolSummary");
    const cmd = strArg(args, "CommandLine", "command");
    const detail = clip(summary || cmd, 58);
    return detail ? { category: "command", text: `💻 実行: ${detail}` } : { category: "command", text: "💻 コマンド実行" };
  }
  if (name === "search_web") {
    const q = clip(strArg(args, "query"), 52);
    return { category: "web", text: `🌐 検索${q ? `: ${q}` : ""}` };
  }
  if (name === "invoke_subagent") {
    const role = clip(strArg(args, "Role", "TypeName"), 36);
    return { category: "subagent", text: `🚀 サブエージェント${role ? `: ${role}` : ""}` };
  }
  if (name === "send_message") {
    return { category: "message", text: "💬 エージェント連絡" };
  }
  if (name === "ask_question") {
    const q = clip(extractQuestionText(args), 52);
    return { category: "question", text: `❓ 質問${q ? `: ${q}` : ""}` };
  }
  if (name === "run_workflow") {
    const desc = clip(strArg(args, "Description", "ScriptPath"), 48);
    return { category: "workflow", text: `⚙️ ワークフロー${desc ? `: ${desc}` : ""}` };
  }
  if (name === "swarm") {
    const act = clip(strArg(args, "action", "name"), 36);
    return { category: "swarm", text: `🐝 スワーム${act ? `: ${act}` : ""}` };
  }

  const label = TOOL_LABELS[name];
  const filePath = shortPath(strArg(args, "Path", "TargetFile", "path", "AbsolutePath", "SearchPath"));
  const query = clip(strArg(args, "Query", "Pattern", "query"), 40);
  const target = filePath || query;
  if (label) {
    return { category: "tool", text: `${label}${target ? `: ${target}` : ""}` };
  }
  return { category: "tool", text: `🔧 ${clip(name, 24)}${target ? `: ${target}` : ""}` };
}

function parseTranscript(file) {
  const raw = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  const lines = raw.split(/\r?\n/);
  const steps = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed);
      if (obj && typeof obj === "object") steps.push(obj);
    } catch {
      // ignore a line still being written
    }
  }
  return steps;
}

function stepTimestamp(step, fallbackMs) {
  if (step && step.created_at) {
    const parsed = Date.parse(step.created_at);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return fallbackMs || Date.now();
}

function deriveState(steps, convId, { fileMtimeMs = Date.now(), showStepUpdates = false } = {}) {
  const last = steps[steps.length - 1] || null;
  const lastTs = last ? stepTimestamp(last, fileMtimeMs) : fileMtimeMs;

  let model = null;
  let contextTokens = null;
  for (let i = steps.length - 1; i >= 0; i--) {
    const s = steps[i];
    if (!model && typeof s.model === "string" && s.model) model = s.model;
    if (contextTokens === null && (typeof s.input_tokens === "number" || typeof s.cache_read_tokens === "number")) {
      const total = (s.input_tokens || 0) + (s.cache_read_tokens || 0);
      if (total > 0) contextTokens = total;
    }
    if (model && contextTokens !== null) break;
  }

  let activity = "idle";
  let pending = null;

  if (last) {
    if (last.status === "ERROR" || last.error) {
      activity = "error";
      pending = {
        kind: "error",
        text: clip(last.error || last.content || "エラーが発生しました", 200),
        ts: lastTs,
      };
    } else if (last.type === "USER_INPUT") {
      activity = "thinking";
    } else if (last.type === "PLANNER_RESPONSE") {
      const tcs = Array.isArray(last.tool_calls) ? last.tool_calls : [];
      const askTc = tcs.find((tc) => tc && tc.name === "ask_question");
      if (askTc) {
        activity = "question";
        pending = {
          kind: "question",
          text: extractQuestionText(askTc.args) || "質問があります",
          ts: lastTs,
        };
      } else if (tcs.length > 0) {
        activity = "running";
      } else if (last.status === "RUNNING") {
        activity = last.content ? "writing" : "thinking";
      } else if (typeof last.content === "string" && last.content.trim()) {
        activity = "complete";
        pending = {
          kind: "complete",
          text: clip(last.content, 200),
          ts: lastTs,
        };
      } else {
        activity = "thinking";
      }
    } else if (last.type === "GENERIC") {
      activity = last.status === "RUNNING" ? "running" : "thinking";
    } else {
      activity = "thinking";
    }
  }

  let lastText = "";
  let lastTextKind = null;
  for (let i = steps.length - 1; i >= 0; i--) {
    const s = steps[i];
    if (s.type === "PLANNER_RESPONSE") {
      const tcs = Array.isArray(s.tool_calls) ? s.tool_calls : [];
      if (tcs.length === 0 && typeof s.content === "string" && s.content.trim()) {
        lastText = s.content.slice(-400);
        lastTextKind = "output";
        break;
      }
      if (typeof s.thinking === "string" && s.thinking.trim()) {
        lastText = s.thinking.slice(-400);
        lastTextKind = "think";
        break;
      }
      if (typeof s.content === "string" && s.content.trim()) {
        lastText = s.content.slice(-400);
        lastTextKind = "output";
        break;
      }
      if (tcs.length > 0) {
        const w = describeToolCall(tcs[tcs.length - 1], { showStepUpdates });
        if (w) {
          lastText = w.text;
          lastTextKind = null;
          break;
        }
      }
    }
  }

  return {
    conversationId: convId || null,
    model,
    contextTokens,
    activity,
    pending,
    lastTs,
    lastText,
    lastTextKind,
    stepCount: steps.length,
  };
}

function rememberKey(set, key, limit = 500) {
  set.add(key);
  if (set.size > limit) {
    const drop = Math.floor(limit / 2);
    let n = 0;
    for (const k of set) {
      set.delete(k);
      if (++n >= drop) break;
    }
  }
}

class AntigravitySource extends EventEmitter {
  constructor({ brainDirs = "auto", toolLogs = true, showStepUpdates = false } = {}) {
    super();
    this.brainDirsSetting = brainDirs;
    this.dirs = [];
    this.toolLogs = toolLogs !== false;
    this.showStepUpdates = !!showStepUpdates;
    this.activeKey = null;
    this.watchers = [];
    this.timers = new Map();
    this.stamps = new Map();        // file -> "size:mtimeMs"
    this.seenSteps = new Map();     // file -> last step count
    this.emittedWork = new Map();   // file -> Set<key>
    this.emittedEvents = new Map(); // file -> Set<key>
    this.lastRead = new Map();      // file -> ms
    this.state = null;
  }

  transcriptPath(brainDir, convId) {
    return path.join(brainDir, convId, TRANSCRIPT_TAIL);
  }

  stampOf(file) {
    try {
      const st = fs.statSync(file);
      return { key: `${st.size}:${st.mtimeMs}`, mtimeMs: st.mtimeMs, birthtimeMs: st.birthtimeMs };
    } catch {
      return null;
    }
  }

  changed(file) {
    const s = this.stampOf(file);
    if (!s || this.stamps.get(file) === s.key) return false;
    return this.stamps.has(file) || s.mtimeMs >= this.startedAt - 5000;
  }

  newestTranscript() {
    let best = null;
    let bestTime = 0;
    for (const dir of this.dirs) {
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      for (const e of entries) {
        if (!e.isDirectory()) continue;
        const file = this.transcriptPath(dir, e.name);
        const s = this.stampOf(file);
        if (s && s.mtimeMs > bestTime) {
          bestTime = s.mtimeMs;
          best = { file, convId: e.name };
        }
      }
    }
    return best;
  }

  start() {
    this.dirs = resolveBrainDirs(this.brainDirsSetting);
    if (!this.dirs.length) {
      this.state = { available: false, reason: "Antigravity の brain フォルダが見つかりません" };
      this.emit("state", this.state);
      return;
    }
    this.startedAt = Date.now();
    const newest = this.newestTranscript();
    if (newest) {
      this.activeKey = newest;
      this.read(newest.file, newest.convId, true);
    } else {
      this.state = { available: true, activity: "idle", pending: null, lastTs: 0, lastText: "", lastTextKind: null };
      this.emit("state", this.state);
    }

    for (const dir of this.dirs) {
      try {
        const w = fs.watch(dir, { recursive: true }, (_event, rel) => {
          if (!rel) return;
          const norm = rel.replace(/\\/g, "/");
          if (!norm.endsWith("/transcript.jsonl") && norm !== "transcript.jsonl") return;
          const convId = norm.split("/")[0];
          if (!convId) return;
          const file = this.transcriptPath(dir, convId);
          if (this.changed(file)) this.schedule(file, convId, 80);
        });
        w.on("error", (e) => this.emit("error", e));
        this.watchers.push(w);
      } catch (e) {
        this.emit("error", e);
      }
    }

    // Fallback poll to catch any missed fs.watch event or newly created conversation folder
    this.tick = setInterval(() => {
      const latest = this.newestTranscript();
      if (latest && this.changed(latest.file)) {
        this.read(latest.file, latest.convId, false);
      }
    }, 3000);
  }

  stop() {
    for (const w of this.watchers) {
      try { w.close(); } catch {}
    }
    this.watchers = [];
    clearInterval(this.tick);
    this.tick = null;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }

  schedule(file, convId, ms) {
    clearTimeout(this.timers.get(file));
    const wait = Math.max(ms, (this.lastRead.get(file) || 0) + 300 - Date.now());
    this.timers.set(file, setTimeout(() => {
      this.timers.delete(file);
      this.read(file, convId, false);
    }, wait));
  }

  keySet(map, file) {
    let s = map.get(file);
    if (!s) {
      s = new Set();
      map.set(file, s);
    }
    return s;
  }

  read(file, convId, initial = false) {
    const stamp = this.stampOf(file);
    if (!stamp) return;
    let steps;
    try {
      steps = parseTranscript(file);
    } catch {
      return;
    }
    this.stamps.set(file, stamp.key);
    this.lastRead.set(file, Date.now());

    const isNew = !this.seenSteps.has(file);
    const prevCount = isNew ? 0 : this.seenSteps.get(file);
    this.seenSteps.set(file, steps.length);

    const workSeen = this.keySet(this.emittedWork, file);
    const evtSeen = this.keySet(this.emittedEvents, file);
    const freshConv = isNew && stamp.birthtimeMs >= this.startedAt - 5000;

    if (initial || (isNew && !freshConv)) {
      // Seed deduplication sets without replaying old history on startup
      for (let i = 0; i < steps.length; i++) {
        const s = steps[i];
        const tcs = Array.isArray(s.tool_calls) ? s.tool_calls : [];
        for (let j = 0; j < tcs.length; j++) {
          const tc = tcs[j];
          const idx = s.step_index ?? i;
          if (tc && tc.name === "invoke_subagent") {
            rememberKey(evtSeen, `${idx}:${j}:subtask-start`);
          }
          const w = describeToolCall(tc, { showStepUpdates: this.showStepUpdates });
          if (w) rememberKey(workSeen, `${idx}:${j}:${tc.name}`);
        }
      }
    } else {
      const startIdx = freshConv ? 0 : Math.max(0, prevCount - 2);
      for (let i = startIdx; i < steps.length; i++) {
        const s = steps[i];
        const tcs = Array.isArray(s.tool_calls) ? s.tool_calls : [];
        const ts = stepTimestamp(s, stamp.mtimeMs);
        for (let j = 0; j < tcs.length; j++) {
          const tc = tcs[j];
          if (!tc || !tc.name) continue;
          const idx = s.step_index ?? i;
          if (tc.name === "invoke_subagent") {
            const ek = `${idx}:${j}:subtask-start`;
            if (!evtSeen.has(ek)) {
              rememberKey(evtSeen, ek);
              const role = clip(strArg(tc.args, "Role", "TypeName"), 32);
              this.emit("event", {
                type: "subtask-start",
                text: `サブエージェント出撃！${role ? `（${role}）` : ""}`,
                ts,
              });
            }
          }
          if (this.toolLogs) {
            const w = describeToolCall(tc, { showStepUpdates: this.showStepUpdates });
            if (w) {
              const wk = `${idx}:${j}:${tc.name}`;
              if (!workSeen.has(wk)) {
                rememberKey(workSeen, wk);
                this.emit("work", { text: w.text, category: w.category, ts });
              }
            }
          }
        }
      }
    }

    this.activeKey = { file, convId };
    const st = deriveState(steps, convId, {
      fileMtimeMs: stamp.mtimeMs,
      showStepUpdates: this.showStepUpdates,
    });
    st.available = true;
    this.state = st;
    this.emit("state", st);
  }
}

module.exports = { AntigravitySource, findBrainDirs, resolveBrainDirs, deriveState, describeToolCall };

// node addons/antigravity/source.js [brainDir] [--once]
if (require.main === module) {
  const dir = process.argv.slice(2).find((a) => !a.startsWith("--")) || "auto";
  const resolved = resolveBrainDirs(dir);
  console.log("brain dirs:", resolved);
  const src = new AntigravitySource({ brainDirs: dir });
  src.on("state", (s) => console.log(JSON.stringify({ ...s, lastText: (s.lastText || "").slice(-80) }, null, 1)));
  src.on("event", (e) => console.log("EVENT", e));
  src.on("work", (w) => console.log("WORK", w.text));
  src.start();
  if (process.argv.includes("--once")) setTimeout(() => { src.stop(); }, 300);
}
