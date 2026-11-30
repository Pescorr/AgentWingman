# Antigravity アドオン

Google Antigravity（Antigravity CLI `agy` / Antigravity 2.0 / Antigravity IDE）の稼働状況を、
会話ログ `transcript.jsonl` の読み取り専用監視によって AgentWingman に表示するアドオンです。

## 何が表示されるか

| 項目 | 表示内容 |
|---|---|
| 状態 (`activity`) | 思考中 (`thinking`) / 回答作成中 (`writing`) / 作業中 (`running`) / 待機中 (`idle`) |
| 合図 (`signal`) | `ask_question` による質問待ち (`question`)、最終応答の完了 (`complete`)、ステップ失敗時のエラー (`error`) |
| 思考内容・回答 (`tail`) | `PLANNER_RESPONSE` の `thinking`（水色）および最終 `content`（白）をパネル・画面オーバーレイに表示 |
| 作業内容 (`ctx.work`) | `read_file` / `edit_file` / `write_file` / `run_command` / `call_mcp_tool` / `search_web` / `invoke_subagent` などの実行を画面オーバーレイの「作業内容」へ 1 件ずつ出力 |
| イベント (`ctx.event`) | `invoke_subagent` 実行時に `subtask-start`（サブエージェント出撃！） |
| タグ | ロール (`AGY`)、使用モデル名 (`model`)、コンテキスト使用量 (`input_tokens + cache_read_tokens`) |

## 使い方

1. AgentWingman のトレイ（または右クリックメニュー）→ **アドオン** → **Antigravity** にチェックを入れるだけで有効になります。
2. Antigravity 側の設定ファイル（`~/.gemini/config/hooks.json` 等）の変更は不要です。

## 設定（`config.json` の `addons.antigravity.settings`）

| キー | 既定値 | 内容 |
|---|---|---|
| `brainDirs` | `"auto"` | 監視する `brain` フォルダ。`"auto"` で `~/.gemini/antigravity-cli/brain`、`~/.gemini/antigravity/brain`、`~/.gemini/antigravity-ide/brain` のうち存在するものを自動検出します。文字列または配列で個別指定も可能です |
| `staleSeconds` | `180` | 最後の更新からこの秒数を過ぎると「待機中」に戻ります |
| `toolLogs` | `true` | ツール呼び出しを画面オーバーレイの「作業内容」ルートへ送るか |
| `showStepUpdates` | `false` | `update_steps`（チェックリスト更新）を作業内容ログに含めるか |

## 調査結果と方式選定（`docs/AI_ADDON_GUIDE.md` 準拠）

### 調査表

| # | 調査項目 | 結果と根拠 |
|---|---|---|
| 1 | 取得したい情報 | 思考中・作業中・待機中の状態、思考本文、最終回答、ツール実行内容、質問・完了・エラー合図、モデル名、コンテキスト量 |
| 2 | 公式の状態 API | `ConversationService`（Connect HTTP+JSON）があるが、起動中のセッション内環境変数 `ANTIGRAVITY_LS_ADDRESS` と `ANTIGRAVITY_CSRF_TOKEN` が必要で外部プロセスから直接接続できない（根拠: `~/.gemini/antigravity-cli/builtin/skills/conversations/SKILL.md` L24-L42） |
| 3 | 公式フック | `~/.gemini/config/hooks.json` に `SessionStart` / `PreInvocation` / `PreToolUse` / `PostToolUse` / `PostInvocation` / `Stop` があるが、**同期実行のみでエージェントループをブロック**し、`PreToolUse` は `decision` 出力が必須で権限確認と干渉しやすい（根拠: `~/.gemini/antigravity-cli/builtin/skills/agy-customizations/docs/hooks.md` L85-L107, L213-L219, L426-L429） |
| 4 | 生成中本文の取得手段 | `transcript.jsonl` の `PLANNER_RESPONSE` 行に `thinking`・`content`・`tool_calls`・`model`・`input_tokens`・`cache_read_tokens` がステップ単位でリアルタイム追記される（実測確認: `~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl`） |
| 5 | 状態を書き出すファイル | `~/.gemini/antigravity-cli/brain/<conversationId>/.system_generated/logs/transcript.jsonl`（製品別に `antigravity-cli` / `antigravity` / `antigravity-ide`、`hooks.md` L173-L179） |
| 6 | ポート番号 | ファイル監視方式のため不要 |
| 7 | 起動方法・設定変更 | 不要（完全読み取り専用） |
| 8 | ログ形式 | 1 行 1 JSON の JSONL。`tool_calls[].args` の値は JSON 文字列として格納されるためパースして展開 |

### 方式 D（ファイル監視）を選んだ理由

- **設定変更不要・読み取り専用**で Antigravity 本体の設定を一切書き換えない。
- 同期フックと異なり **Antigravity の実行速度を一切遅くしない**。
- フックには含まれない **思考本文 (`thinking`)・回答本文 (`content`)・モデル名・CTX（トークン数）** まで一括で取得できる。

## 実機確認の手順

1. AgentWingman を起動し、トレイ → **アドオン** → **Antigravity** をオンにします（接続ランプに `AGY` が点灯します）。
2. Antigravity CLI（`agy`）で通常どおり会話を開始します。
3. 思考中・ツール実行中にキャラクターが「思考中／作業中」に変わり、パネルにモデル名・CTX・思考本文が表示され、画面オーバーレイ（作業内容）にツール実行が流れ、応答終了時に「タスク完了」の合図が出れば成功です。

## 注意

- 読み取り専用で動作し、Antigravity のファイルや設定は一切変更しません。
- 会話の内容（依頼・思考・回答）は画面表示のために一時的に扱うだけで、ログファイルには保存しません。
- Antigravity のアップデートで `transcript.jsonl` の構造が変わった場合は、一部情報が取れなくなることがあります。
