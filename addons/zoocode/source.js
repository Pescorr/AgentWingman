// Reads Zoocode (Roo Code family) task files and turns the most recently written task into a small status object
// plus per-tool work log events (for AgentWingman's "作業内容" overlay route).
// Read-only: never writes to the extension's storage.
const fs = require("fs");
const path = require("path");
const { EventEmitter } = require("events");

const EDITORS = ["Code", "Code - Insiders", "Cursor", "VSCodium", "Windsurf"];
const EXTENSIONS = ["zoocodeorganization.zoo-code", "rooveterinaryinc.roo-cline"];

function findTasksDir() {
  const appData = process.env.APPDATA;
  if (!appData) return null;
  for (const ext of EXTENSIONS) {
    for (const editor of EDITORS) {
      const dir = path.join(appData, editor, "User", "globalStorage", ext, "tasks");
      if (fs.existsSync(dir)) return dir;
    }
  }
  return null;
}

// What an unanswered "ask" means for the user
const ASK_KIND = {
  followup: "question",
  command: "approval",
  tool: "approval",
  use_mcp_server: "approval",
  browser_action_launch: "approval",
  auto_approval_max_req_reached: "approval",
  completion_result: "complete",
  api_req_failed: "error",
  mistake_limit_reached: "error",
  resume_task: "idle",
  resume_completed_task: "idle",
};

// What the agent is doing when the newest message is a "say"
const SAY_ACTIVITY = {
  reasoning: "thinking",
  text: "writing",
  api_req_started: "thinking",
  command_output: "running",
  mcp_server_request_started: "running",
  mcp_server_response: "running",
  tool: "running",
  subtask_result: "running",
  user_feedback: "running",
  sliding_window_truncation: "running",
  condense_context: "running",
  error: "error",
  diff_error: "error",
  api_req_retry_delayed: "error",
  completion_result: "complete",
};

// Messages that should make the character react once
const ONE_SHOT = {
  sliding_window_truncation: "truncation",
  condense_context: "truncation",
  subtask_result: "subtask-return",
};

const TOOL_LABELS = {
  readFile: "📄 読込",
  listFilesTopLevel: "📂 一覧",
  listFilesRecursive: "📂 一覧",
  searchFiles: "🔍 検索",
  listCodeDefinitionNames: "🧭 定義",
  appliedDiff: "✏️ 編集",
  editedExistingFile: "✏️ 編集",
  apply_diff: "✏️ 編集",
  insertContent: "✏️ 編集",
  searchAndReplace: "✏️ 編集",
  newFileCreated: "📝 作成",
  writeToFile: "📝 作成",
};

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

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

function askText(m) {
  const t = m.text || "";
  try {
    const j = JSON.parse(t);
    if (j.question) return j.question;
    if (j.tool) return `${j.tool} ${j.path || ""}`.trim();
    if (j.toolName) return `${j.serverName || "mcp"}:${j.toolName}`;
    return t;
  } catch {
    return t; // command asks carry the bare command line
  }
}

// Formats a tool / MCP / command / browser message into one concise work-log line.
// Returns { category, text } or null when the message is not a work item (or filtered out).
function describeWorkItem(m, { depth = 0, showTodoUpdates = false } = {}) {
  if (!m) return null;
  const subPrefix = depth > 0 ? (depth === 1 ? "[SUB] " : `[SUB${depth}] `) : "";
  const isToolMsg = (m.type === "ask" && m.ask === "tool") || (m.type === "say" && m.say === "tool");

  if (isToolMsg) {
    let j = null;
    try { j = JSON.parse(m.text || "{}"); } catch {}
    if (!j || typeof j !== "object" || !j.tool) return null;
    const tool = String(j.tool);
    if (tool === "updateTodoList") {
      return showTodoUpdates ? { category: "tool", text: `${subPrefix}☑️ TODO更新` } : null;
    }
    if (tool === "newTask") {
      const mode = clip(j.mode || "", 24);
      return { category: "tool", text: `${subPrefix}🚀 サブタスク${mode ? `: ${mode}` : "開始"}` };
    }
    if (tool === "finishTask") {
      return { category: "tool", text: `${subPrefix}🏁 サブタスク完了` };
    }
    if (tool === "switchMode") {
      const mode = clip(j.mode || "", 24);
      return { category: "tool", text: `${subPrefix}🔀 モード切替${mode ? `: ${mode}` : ""}` };
    }
    const label = TOOL_LABELS[tool];
    const target = shortPath(j.path || j.file_path || "") || clip(j.regex || "", 40);
    if (label) {
      return { category: "tool", text: `${subPrefix}${label}${target ? `: ${target}` : ""}` };
    }
    return { category: "tool", text: `${subPrefix}🔧 ${clip(tool, 24)}${target ? `: ${target}` : ""}` };
  }

  if (m.type === "ask" && m.ask === "use_mcp_server") {
    let j = null;
    try { j = JSON.parse(m.text || "{}"); } catch {}
    if (j && typeof j === "object") {
      const server = clip(j.serverName || "mcp", 24);
      const target = clip(j.toolName || j.uri || "", 36);
      const detail = target ? `${server} / ${target}` : server;
      return { category: "mcp", text: `${subPrefix}🔌 MCP: ${detail}` };
    }
    const fallback = clip(m.text, 56);
    return fallback ? { category: "mcp", text: `${subPrefix}🔌 MCP: ${fallback}` } : null;
  }

  if (m.type === "ask" && m.ask === "command") {
    const cmd = clip(m.text, 58);
    return cmd ? { category: "command", text: `${subPrefix}💻 実行: ${cmd}` } : null;
  }

  if (m.type === "ask" && m.ask === "browser_action_launch") {
    let detail = "";
    try {
      const j = JSON.parse(m.text || "{}");
      if (j && typeof j === "object") detail = clip(j.action || j.url || "", 52);
    } catch {
      detail = clip(m.text, 52);
    }
    return { category: "browser", text: `${subPrefix}🌐 ブラウザ${detail ? `: ${detail}` : ""}` };
  }

  return null;
}

function deriveState(messages, history = {}, { depth = 0, showTodoUpdates = false } = {}) {
  const last = messages[messages.length - 1];
  let pending = null;
  let activity = null;

  if (last && last.type === "ask") {
    const kind = ASK_KIND[last.ask];
    const auto = last.autoApprovalDecision === "approve";
    if (last.isAnswered === true || last.partial) {
      activity = "running"; // an approved tool or command is executing
    } else if (kind === "approval" && auto) {
      activity = "running";
    } else if (kind && kind !== "idle") {
      pending = { kind, ask: last.ask, text: askText(last), ts: last.ts };
      activity = kind;
    }
  } else if (last && last.type === "say") {
    activity = SAY_ACTIVITY[last.say] || "running";
  }

  let contextTokens = null;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].say !== "api_req_started") continue;
    try {
      const j = JSON.parse(messages[i].text || "{}");
      const n = (j.tokensIn || 0) + (j.tokensOut || 0) + (j.cacheReads || 0) + (j.cacheWrites || 0);
      if (n > 0) { contextTokens = n; break; }
    } catch {}
  }

  let lastText = "";
  let lastTextKind = null;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.text && (m.say === "reasoning" || m.say === "text" || m.say === "completion_result")) {
      lastText = m.text.slice(-400);
      lastTextKind = m.say === "reasoning" ? "think" : "output";
      break;
    }
    if (activity === "running" && m.partial !== true) {
      const w = describeWorkItem(m, { depth, showTodoUpdates });
      if (w) {
        lastText = w.text;
        lastTextKind = null;
        break;
      }
    }
  }

  return {
    taskId: history.id || null,
    mode: history.mode || null,
    parentTaskId: history.parentTaskId || null,
    title: String(history.task || "").split("\n")[0].slice(0, 80),
    activity,
    pending,
    lastTs: last ? last.ts : null,
    contextTokens,
    lastText,
    lastTextKind,
    messageCount: messages.length,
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

class ZoocodeSource extends EventEmitter {
  constructor({ tasksDir, approvalGraceMs = 1500, toolLogs = true, showTodoUpdates = false } = {}) {
    super();
    this.dir = tasksDir;
    this.grace = approvalGraceMs;
    this.toolLogs = toolLogs !== false;
    this.showTodoUpdates = !!showTodoUpdates;
    this.active = null;
    this.seen = new Map();          // taskId -> message count at the last read
    this.emittedWork = new Map();   // taskId -> Set<ts:category> already emitted
    this.emittedEvents = new Map(); // taskId -> Set<ts:eventType> already emitted
    this.timers = new Map();
    this.parents = new Map();       // taskId -> history item (for subtask depth)
    this.stamps = new Map();        // taskId -> size and write time of its files at the last read
    this.lastRead = new Map();      // taskId -> when it was last read
    this.state = null;
  }

  // Size and write time of a task's two files. Windows reports a file that was only READ as changed too
  // (its last-access time), and the editor reads every old task when it opens: comparing this stamp is what
  // keeps those from being re-read (some are tens of MB) and announced as new subtasks.
  stampOf(taskId) {
    try {
      const a = fs.statSync(path.join(this.dir, taskId, "ui_messages.json"));
      let h = 0;
      try { h = fs.statSync(path.join(this.dir, taskId, "history_item.json")).mtimeMs; } catch {}
      return { key: `${a.size}:${a.mtimeMs}:${h}`, mtime: Math.max(a.mtimeMs, h) };
    } catch {
      return null;
    }
  }

  changed(taskId) {
    const s = this.stampOf(taskId);
    if (!s || this.stamps.get(taskId) === s.key) return false;
    // a task not seen yet counts only if it was written after we started (not an old task the editor opened)
    return this.stamps.has(taskId) || s.mtime >= this.startedAt - 5000;
  }

  start() {
    if (!this.dir || !fs.existsSync(this.dir)) {
      this.state = { available: false, reason: "Zoocodeのタスクフォルダが見つかりません" };
      this.emit("state", this.state);
      return;
    }
    this.startedAt = Date.now();
    this.active = this.newestTask();
    if (this.active) this.read(this.active, true);
    else this.emit("state", (this.state = { available: true, activity: null, pending: null }));

    this.watcher = fs.watch(this.dir, { recursive: true }, (_event, file) => {
      if (!file) return;
      const parts = file.split(/[\\/]/);
      if (parts.length < 2 || !/^(ui_messages|history_item)\.json$/.test(parts[1])) return;
      if (this.changed(parts[0])) this.schedule(parts[0], 60); // let the write finish
    });
    this.watcher.on("error", (e) => this.emit("error", e));
    // a missed change event is caught here; an unchanged task is not read again
    this.tick = setInterval(() => this.active && this.changed(this.active) && this.read(this.active), 5000);
  }

  stop() {
    if (this.watcher) this.watcher.close();
    clearInterval(this.tick);
    for (const t of this.timers.values()) clearTimeout(t);
  }

  // Zoocode rewrites the whole file on every streamed chunk, and it can be tens of MB: read a task at most
  // about twice a second
  schedule(taskId, ms) {
    clearTimeout(this.timers.get(taskId));
    const wait = Math.max(ms, (this.lastRead.get(taskId) || 0) + 500 - Date.now());
    this.timers.set(taskId, setTimeout(() => { this.timers.delete(taskId); this.read(taskId); }, wait));
  }

  createdAfterStart(dir) {
    try { return fs.statSync(dir).birthtimeMs >= this.startedAt - 5000; } catch { return false; }
  }

  newestTask() {
    let best = null, bestTime = 0;
    for (const id of fs.readdirSync(this.dir)) {
      try {
        const t = fs.statSync(path.join(this.dir, id, "ui_messages.json")).mtimeMs;
        if (t > bestTime) { bestTime = t; best = id; }
      } catch {}
    }
    return best;
  }

  depthOf(parentId) {
    let depth = 0, id = parentId;
    while (id && depth < 8) {
      depth++;
      if (!this.parents.has(id)) {
        try { this.parents.set(id, readJson(path.join(this.dir, id, "history_item.json"))); } catch { this.parents.set(id, null); }
      }
      id = this.parents.get(id) && this.parents.get(id).parentTaskId;
    }
    return depth;
  }

  keySet(map, taskId) {
    let s = map.get(taskId);
    if (!s) {
      s = new Set();
      map.set(taskId, s);
    }
    return s;
  }

  read(taskId, initial = false, retry = 0) {
    const dir = path.join(this.dir, taskId);
    const stamp = this.stampOf(taskId);
    let messages, history = {};
    try {
      messages = readJson(path.join(dir, "ui_messages.json"));
    } catch {
      if (retry < 2) setTimeout(() => this.read(taskId, initial, retry + 1), 120); // caught mid-write
      return;
    }
    try { history = readJson(path.join(dir, "history_item.json")); } catch {}
    if (stamp) this.stamps.set(taskId, stamp.key);
    this.lastRead.set(taskId, Date.now());

    const depth = history.parentTaskId ? this.depthOf(history.parentTaskId) : 0;
    const isNew = !this.seen.has(taskId);
    const prev = isNew ? 0 : this.seen.get(taskId);
    this.seen.set(taskId, messages.length);

    const workSeen = this.keySet(this.emittedWork, taskId);
    const evtSeen = this.keySet(this.emittedEvents, taskId);
    const freshTask = isNew && this.createdAfterStart(dir);

    if (initial || (isNew && !freshTask)) {
      // Seed deduplication sets without replaying old history on startup or when reopening an old task
      for (let i = 0; i < messages.length; i++) {
        const m = messages[i];
        const ev = m.type === "say" && ONE_SHOT[m.say];
        if (ev) rememberKey(evtSeen, `${m.ts ?? i}:${ev}`);
        if (m.partial !== true) {
          const w = describeWorkItem(m, { depth, showTodoUpdates: this.showTodoUpdates });
          if (w) rememberKey(workSeen, `${m.ts ?? i}:${w.category}`);
        }
      }
    } else {
      // Only a subtask created after we started is a new sortie
      if (freshTask && history.parentTaskId) this.emit("event", { type: "subtask-start", ts: Date.now() });

      // Look slightly behind `prev` so an item that was `partial: true` on the previous read
      // is still caught once it finalizes (`partial !== true`)
      const startIdx = freshTask ? 0 : Math.max(0, prev - 6);
      for (let i = startIdx; i < messages.length; i++) {
        const m = messages[i];
        const ev = m.type === "say" && ONE_SHOT[m.say];
        if (ev) {
          const ek = `${m.ts ?? i}:${ev}`;
          if (!evtSeen.has(ek)) {
            rememberKey(evtSeen, ek);
            this.emit("event", { type: ev, ts: m.ts });
          }
        }
        if (this.toolLogs && m.partial !== true) {
          const w = describeWorkItem(m, { depth, showTodoUpdates: this.showTodoUpdates });
          if (w) {
            const wk = `${m.ts ?? i}:${w.category}`;
            if (!workSeen.has(wk)) {
              rememberKey(workSeen, wk);
              this.emit("work", { text: w.text, category: w.category, ts: m.ts || Date.now() });
            }
          }
        }
      }
    }

    this.active = taskId; // the task written most recently is the one on screen
    const st = deriveState(messages, history, { depth, showTodoUpdates: this.showTodoUpdates });
    st.available = true;
    st.depth = depth;
    // auto-approved tools are written as an ask first; only call it "waiting" if it is still open after the grace time
    if (st.pending && st.pending.kind === "approval" && Date.now() - st.pending.ts < this.grace) {
      st.pending = null;
      st.activity = "running";
      this.schedule(taskId, this.grace);
    }
    this.state = st;
    this.emit("state", st);
  }
}

module.exports = { ZoocodeSource, findTasksDir, deriveState, describeWorkItem };

// node addons/zoocode/source.js [tasksDir] [--once]  - prints what the character would see
if (require.main === module) {
  const dir = process.argv.slice(2).find((a) => !a.startsWith("--")) || findTasksDir();
  console.log("tasks dir:", dir);
  const src = new ZoocodeSource({ tasksDir: dir });
  src.on("state", (s) => console.log(JSON.stringify({ ...s, lastText: (s.lastText || "").slice(-80) }, null, 1)));
  src.on("event", (e) => console.log("EVENT", e));
  src.on("work", (w) => console.log("WORK", w.text));
  src.start();
  if (process.argv.includes("--once")) setTimeout(() => { src.stop(); }, 300);
}
