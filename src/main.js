const {
  app,
  BrowserWindow,
  WebContentsView,
  ipcMain,
  session,
  shell,
  dialog,
  globalShortcut,
  screen,
} = require("electron");
const fs = require("fs");
const path = require("path");
const apiTab = require("./api");

const API_ID = "__api__"; // id of the built-in API + MCP tab

// Optional separate data folder (used for testing without touching real data).
if (process.env.CLAUDE_DUO_DATA) app.setPath("userData", process.env.CLAUDE_DUO_DATA);

const CLAUDE_URL = "https://claude.ai/new";
const BAR_HEIGHT = 44; // height of the profile tab bar (ui/index.html)
const TOGGLE_HOTKEY = "Control+Alt+Space";
// Hosts allowed to load inside the app: claude.ai and its sign-in pages.
// Everything else opens in the user's normal browser.
const IN_APP_HOSTS = ["claude.ai", "anthropic.com", "accounts.google.com", "appleid.apple.com"];

let win = null; // the single main window
const views = new Map(); // profile id -> WebContentsView (kept alive for fast switching)
let activeId = null;

// ---------- storage ----------

const dataFile = () => path.join(app.getPath("userData"), "duo.json");

function loadData() {
  try {
    const d = JSON.parse(fs.readFileSync(dataFile(), "utf8"));
    return {
      profiles: Array.isArray(d.profiles) ? d.profiles : [],
      lastActive: d.lastActive ?? null,
      bounds: d.bounds ?? null,
    };
  } catch {
    return { profiles: [], lastActive: null, bounds: null };
  }
}

function saveData(patch) {
  const d = { ...loadData(), ...patch };
  fs.writeFileSync(dataFile(), JSON.stringify(d, null, 2));
  return d;
}

const profiles = () => loadData().profiles;
const partitionOf = (id) => `persist:p-${id}`;

function cleanName(name) {
  const n = String(name ?? "").trim().slice(0, 40);
  if (!n) throw new Error("Nama profil tidak boleh kosong");
  return n;
}

// ---------- url safety ----------

function isInAppUrl(url) {
  try {
    const { protocol, hostname } = new URL(url);
    if (protocol !== "https:") return false;
    return IN_APP_HOSTS.some((h) => hostname === h || hostname.endsWith("." + h));
  } catch {
    return false;
  }
}

function openExternal(url) {
  try {
    if (["https:", "http:", "mailto:"].includes(new URL(url).protocol)) shell.openExternal(url);
  } catch {
    /* ignore malformed urls */
  }
}

// ---------- profile views ----------

// Present as plain Chrome: some sign-in pages refuse "Electron" user agents.
function cleanUserAgent(ua) {
  return ua.replace(/\s?Electron\/\S+/, "").replace(/\s?claude-duo\/\S+/i, "");
}

function setupSession(ses) {
  ses.setUserAgent(cleanUserAgent(ses.getUserAgent()));
  const allowed = new Set(["media", "clipboard-read", "clipboard-sanitized-write", "notifications", "fullscreen"]);
  ses.setPermissionRequestHandler((wc, permission, cb, details) => {
    cb(allowed.has(permission) && isInAppUrl(details.requestingUrl || wc.getURL()));
  });
}

function guard(wc) {
  wc.setWindowOpenHandler(({ url }) => {
    if (isInAppUrl(url)) {
      // Sign-in popups: same session as the profile, so the login lands there.
      return { action: "allow", overrideBrowserWindowOptions: { autoHideMenuBar: true, parent: win } };
    }
    openExternal(url);
    return { action: "deny" };
  });
  wc.on("will-navigate", (e, url) => {
    if (!isInAppUrl(url)) {
      e.preventDefault();
      openExternal(url);
    }
  });
  wc.on("before-input-event", (e, input) => {
    if (handleShortcut(input)) e.preventDefault();
  });
}

function layoutViews() {
  if (!win) return;
  const [width, height] = win.getContentSize();
  for (const view of views.values()) {
    view.setBounds({ x: 0, y: BAR_HEIGHT, width, height: Math.max(0, height - BAR_HEIGHT) });
  }
}

// The API + MCP tab: a local page (ui/api.html) with its own preload.
function createApiView() {
  const view = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, "api-preload.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  view.setBackgroundColor("#262624");
  const wc = view.webContents;
  // Links in Claude's answers open in the normal browser; the page never navigates.
  wc.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: "deny" };
  });
  wc.on("will-navigate", (e, url) => {
    e.preventDefault();
    openExternal(url);
  });
  wc.on("before-input-event", (e, input) => {
    if (handleShortcut(input)) e.preventDefault();
  });
  wc.loadFile(path.join(__dirname, "..", "ui", "api.html"));
  return view;
}

function getOrCreateView(id) {
  let view = views.get(id);
  if (view) return view;
  if (id === API_ID) {
    view = createApiView();
    win.contentView.addChildView(view);
    views.set(id, view);
    layoutViews();
    return view;
  }
  const ses = session.fromPartition(partitionOf(id));
  setupSession(ses);
  view = new WebContentsView({
    webPreferences: { session: ses, contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  view.setBackgroundColor("#262624");
  guard(view.webContents);
  view.webContents.loadURL(CLAUDE_URL);
  win.contentView.addChildView(view);
  views.set(id, view);
  layoutViews();
  return view;
}

function activate(id) {
  if (id && id !== API_ID && !profiles().some((p) => p.id === id)) id = null;
  activeId = id;
  if (id) getOrCreateView(id);
  for (const [vid, view] of views) view.setVisible(vid === id);
  if (id) views.get(id).webContents.focus();
  const name = id === API_ID ? "API + MCP" : profiles().find((p) => p.id === id)?.name;
  win.setTitle(name ? `Claude Duo — ${name}` : "Claude Duo");
  saveData({ lastActive: id });
  win.webContents.send("state", state());
}

function destroyView(id) {
  const view = views.get(id);
  if (!view) return;
  win.contentView.removeChildView(view);
  view.webContents.close();
  views.delete(id);
}

const state = () => ({ profiles: profiles(), activeId });

// ---------- keyboard ----------

function handleShortcut(input) {
  if (input.type !== "keyDown" || !input.control || input.alt || input.meta) return false;
  const list = profiles();
  if (input.key === "0" && !input.shift) {
    activate(API_ID);
    return true;
  }
  if (/^[1-9]$/.test(input.key) && !input.shift) {
    const p = list[Number(input.key) - 1];
    if (p) activate(p.id);
    return true;
  }
  if (input.key === "Tab" && list.length > 1) {
    const i = list.findIndex((p) => p.id === activeId);
    const next = list[(i + (input.shift ? -1 : 1) + list.length) % list.length];
    activate(next.id);
    return true;
  }
  if (input.key.toLowerCase() === "r" && !input.shift && activeId) {
    views.get(activeId)?.webContents.reload();
    return true;
  }
  return false;
}

function toggleWindow() {
  if (!win) return;
  if (win.isVisible() && win.isFocused() && !win.isMinimized()) {
    win.hide();
  } else {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    if (activeId) views.get(activeId)?.webContents.focus();
  }
}

// ---------- main window ----------

function saveBounds() {
  saveData({ bounds: { ...win.getNormalBounds(), maximized: win.isMaximized() } });
}

// Only reuse the saved position if it is still on a connected monitor.
function visibleBounds(b) {
  if (!b) return null;
  const sizeOnly = { width: b.width, height: b.height, maximized: b.maximized };
  if (!Number.isFinite(b.x) || !Number.isFinite(b.y)) return sizeOnly;
  const onScreen = screen.getAllDisplays().some(({ workArea: a }) =>
    b.x + 100 > a.x && b.x + 100 < a.x + a.width && b.y + 20 > a.y && b.y + 20 < a.y + a.height
  );
  return onScreen ? b : sizeOnly;
}

function createWindow() {
  const { lastActive } = loadData();
  const bounds = visibleBounds(loadData().bounds);
  win = new BrowserWindow({
    width: bounds?.width ?? 1200,
    height: bounds?.height ?? 820,
    x: bounds?.x,
    y: bounds?.y,
    minWidth: 520,
    minHeight: 400,
    title: "Claude Duo",
    autoHideMenuBar: true,
    backgroundColor: "#262624",
    icon: path.join(__dirname, "..", "app-icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  if (bounds?.maximized) win.maximize();

  win.on("page-title-updated", (e) => e.preventDefault());
  win.on("resize", layoutViews);
  win.on("close", saveBounds);
  win.on("closed", () => (win = null));

  const bar = win.webContents;
  bar.setWindowOpenHandler(() => ({ action: "deny" }));
  bar.on("will-navigate", (e) => e.preventDefault());
  bar.on("before-input-event", (e, input) => {
    if (handleShortcut(input)) e.preventDefault();
  });
  bar.once("did-finish-load", () => activate(lastActive ?? profiles()[0]?.id ?? null));
  bar.loadFile(path.join(__dirname, "..", "ui", "index.html"));
}

// ---------- IPC (tab bar only) ----------

function handle(channel, fn) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!win || event.sender !== win.webContents) throw new Error("Tidak diizinkan");
    return fn(...args);
  });
}

handle("duo:state", () => state());

handle("duo:add", (name) => {
  const p = { id: Date.now().toString(36), name: cleanName(name) };
  saveData({ profiles: [...profiles(), p] });
  activate(p.id);
});

handle("duo:rename", (id, name) => {
  const list = profiles();
  const p = list.find((x) => x.id === id);
  if (!p) throw new Error("Profil tidak ditemukan");
  p.name = cleanName(name);
  saveData({ profiles: list });
  activate(activeId);
});

handle("duo:activate", (id) => activate(id));

handle("duo:reload", () => activeId && views.get(activeId)?.webContents.reload());

handle("duo:delete", async (id) => {
  const p = profiles().find((x) => x.id === id);
  if (!p) return;
  const { response } = await dialog.showMessageBox(win, {
    type: "warning",
    buttons: ["Hapus", "Batal"],
    defaultId: 1,
    cancelId: 1,
    title: "Hapus profil",
    message: `Hapus profil "${p.name}"?`,
    detail: "Login dan data tersimpan profil ini ikut dihapus dari komputer ini. Akun claude.ai-nya sendiri tidak terhapus.",
  });
  if (response !== 0) return;

  destroyView(id);
  const rest = profiles().filter((x) => x.id !== id);
  saveData({ profiles: rest });
  const ses = session.fromPartition(partitionOf(id));
  await ses.clearStorageData();
  await ses.clearCache();
  const dir = path.join(app.getPath("userData"), "Partitions", `p-${id}`);
  fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }, () => {});
  activate(activeId === id ? rest[0]?.id ?? null : activeId);
});

// ---------- lifecycle ----------

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
  app.whenReady().then(() => {
    apiTab.setup(() => views.get(API_ID)?.webContents);
    createWindow();
    globalShortcut.register(TOGGLE_HOTKEY, toggleWindow);
  });
  // Stop MCP server processes before exiting (they would outlive the app on Windows).
  let quitting = false;
  app.on("before-quit", (e) => {
    if (quitting) return;
    e.preventDefault();
    quitting = true;
    if (win && !win.isDestroyed()) saveBounds();
    globalShortcut.unregisterAll();
    apiTab.shutdown().finally(() => app.exit(0));
  });
  app.on("window-all-closed", () => app.quit());
}
