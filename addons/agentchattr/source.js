// Polls a local agentchattr server (read-only: GET requests only, never modifies server state or files).
//   GET /                 acquires the browser session token injected into index.html
//   GET /api/status       online/busy state of registered agents and room pause flag
//   GET /api/settings     human username (so human replies clear pending signals automatically)
//   GET /api/messages     new messages and unresolved decision / proposal cards
const { EventEmitter } = require("events");

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const RESOLVED_PROPOSAL_STATUSES = new Set(["accepted", "activated", "drafted", "dismissed"]);
const IGNORED_TYPES = new Set(["join", "leave", "system", "session_request"]);

function isLoopbackUrl(raw) {
  try {
    const u = new URL(raw);
    return (u.protocol === "http:" || u.protocol === "https:") && LOOPBACK_HOSTS.has(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function summarizeText(text, maxChars = 80) {
  const clean = String(text || "")
    .replace(/```[\s\S]*?```/g, " [コード] ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "[画像]")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_~#>]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "";
  if (clean.length <= maxChars) return clean;
  return clean.slice(0, Math.max(1, maxChars - 1)).trimEnd() + "…";
}

function isPendingDecision(msg) {
  if (!msg || msg.type !== "decision") return false;
  const meta = msg.metadata || {};
  return !meta.resolved && Array.isArray(meta.choices) && meta.choices.length > 0;
}

function isPendingProposal(msg) {
  if (!msg) return false;
  const t = msg.type;
  const meta = msg.metadata || {};
  if (t === "rule_proposal" || t === "job_proposal") {
    return !RESOLVED_PROPOSAL_STATUSES.has(String(meta.status || "").toLowerCase());
  }
  if (t === "session_draft") {
    return !RESOLVED_PROPOSAL_STATUSES.has(String(meta.status || "").toLowerCase());
  }
  return false;
}

function extractToken(html) {
  const m = String(html || "").match(/__SESSION_TOKEN__\s*=\s*["']([^"']+)["']/);
  return m ? m[1] : null;
}

class AgentChattrSource extends EventEmitter {
  constructor({
    url = "http://127.0.0.1:8300",
    busyMs = 1000,
    idleMs = 2000,
    previewChars = 80,
    pendingLookbackMinutes = 10,
    channelFilter = [],
  } = {}) {
    super();
    this.baseUrl = String(url || "http://127.0.0.1:8300").replace(/\/+$/, "");
    this.busyMs = Math.max(250, Number(busyMs) || 1000);
    this.idleMs = Math.max(500, Number(idleMs) || 2000);
    this.previewChars = Math.max(20, Number(previewChars) || 80);
    this.pendingLookbackMs = Math.max(0, Number(pendingLookbackMinutes) || 0) * 60 * 1000;
    this.channelFilter = Array.isArray(channelFilter) && channelFilter.length
      ? new Set(channelFilter.map((c) => String(c).trim().toLowerCase()).filter(Boolean))
      : null;

    this.active = false;
    this.timer = null;
    this.ac = null;
    this.token = null;
    this.initialized = false;
    this.lastId = 0;
    this.username = "user";
    this.settingsAt = 0;
    this.lastChannel = null;
    this.pendingCard = null;
    this.prevBusy = new Map(); // agentName -> label
    this.prevPaused = null;
    this.agentLabels = new Map();
  }

  start() {
    this.ac = new AbortController();
    this.active = true;
    this.loop();
  }

  stop() {
    this.active = false;
    clearTimeout(this.timer);
    this.timer = null;
    if (this.ac) this.ac.abort();
  }

  allowsChannel(ch) {
    if (!this.channelFilter) return true;
    return this.channelFilter.has(String(ch || "general").toLowerCase());
  }

  labelFor(sender) {
    return this.agentLabels.get(sender) || sender || "agent";
  }

  async fetchWithTimeout(path, { headers = {}, ms = 3000 } = {}) {
    const signal = AbortSignal.any([this.ac.signal, AbortSignal.timeout(ms)]);
    return fetch(this.baseUrl + path, { method: "GET", headers, signal });
  }

  async acquireToken() {
    if (!isLoopbackUrl(this.baseUrl)) {
      throw new Error("セキュリティのため 127.0.0.1 / localhost 以外の URL には接続しません");
    }
    const r = await this.fetchWithTimeout("/", { ms: 2000 });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const html = await r.text();
    const tok = extractToken(html);
    if (!tok) throw new Error("agentchattr の応答ではありません");
    this.token = tok;
    return tok;
  }

  async getJson(path, allowRetry = true) {
    if (!this.token) await this.acquireToken();
    const r = await this.fetchWithTimeout(path, {
      headers: { "X-Session-Token": this.token },
      ms: 3000,
    });
    if (r.status === 403 && allowRetry) {
      // agentchattr restarts mint a fresh session token; pick it up transparently once
      this.token = null;
      await this.acquireToken();
      return this.getJson(path, false);
    }
    if (!r.ok) {
      const e = new Error(`${path} -> HTTP ${r.status}`);
      e.status = r.status;
      throw e;
    }
    return r.json();
  }

  async loop() {
    let delay;
    try {
      delay = await this.poll();
    } catch (e) {
      if (!this.active) return;
      this.token = null;
      this.prevBusy.clear();
      this.prevPaused = null;
      this.emit("state", {
        online: false,
        url: this.baseUrl,
        error: `agentchattr（${this.baseUrl}）に接続できません`,
      });
      delay = 3000;
    }
    if (this.active) this.timer = setTimeout(() => this.loop(), delay);
  }

  buildCard(msg) {
    const ch = msg.channel || "general";
    if (isPendingDecision(msg)) {
      const label = this.labelFor(msg.sender);
      const choices = (msg.metadata && msg.metadata.choices) || [];
      const head = summarizeText(msg.text, this.previewChars);
      const suffix = choices.length ? `（選択肢 ${choices.length}件）` : "";
      const text = `[#${ch}] ${label}: ${head || "選択待ち"}${suffix}`;
      return { kind: "question", id: msg.id, channel: ch, sender: msg.sender, label, text, ts: Date.now() };
    }
    if (isPendingProposal(msg)) {
      const meta = msg.metadata || {};
      const proposer = meta.proposed_by || msg.sender;
      const label = this.labelFor(proposer);
      const title = meta.title || meta.text || (meta.template && meta.template.name) || summarizeText(msg.text, this.previewChars);
      const kindLabel = msg.type === "job_proposal" ? "ジョブ提案" : msg.type === "rule_proposal" ? "ルール提案" : "セッション案";
      const text = `[#${ch}] ${label} の${kindLabel}: ${summarizeText(title, this.previewChars) || kindLabel}`;
      return { kind: "approval", id: msg.id, channel: ch, sender: proposer, label, text, ts: Date.now() };
    }
    return null;
  }

  findInitialPendingCard(msgs) {
    if (!Array.isArray(msgs) || !msgs.length) return null;
    const nowSec = Date.now() / 1000;
    const maxAgeSec = this.pendingLookbackMs / 1000;
    const humanAfter = new Set();
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (!m || !this.allowsChannel(m.channel)) continue;
      const ch = m.channel || "general";
      if (m.sender === this.username) {
        humanAfter.add(ch);
        continue;
      }
      if (humanAfter.has(ch)) continue;
      if (maxAgeSec > 0 && typeof m.timestamp === "number" && nowSec - m.timestamp > maxAgeSec) {
        continue;
      }
      const card = this.buildCard(m);
      if (card) return card;
    }
    return null;
  }

  async poll() {
    const status = await this.getJson("/api/status");
    if (!status || typeof status !== "object" || typeof status.paused !== "boolean") {
      throw new Error("agentchattr の /api/status 形式ではありません");
    }

    if (!this.initialized || Date.now() - this.settingsAt > 30000) {
      try {
        const settings = await this.getJson("/api/settings");
        if (settings && typeof settings.username === "string" && settings.username.trim()) {
          this.username = settings.username.trim();
        }
      } catch {}
      this.settingsAt = Date.now();
    }

    const onlineAgents = [];
    const busyAgents = [];
    const curBusy = new Map();
    for (const [name, info] of Object.entries(status)) {
      if (name === "paused" || !info || typeof info !== "object") continue;
      const label = info.label || name;
      this.agentLabels.set(name, label);
      if (info.available) {
        const item = { name, label, busy: !!info.busy, role: info.role || "" };
        onlineAgents.push(item);
        if (item.busy) {
          busyAgents.push(item);
          curBusy.set(name, label);
        }
      } else if (this.prevBusy.has(name)) {
        this.emit("agent_offline", { name, label });
      }
    }
    this.prevBusy = curBusy;

    if (this.prevPaused !== null && this.prevPaused !== status.paused) {
      this.emit("paused", status.paused);
    }
    this.prevPaused = status.paused;

    if (!this.initialized) {
      const recent = await this.getJson("/api/messages?limit=30");
      if (Array.isArray(recent) && recent.length) {
        this.lastId = recent.reduce((max, m) => (m && m.id > max ? m.id : max), 0);
        const latest = recent[recent.length - 1];
        if (latest && latest.channel) this.lastChannel = latest.channel;
        this.pendingCard = this.findInitialPendingCard(recent);
      }
      this.initialized = true;
    } else {
      let query;
      if (this.pendingCard && this.lastId - this.pendingCard.id <= 50) {
        query = `/api/messages?since_id=${Math.max(0, this.pendingCard.id - 1)}`;
      } else if (this.pendingCard) {
        query = "/api/messages?limit=50";
      } else {
        query = `/api/messages?since_id=${this.lastId}`;
      }
      const msgs = await this.getJson(query);
      if (Array.isArray(msgs) && msgs.length) {
        if (this.pendingCard) {
          const tracked = msgs.find((m) => m && m.id === this.pendingCard.id);
          if (tracked && !isPendingDecision(tracked) && !isPendingProposal(tracked)) {
            this.pendingCard = null;
          }
        }
        const fresh = msgs.filter((m) => m && typeof m.id === "number" && m.id > this.lastId);
        for (const m of fresh) {
          if (m.id > this.lastId) this.lastId = m.id;
          const ch = m.channel || "general";
          if (!this.allowsChannel(ch)) continue;
          if (IGNORED_TYPES.has(m.type)) continue;

          this.lastChannel = ch;

          if (m.sender === this.username) {
            if (this.pendingCard && this.pendingCard.channel === ch) {
              this.pendingCard = null;
            }
            this.emit("human_message", { id: m.id, channel: ch });
            continue;
          }

          const card = this.buildCard(m);
          if (card) {
            this.pendingCard = card;
            continue;
          }

          if (m.type === "chat" && m.sender && m.sender !== "system") {
            const label = this.labelFor(m.sender);
            const summary = summarizeText(m.text, this.previewChars);
            this.emit("agent_reply", {
              id: m.id,
              channel: ch,
              sender: m.sender,
              label,
              text: `[#${ch}] ${label}: ${summary || "新しいメッセージ"}`,
              ts: Date.now(),
            });
          }
        }
      }
    }

    this.emit("state", {
      online: true,
      url: this.baseUrl,
      paused: status.paused,
      onlineAgents,
      busyAgents,
      pendingCard: this.pendingCard,
      lastChannel: this.lastChannel,
    });
    return busyAgents.length > 0 ? this.busyMs : this.idleMs;
  }
}

module.exports = { AgentChattrSource, summarizeText, isLoopbackUrl };
