// Wires the API + MCP tab: IPC handlers (only the API view may call them)
// and event forwarding to that view.
const { ipcMain, shell } = require("electron");
const store = require("./store");
const mcp = require("./mcp");
const chat = require("./chat");

const ATTACH_LIMIT = 20 * 1024 * 1024;

function setup(getApiContents) {
  store.init();

  const send = (event, payload) => {
    const wc = getApiContents();
    if (wc && !wc.isDestroyed()) wc.send("api:event", event, payload);
  };
  chat.setSender(send);
  mcp.setOnChange(() => send("mcp", mcp.status()));

  const handle = (channel, fn) =>
    ipcMain.handle(channel, (event, ...args) => {
      const wc = getApiContents();
      if (!wc || event.sender !== wc) throw new Error("Tidak diizinkan");
      return fn(...args);
    });

  handle("api:init", () => ({
    settings: store.getSettings(),
    models: store.MODELS,
    efforts: store.EFFORTS,
    chats: store.listChats(),
    mcp: mcp.status(),
  }));
  handle("api:settings", (patch) => store.saveSettings(patch || {}));
  handle("api:chats", () => store.listChats());
  handle("api:chat", (id) => {
    const c = store.getChat(String(id));
    return c ? { ...c, running: chat.isRunning(c.id), approvals: chat.pendingFor(c.id) } : null;
  });
  handle("api:delete-chat", (id) => {
    chat.discard(String(id));
    store.deleteChat(String(id));
    return store.listChats();
  });
  handle("api:send", (chatId, content) => chat.sendMessage(chatId ? String(chatId) : null, sanitizeContent(content)));
  handle("api:stop", (chatId) => chat.stop(String(chatId)));
  handle("api:approve", (reqId, answer) => chat.answerApproval(String(reqId), String(answer)));
  handle("api:mcp-reload", () => mcp.reload());
  handle("api:mcp-open", () => shell.openPath(store.mcpConfigPath()));
  handle("api:open-console", () => shell.openExternal("https://console.anthropic.com/settings/keys"));

  mcp.reload();
}

// Only accept the block shapes the UI creates.
function sanitizeContent(content) {
  if (!Array.isArray(content)) throw new Error("Format pesan tidak valid");
  let size = 0;
  const out = [];
  for (const b of content) {
    if (b?.type === "text" && typeof b.text === "string" && b.text.trim()) {
      out.push({ type: "text", text: b.text });
    } else if (b?.type === "image" && /^image\/(png|jpeg|gif|webp)$/.test(b.media_type) && typeof b.data === "string") {
      size += b.data.length;
      out.push({ type: "image", source: { type: "base64", media_type: b.media_type, data: b.data } });
    } else if (b?.type === "pdf" && typeof b.data === "string") {
      size += b.data.length;
      out.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data: b.data }, title: String(b.name || "dokumen.pdf").slice(0, 200) });
    } else if (b?.type === "file-text" && typeof b.text === "string") {
      size += b.text.length;
      out.push({ type: "text", text: `<file name="${String(b.name).replace(/"/g, "")}">\n${b.text}\n</file>` });
    }
  }
  if (size > ATTACH_LIMIT) throw new Error("Lampiran terlalu besar (maks 20 MB total)");
  // Text first is fine, but documents/images read best before the question.
  out.sort((a, b) => (a.type === "text" && !a.text.startsWith("<file") ? 1 : 0) - (b.type === "text" && !b.text.startsWith("<file") ? 1 : 0));
  return out;
}

module.exports = {
  setup,
  // Close MCP servers (kills their processes); never wait more than 3 s.
  shutdown: () => Promise.race([mcp.disconnectAll(), new Promise((r) => setTimeout(r, 3000))]),
};
