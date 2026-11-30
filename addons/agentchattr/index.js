// agentchattr addon: watches a local agentchattr server (read-only) and reports busy agents,
// pending decision choices (question), pending proposals (approval), and agent replies (complete).
const { AgentChattrSource } = require("./source");

exports.activate = (ctx) => {
  const s = ctx.settings || {};
  const src = new AgentChattrSource({
    url: s.url || "http://127.0.0.1:8300",
    busyMs: s.busyPollMs ?? 1000,
    idleMs: s.idlePollMs ?? 2000,
    previewChars: s.previewChars ?? 80,
    pendingLookbackMinutes: s.pendingLookbackMinutes ?? 10,
    channelFilter: s.channelFilter || [],
  });
  const notifyOnDecision = s.notifyOnDecision !== false;
  const notifyOnProposal = s.notifyOnProposal !== false;
  const notifyOnReply = s.notifyOnReply !== false;

  let replySignal = null; // { kind: "complete", text, ts, channel, label }

  src.on("human_message", (ev) => {
    if (replySignal && replySignal.channel === ev.channel) {
      replySignal = null;
    }
  });

  src.on("agent_reply", (ev) => {
    if (!notifyOnReply) return;
    replySignal = {
      kind: "complete",
      text: ev.text,
      ts: ev.ts || Date.now(),
      channel: ev.channel,
      label: ev.label,
    };
  });

  src.on("agent_offline", (ev) => {
    ctx.event({ type: "agentchattr-offline", text: `${ev.label} が作業中にオフラインになりました` });
  });

  src.on("paused", (isPaused) => {
    ctx.event({
      type: "agentchattr-paused",
      text: isPaused ? "agentchattr が一時停止されました" : "agentchattr が再開されました",
    });
  });

  src.on("state", (st) => {
    if (!st.online) {
      replySignal = null;
      ctx.update({
        online: false,
        activity: null,
        signal: null,
        tail: "",
        tailKind: null,
        role: null,
        mode: null,
        model: null,
        note: st.error || "agentchattr に接続できません",
      });
      return;
    }

    const busy = st.busyAgents.length > 0;
    if (busy) {
      // Someone started working again; drop an older "reply complete" banner so live work shows cleanly
      replySignal = null;
    }

    let signal = null;
    let sigChannel = null;
    let sigLabel = null;
    if (st.pendingCard) {
      if (st.pendingCard.kind === "question" && notifyOnDecision) {
        signal = { kind: "question", text: st.pendingCard.text, ts: st.pendingCard.ts };
        sigChannel = st.pendingCard.channel;
        sigLabel = st.pendingCard.label;
      } else if (st.pendingCard.kind === "approval" && notifyOnProposal) {
        signal = { kind: "approval", text: st.pendingCard.text, ts: st.pendingCard.ts };
        sigChannel = st.pendingCard.channel;
        sigLabel = st.pendingCard.label;
      }
    }
    if (!signal && replySignal) {
      signal = { kind: "complete", text: replySignal.text, ts: replySignal.ts };
      sigChannel = replySignal.channel;
      sigLabel = replySignal.label;
    }

    const onlineNames = st.onlineAgents.map((a) => a.label).join(", ");
    const note = `agentchattr ${st.url}（オンライン ${st.onlineAgents.length}名${onlineNames ? `: ${onlineNames}` : ""}${st.paused ? "・一時停止中" : ""}）`;

    if (busy) {
      const names = st.busyAgents.map((a) => a.label);
      ctx.update({
        online: true,
        activity: "running",
        signal,
        tail: `${names.join("・")} が応答中…`,
        tailKind: null,
        role: "CHATTR",
        mode: st.lastChannel ? `#${st.lastChannel}` : null,
        model: names.join(", "),
        note,
      });
      return;
    }

    if (signal) {
      ctx.update({
        online: true,
        activity: "idle",
        signal,
        tail: signal.text,
        tailKind: signal.kind === "complete" ? "output" : null,
        role: "CHATTR",
        mode: sigChannel ? `#${sigChannel}` : null,
        model: sigLabel,
        note,
      });
      return;
    }

    ctx.update({
      online: true,
      activity: "idle",
      signal: null,
      tail: "",
      tailKind: null,
      role: null,
      mode: null,
      model: null,
      note,
    });
  });

  src.start();
  return () => src.stop();
};
