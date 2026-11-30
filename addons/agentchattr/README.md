# agentchattr アドオン

ローカルで動いている **agentchattr**（既定: `http://127.0.0.1:8300`）を読み取り専用で見張り、エージェントの作業状態・質問待ち・提案の承認待ち・返答完了を AgentWingman のキャラクター・パネル・画面オーバーレイに知らせる後付けアドオンです。

- **`agentchattr` 側の変更は不要**（GET 読み取りのみ）
- **`AgentWingman` 本体の変更も不要**
- 不要になったときは **トレイ → アドオン でチェックを外す**か、この `addons\agentchattr\` フォルダを削除するだけで完全に元の状態に戻ります

---

## 何が表示されるか

| agentchattr の状況 | AgentWingman の表示 |
|---|---|
| いずれかのエージェントが応答中（`busy: true`） | **作業中**（`running`）。パネルに `#チャンネル`・稼働エージェント名・`<名前> が応答中…` を表示 |
| `choices` 付き質問カード（`type: "decision"`・未回答） | **質問があります**（`signal: question`・「!」で跳ねる＋音＋オーバーレイ中央帯）。選択肢クリックまたは同じチャンネルへの人間返信で自動解除 |
| ジョブ提案／ルール提案／セッション案（未承認） | **承認待ち**（`signal: approval`・手を振る＋音）。承認・却下・格下げ、または同じチャンネルへの人間返信で自動解除 |
| エージェントからの通常返答（`type: "chat"`） | **タスク完了**（`signal: complete`・バンザイ＋星＋音）。返答の冒頭要約を表示。同じチャンネルへ人間が返信するか、次の作業が始まると自動解除 |
| 作業中のエージェントがオフライン化／一時停止切替 | 吹き出し＋効果音（`ctx.event`） |
| `agentchattr` 未起動 | 接続ランプ消灯（`online: false`）。起動すると自動で再接続 |

※ 他のアドオン（`strata`・`claude-code` など）と同時有効にしても衝突しません。作業中は `running`（優先度 2）のため、`strata` 等の `thinking` / `writing`（優先度 4）のリアルタイム思考表示を邪魔せず、質問・承認・完了の合図だけ前面に出します。

---

## 使い方

1. `AgentWingman` を起動した状態で、タスクトレイのアイコンを右クリック
2. **アドオン → すべて再読み込み**（新しくフォルダを置いた初回のみ）
3. **アドオン → `agentchattr`** にチェックを入れる
4. `agentchattr`（`http://127.0.0.1:8300`）が動いていれば、パネル下部の `CHATTR` ランプが点灯します

※ キャラクタークリックからすぐチャット画面を開きたい場合は、AgentWingman のランチャーに `http://127.0.0.1:8300` のショートカットを追加しておくと便利です。

### 止め方・戻し方

- 一時停止: トレイ → アドオン → `agentchattr` のチェックを外す
- 完全削除: `addons\agentchattr\` フォルダを削除する（`agentchattr` 本体・`AgentWingman` 本体の設定やファイルは一切変更していないため、これだけで元に戻ります）

---

## 設定（`data\config.json` の `addons.agentchattr.settings`）

| キー | 既定値 | 内容 |
|---|---|---|
| `url` | `"http://127.0.0.1:8300"` | 接続先 URL（安全のため `127.0.0.1` / `localhost` / `::1` のみ許可） |
| `busyPollMs` | `1000` | エージェント稼働中のポーリング間隔（ms） |
| `idlePollMs` | `2000` | 待機中のポーリング間隔（ms） |
| `previewChars` | `80` | パネル／合図に出す本文要約の最大文字数 |
| `pendingLookbackMinutes` | `10` | アドオン起動時に過去の未回答カードをさかのぼる上限（分）。古い履歴での誤反応を防ぎます |
| `notifyOnDecision` | `true` | `choices` 付き質問で `question` 合図を出す |
| `notifyOnProposal` | `true` | ジョブ／ルール／セッション提案で `approval` 合図を出す |
| `notifyOnReply` | `true` | エージェントの通常返答で `complete` 合図を出す |
| `channelFilter` | `[]` | 監視対象チャンネル名の配列（空配列で全チャンネル対象） |

---

## 調査記録と方式の選定（`docs/AI_ADDON_GUIDE.md` 準拠）

### 調査結果

| # | 調査項目 | 結果（根拠） |
|---|---|---|
| 1 | 知らせたい情報 | エージェント稼働（`busy`）、`choices` 質問待ち（`decision`）、各種提案の承認待ち（`job_proposal` / `rule_proposal` / `session_draft`）、通常返答（`chat`）、一時停止・オフライン |
| 2 | 公式の状態 API | 既存 REST API あり：`GET /api/status`（`agentchattr/app/app.py:1762`、`agents.py:18-30`）、`GET /api/settings`（`app.py:1769`）、`GET /api/messages`（`app.py:1728`、`store.py:124-134`）。認証は `GET /` の HTML に埋め込まれる `window.__SESSION_TOKEN__` を `X-Session-Token` ヘッダで渡す（`app.py:247-297`） |
| 3 | 公式フック／通知 | 外部向けフック機構はなし（内部 WebSocket `/ws` はブラウザ向け、`app.py:1113`） |
| 4 | 生成中の本文 | なし（確定メッセージのみ `store` に記録される） |
| 5 | 状態を書き出すファイル | `app/data/agentchattr_log.jsonl` 等はあるが、稼働中 `busy` 状態はメモリ上（`mcp_bridge.py:30-32, 769-778`）のみでファイルには出ない |
| 6 | ポート番号 | 既定 `8300`（`config.toml` `[server] port`、`app.py:241`） |
| 7 | 起動方法 | ローカル Python（FastAPI / Uvicorn）サーバー |
| 8 | ストリーム形式 | 該当なし（確定メッセージの JSON 配列） |

### 選んだ方式：方式 A（既存 HTTP API の読み取り専用ポーリング）

- `GET /`（セッショントークン取得）＋ `GET /api/status` ＋ `GET /api/settings` ＋ `GET /api/messages?since_id=...` のみを使用
- `agentchattr` 本体のコード・設定ファイルを一切変更せずに、メモリ上の `busy` 状態とメッセージ／カード状態をまとめて取得できる
- `agentchattr` サーバー再起動でセッショントークンが変わった場合も、HTTP `403` を検出して自動で再取得する
- 会話本文は表示用の短い要約をメモリ上で扱うのみで、ファイルやログ（`ctx.log`）には一切書き出さない

---

## 注意

- 通信先はローカルループバック（`127.0.0.1` / `localhost` / `::1`）のみに制限しています
- 待ち受けポートは開かないため、他のソフトや複数テストとのポート衝突は起きません
