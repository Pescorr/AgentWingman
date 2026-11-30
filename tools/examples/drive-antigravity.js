// Example --drive script for tools/addon-harness.js: simulates Antigravity writing transcript.jsonl steps.
//   node tools/addon-harness.js addons/antigravity --settings '{"brainDirs":"<tmp>"}' --seconds 4 --drive tools/examples/drive-antigravity.js --expect-online
const fs = require("fs");
const path = require("path");

module.exports = async (log) => {
  const brainDir = process.env.HARNESS_BRAIN_DIR;
  if (!brainDir) throw new Error("HARNESS_BRAIN_DIR env var is required");
  const convDir = path.join(brainDir, "demo-conv-001", ".system_generated", "logs");
  fs.mkdirSync(convDir, { recursive: true });
  const file = path.join(convDir, "transcript.jsonl");
  const append = (obj) => fs.appendFileSync(file, JSON.stringify({ created_at: new Date().toISOString(), ...obj }) + "\n");
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  await wait(300);
  log("user_input");
  append({ step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", content: "テストしてください" });

  await wait(500);
  log("thinking + tool_call");
  append({
    step_index: 1,
    source: "MODEL",
    type: "PLANNER_RESPONSE",
    status: "DONE",
    model: "gemini-4-neon-high",
    input_tokens: 12000,
    cache_read_tokens: 34000,
    output_tokens: 220,
    thinking: "設定ファイルを確認して原因を調べます。",
    tool_calls: [
      { name: "read_file", args: { Path: JSON.stringify("R:\\AI\\AgentWingman\\package.json") } },
      { name: "invoke_subagent", args: { Role: JSON.stringify("Codebase Researcher"), TypeName: JSON.stringify("research") } },
    ],
  });

  await wait(500);
  log("ask_question");
  append({
    step_index: 2,
    source: "MODEL",
    type: "PLANNER_RESPONSE",
    status: "DONE",
    model: "gemini-4-neon-high",
    input_tokens: 15000,
    cache_read_tokens: 34000,
    output_tokens: 80,
    tool_calls: [
      { name: "ask_question", args: { questions: JSON.stringify([{ question: "このままビルドしてよろしいですか？" }]) } },
    ],
  });

  await wait(500);
  log("complete");
  append({
    step_index: 3,
    source: "MODEL",
    type: "PLANNER_RESPONSE",
    status: "DONE",
    model: "gemini-4-neon-high",
    input_tokens: 16000,
    cache_read_tokens: 34000,
    output_tokens: 120,
    content: "すべての確認が完了しました。",
  });
};
