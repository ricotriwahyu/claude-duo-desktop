// Chat loop: streams Claude's reply, runs MCP tools after the user approves
// each call, and saves the conversation in Messages API format.
const Anthropic = require("@anthropic-ai/sdk");
const store = require("./store");
const mcp = require("./mcp");

const AnthropicClient = Anthropic.default || Anthropic;
const running = new Map(); // chatId -> AbortController
const pendingApprovals = new Map(); // reqId -> { done, payload }
const alwaysAllowed = new Set(); // api tool names allowed for this app session
const deleted = new Set(); // chats deleted while a turn was still running

// Never write a chat back after the user deleted it.
function save(chat) {
  if (!deleted.has(chat.id)) store.saveChat(chat);
}

let send = () => {}; // (event, payload) -> renderer

function client() {
  const apiKey = store.getApiKey();
  if (!apiKey) throw new Error("API key belum diisi. Buka Pengaturan (âš™) dan masukkan API key.");
  return new AnthropicClient({ apiKey });
}

function titleFrom(content) {
  const text = (Array.isArray(content) ? content : [{ type: "text", text: content }])
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join(" ")
    .trim();
  return (text || "Chat dengan lampiran").replace(/\s+/g, " ").slice(0, 60);
}

// A conversation must never end with tool_use blocks that have no results
// (e.g. after a crash): close them so the next request is valid.
function closeDanglingToolUses(messages) {
  const last = messages[messages.length - 1];
  if (last?.role !== "assistant" || !Array.isArray(last.content)) return;
  const ids = last.content.filter((b) => b.type === "tool_use").map((b) => b.id);
  if (ids.length === 0) return;
  messages.push({
    role: "user",
    content: ids.map((id) => ({ type: "tool_result", tool_use_id: id, is_error: true, content: "Dibatalkan." })),
  });
}

function requestApproval(chatId, block, signal) {
  const info = mcp.describe(block.name) || { server: "?", tool: block.name };
  if (alwaysAllowed.has(block.name)) return Promise.resolve("once");
  const reqId = `${chatId}:${block.id}`;
  return new Promise((resolve) => {
    const done = (answer) => {
      pendingApprovals.delete(reqId);
      signal.removeEventListener("abort", onAbort);
      resolve(answer);
    };
    const onAbort = () => done("deny");
    signal.addEventListener("abort", onAbort);
    const payload = { chatId, reqId, name: block.name, server: info.server, tool: info.tool, input: block.input };
    pendingApprovals.set(reqId, { done, payload });
    send("approval", payload);
  });
}

function answerApproval(reqId, answer) {
  const pending = pendingApprovals.get(reqId);
  if (!pending) return;
  if (answer === "always") alwaysAllowed.add(pending.payload.name);
  pending.done(answer === "deny" ? "deny" : "once");
}

/** Approvals still waiting for an answer in a chat (to restore the UI). */
function pendingFor(chatId) {
  return [...pendingApprovals.values()].filter((p) => p.payload.chatId === chatId).map((p) => p.payload);
}

/** Stop a chat's turn and make sure nothing writes it again. */
function discard(chatId) {
  deleted.add(chatId);
  running.get(chatId)?.abort();
}

function friendlyError(e) {
  if (e instanceof AnthropicClient.AuthenticationError) return "API key tidak valid. Periksa di Pengaturan.";
  if (e instanceof AnthropicClient.PermissionDeniedError) return `Akses ditolak: ${e.message}`;
  if (e instanceof AnthropicClient.RateLimitError) return "Kena rate limit API. Tunggu sebentar lalu coba lagi.";
  if (e instanceof AnthropicClient.BadRequestError) return `Permintaan ditolak API: ${e.message}`;
  if (e instanceof AnthropicClient.InternalServerError) return "Server Anthropic sedang bermasalah. Coba lagi nanti.";
  if (e instanceof AnthropicClient.APIConnectionError) return "Tidak bisa terhubung ke Anthropic. Periksa internet.";
  if (e instanceof AnthropicClient.APIError) return `Error API ${e.status ?? ""}: ${e.message}`;
  return String(e?.message || e);
}

async function runTurn(chat, controller) {
  const api = client();
  const settings = store.getSettings();
  const { signal } = controller;

  for (let step = 0; step < 50; step++) {
    const tools = mcp.apiTools();
    const params = {
      model: settings.model,
      max_tokens: 64000,
      messages: chat.messages,
      thinking: { type: "adaptive", display: "summarized" },
      output_config: { effort: settings.effort },
    };
    if (settings.system.trim()) params.system = settings.system;
    if (tools.length) params.tools = tools;
    // Server-side fallback when the model declines (not offered for Haiku).
    if (settings.model !== "claude-haiku-5-5") {
      params.betas = ["server-side-fallback-2026-07-01"];
      params.fallbacks = "default";
    }

    send("turn-start", { chatId: chat.id });
    const stream = api.beta.messages.stream(params, { signal });
    stream.on("streamEvent", (ev) => {
      if (ev.type === "content_block_start") {
        const b = ev.content_block;
        send("block-start", { chatId: chat.id, index: ev.index, type: b.type, name: b.name, from: b.from?.model, to: b.to?.model });
      } else if (ev.type === "content_block_delta") {
        if (ev.delta.type === "text_delta") send("delta", { chatId: chat.id, index: ev.index, kind: "text", text: ev.delta.text });
        else if (ev.delta.type === "thinking_delta") send("delta", { chatId: chat.id, index: ev.index, kind: "thinking", text: ev.delta.thinking });
      }
    });

    const message = await stream.finalMessage();
    // Keep the full content (thinking, fallback blocks...) unchanged for the next request.
    chat.messages.push({ role: "assistant", content: message.content });
    save(chat);
    send("saved", { chatId: chat.id, usage: message.usage, model: message.model });

    if (message.stop_reason === "refusal") {
      send("notice", { chatId: chat.id, text: "Claude menolak permintaan ini." });
      return;
    }
    if (message.stop_reason === "pause_turn") continue;

    const toolUses = message.content.filter((b) => b.type === "tool_use");
    if (toolUses.length === 0) return;
    if (message.stop_reason === "max_tokens") {
      closeDanglingToolUses(chat.messages);
      save(chat);
      send("notice", { chatId: chat.id, text: "Jawaban terpotong (batas token). Tool tidak dijalankan." });
      return;
    }

    // All results go back in ONE user message.
    const results = [];
    for (const block of toolUses) {
      if (signal.aborted) {
        results.push({ type: "tool_result", tool_use_id: block.id, is_error: true, content: "Dibatalkan pengguna." });
        continue;
      }
      const answer = await requestApproval(chat.id, block, signal);
      if (answer === "deny") {
        results.push({
          type: "tool_result",
          tool_use_id: block.id,
          is_error: true,
          content: signal.aborted ? "Dibatalkan pengguna." : "Pengguna menolak menjalankan tool ini.",
        });
        continue;
      }
      send("tool-running", { chatId: chat.id, id: block.id });
      const res = await mcp.callTool(block.name, block.input);
      results.push({ type: "tool_result", tool_use_id: block.id, is_error: res.isError || undefined, content: res.content });
    }
    chat.messages.push({ role: "user", content: results });
    save(chat);
    send("saved", { chatId: chat.id });
    if (signal.aborted) return;
  }
  send("notice", { chatId: chat.id, text: "Berhenti setelah 50 langkah tool." });
}

/** Start a reply. `content` is an array of user content blocks. */
async function sendMessage(chatId, content) {
  let chat = chatId ? store.getChat(chatId) : null;
  if (!chat) chat = store.newChat();
  if (running.has(chat.id)) throw new Error("Chat ini masih berjalan");
  if (!Array.isArray(content) || content.length === 0) throw new Error("Pesan kosong");

  closeDanglingToolUses(chat.messages);
  if (chat.messages.length === 0) chat.title = titleFrom(content);
  chat.messages.push({ role: "user", content });
  save(chat);

  const controller = new AbortController();
  running.set(chat.id, controller);
  send("saved", { chatId: chat.id });

  runTurn(chat, controller)
    .catch((e) => {
      if (e instanceof AnthropicClient.APIUserAbortError || controller.signal.aborted) {
        send("notice", { chatId: chat.id, text: "Dihentikan." });
      } else {
        send("error", { chatId: chat.id, text: friendlyError(e) });
      }
    })
    .finally(() => {
      running.delete(chat.id);
      send("done", { chatId: chat.id });
    });

  return { chatId: chat.id };
}

function stop(chatId) {
  running.get(chatId)?.abort();
}

module.exports = {
  sendMessage,
  stop,
  answerApproval,
  pendingFor,
  discard,
  isRunning: (id) => running.has(id),
  setSender: (fn) => (send = fn),
};
