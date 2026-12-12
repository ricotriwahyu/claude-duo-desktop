// Local storage for the API tab: settings (API key encrypted with the OS
// keychain via safeStorage), MCP config, and saved conversations.
const { app, safeStorage } = require("electron");
const fs = require("fs");
const path = require("path");

const dir = () => path.join(app.getPath("userData"), "api");
const chatsDir = () => path.join(dir(), "chats");
const settingsFile = () => path.join(dir(), "settings.json");
const mcpFile = () => path.join(dir(), "mcp.json");

const MODELS = [
  { id: "claude-opus-5-5", label: "Claude Opus 5.5" },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
];
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const DEFAULT_SETTINGS = { model: "claude-opus-5-5", effort: "medium", system: "" };

const MCP_TEMPLATE = {
  mcpServers: {
    // Contoh (hapus tanda "_" di depan nama untuk mengaktifkan):
    _filesystem: {
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-filesystem", "C:\\Users\\NamaKamu\\Documents"],
    },
  },
};

function init() {
  fs.mkdirSync(chatsDir(), { recursive: true });
  if (!fs.existsSync(mcpFile())) {
    fs.writeFileSync(mcpFile(), JSON.stringify(MCP_TEMPLATE, null, 2));
  }
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJson(file, data) {
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

// ---------- settings ----------

function getSettings() {
  const s = { ...DEFAULT_SETTINGS, ...readJson(settingsFile(), {}) };
  const { apiKeyEnc, ...pub } = s;
  return { ...pub, hasApiKey: Boolean(apiKeyEnc) || Boolean(process.env.ANTHROPIC_API_KEY) };
}

function saveSettings(patch) {
  const cur = readJson(settingsFile(), {});
  const next = { ...cur };
  if (patch.model && MODELS.some((m) => m.id === patch.model)) next.model = patch.model;
  if (patch.effort && EFFORTS.includes(patch.effort)) next.effort = patch.effort;
  if (typeof patch.system === "string") next.system = patch.system.slice(0, 20000);
  if (typeof patch.apiKey === "string") {
    const key = patch.apiKey.trim();
    if (!key) delete next.apiKeyEnc;
    else {
      if (!safeStorage.isEncryptionAvailable()) throw new Error("Enkripsi Windows tidak tersedia");
      next.apiKeyEnc = safeStorage.encryptString(key).toString("base64");
    }
  }
  writeJson(settingsFile(), next);
  return getSettings();
}

function getApiKey() {
  const enc = readJson(settingsFile(), {}).apiKeyEnc;
  if (enc) {
    try {
      return safeStorage.decryptString(Buffer.from(enc, "base64"));
    } catch {
      // e.g. the data folder was copied from another PC/user: DPAPI can't read it.
      throw new Error("API key tersimpan tidak bisa dibaca di komputer/akun Windows ini. Masukkan ulang key di Pengaturan.");
    }
  }
  return process.env.ANTHROPIC_API_KEY || null;
}

// ---------- MCP config ----------

const mcpConfigPath = () => mcpFile();

function readMcpConfig() {
  const raw = fs.readFileSync(mcpFile(), "utf8");
  const cfg = JSON.parse(raw); // let syntax errors surface to the user
  return cfg && typeof cfg.mcpServers === "object" ? cfg.mcpServers : {};
}

// ---------- chats ----------

const chatFile = (id) => {
  if (!/^[a-z0-9]+$/.test(id)) throw new Error("ID chat tidak valid");
  return path.join(chatsDir(), `${id}.json`);
};

function listChats() {
  return fs
    .readdirSync(chatsDir())
    .filter((f) => f.endsWith(".json"))
    .map((f) => readJson(path.join(chatsDir(), f), null))
    .filter(Boolean)
    .map(({ id, title, updatedAt }) => ({ id, title, updatedAt }))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

function getChat(id) {
  return readJson(chatFile(id), null);
}

function newChat() {
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  return { id, title: "Chat baru", messages: [], updatedAt: Date.now() };
}

function saveChat(chat) {
  chat.updatedAt = Date.now();
  writeJson(chatFile(chat.id), chat);
}

function deleteChat(id) {
  fs.rmSync(chatFile(id), { force: true });
}

module.exports = {
  MODELS,
  EFFORTS,
  init,
  getSettings,
  saveSettings,
  getApiKey,
  mcpConfigPath,
  readMcpConfig,
  listChats,
  getChat,
  newChat,
  saveChat,
  deleteChat,
};
