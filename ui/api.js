const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

const ui = {
  messages: $("messages"),
  empty: $("empty"),
  chatList: $("chat-list"),
  input: $("input"),
  model: $("model"),
  effort: $("effort"),
  usage: $("usage"),
  send: $("send-btn"),
  stop: $("stop-btn"),
  attachments: $("attachments"),
  fileInput: $("file-input"),
};

const state = {
  currentId: null,
  chat: null,
  running: false,
  draft: null, // { blocks: [{type, name, text}] } while a reply streams
  approvals: new Map(), // reqId -> payload
  notices: [], // [{text, err}] for the current chat
  attachments: [], // pending files for the next message
  settings: null,
  mcp: [],
};

// ---------- markdown ----------

DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A") {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
  }
});
function md(text) {
  const div = el("div", "md");
  div.innerHTML = DOMPurify.sanitize(marked.parse(text || "", { gfm: true, breaks: false }));
  return div;
}

// ---------- rendering ----------

function toolResultMap(messages) {
  const map = new Map();
  for (const m of messages) {
    if (m.role !== "user" || !Array.isArray(m.content)) continue;
    for (const b of m.content) if (b.type === "tool_result") map.set(b.tool_use_id, b);
  }
  return map;
}

function resultText(r) {
  if (!r) return "";
  if (typeof r.content === "string") return r.content;
  return (r.content || []).map((c) => (c.type === "text" ? c.text : `[${c.type}]`)).join("\n");
}

function toolCard(name, input, result, live) {
  const d = el("details", "tool");
  const s = el("summary");
  s.append("🔧 ", el("code", "", name));
  let status;
  if (result) status = result.is_error ? el("span", "status err", "gagal / ditolak") : el("span", "status ok", "selesai");
  else status = el("span", "status wait", live ? "menunggu izin / berjalan…" : "tanpa hasil");
  s.append(status);
  d.append(s);
  if (result?.is_error) d.classList.add("error");
  const body = el("div", "body");
  body.append(el("div", "label", "Input"), el("pre", "", JSON.stringify(input ?? {}, null, 2)));
  if (result) body.append(el("div", "label", "Hasil"), el("pre", "", resultText(result).slice(0, 20000)));
  d.append(body);
  return d;
}

function thinkingBlock(text, open) {
  const d = el("details", "thinking");
  d.open = open;
  d.append(el("summary", "", "💭 Pemikiran"), el("div", "body", text));
  return d;
}

function renderUser(m, wrap) {
  const blocks = typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content;
  if (blocks.every((b) => b.type === "tool_result")) return null;
  const chips = el("div", "chips");
  for (const b of blocks) {
    if (b.type === "image") {
      const img = el("img", "thumb");
      img.src = `data:${b.source.media_type};base64,${b.source.data}`;
      img.alt = "gambar";
      chips.append(img);
    } else if (b.type === "document") chips.append(el("span", "chip", "📄 " + (b.title || "PDF")));
    else if (b.type === "text" && b.text.startsWith("<file name=")) {
      chips.append(el("span", "chip", "📄 " + (b.text.match(/^<file name="([^"]*)"/)?.[1] || "file")));
    }
  }
  if (chips.childElementCount) wrap.append(chips);
  for (const b of blocks) {
    if (b.type === "text" && !b.text.startsWith("<file name=")) wrap.append(el("div", "bubble", b.text));
  }
  return wrap;
}

function renderAssistant(m, results, wrap) {
  for (const b of m.content) {
    if (b.type === "thinking" && b.thinking) wrap.append(thinkingBlock(b.thinking, false));
    else if (b.type === "text") wrap.append(md(b.text));
    else if (b.type === "tool_use") wrap.append(toolCard(b.name, b.input, results.get(b.id), state.running));
    else if (b.type === "fallback") wrap.append(el("p", "notice", `${b.from?.model} menolak, dilanjutkan oleh ${b.to?.model}`));
  }
  return wrap;
}

function renderDraft() {
  const wrap = el("div", "msg assistant draft");
  if (!state.draft) return wrap;
  const blocks = state.draft.blocks.filter(Boolean);
  for (const b of blocks) {
    if (b.type === "thinking") {
      if (b.text) wrap.append(thinkingBlock(b.text, true));
    } else if (b.type === "text") wrap.append(md(b.text));
    else if (b.type === "tool_use") wrap.append(toolCard(b.name, null, null, true));
    else if (b.type === "fallback") wrap.append(el("p", "notice", `${b.from} menolak, dilanjutkan oleh ${b.to}`));
  }
  const caret = el("div", "caret");
  wrap.append(caret);
  return wrap;
}

function renderApprovals() {
  const frag = document.createDocumentFragment();
  for (const [reqId, p] of state.approvals) {
    const box = el("div", "approval");
    box.append(
      el("h3", "", `Izinkan tool "${p.tool}" dari server "${p.server}"?`),
      el("pre", "", JSON.stringify(p.input ?? {}, null, 2))
    );
    const row = el("div", "row");
    const btn = (label, cls, answer) => {
      const b = el("button", cls, label);
      b.type = "button";
      b.addEventListener("click", () => {
        state.approvals.delete(reqId);
        window.api.approve(reqId, answer);
        render();
      });
      return b;
    };
    row.append(
      btn("Izinkan sekali", "primary", "once"),
      btn("Selalu izinkan tool ini", "ghost", "always"),
      btn("Tolak", "danger", "deny")
    );
    box.append(row);
    frag.append(box);
  }
  return frag;
}

function render() {
  const nearBottom = ui.messages.scrollHeight - ui.messages.scrollTop - ui.messages.clientHeight < 80;
  ui.messages.replaceChildren();
  const msgs = state.chat?.messages ?? [];
  const results = toolResultMap(msgs);
  for (const m of msgs) {
    const wrap = el("div", `msg ${m.role}`);
    const node = m.role === "user" ? renderUser(m, wrap) : renderAssistant(m, results, wrap);
    if (node) ui.messages.append(node);
  }
  if (state.draft) ui.messages.append(renderDraft());
  ui.messages.append(renderApprovals());
  for (const n of state.notices) ui.messages.append(el("p", n.err ? "notice err" : "notice", n.text));
  ui.empty.hidden = msgs.length > 0 || state.draft || state.notices.length > 0;
  if (nearBottom || state.draft) ui.messages.scrollTop = ui.messages.scrollHeight;
  renderButtons();
}

// Cheap update while streaming: only redraw the draft.
let draftQueued = false;
function updateDraft() {
  if (draftQueued) return;
  draftQueued = true;
  requestAnimationFrame(() => {
    draftQueued = false;
    const old = ui.messages.querySelector(".draft");
    if (!old) return render();
    const nearBottom = ui.messages.scrollHeight - ui.messages.scrollTop - ui.messages.clientHeight < 120;
    old.replaceWith(renderDraft());
    if (nearBottom) ui.messages.scrollTop = ui.messages.scrollHeight;
  });
}

function renderButtons() {
  ui.send.hidden = state.running;
  ui.stop.hidden = !state.running;
}

async function renderChatList() {
  const chats = await window.api.chats();
  ui.chatList.replaceChildren();
  for (const c of chats) {
    const li = el("li", c.id === state.currentId ? "active" : "");
    const open = el("button", "open", c.title);
    open.title = c.title;
    open.addEventListener("click", () => openChat(c.id));
    const del = el("button", "del", "✕");
    del.title = "Hapus chat";
    del.setAttribute("aria-label", `Hapus chat ${c.title}`);
    del.addEventListener("click", async () => {
      if (!confirm(`Hapus chat "${c.title}"?`)) return;
      await window.api.deleteChat(c.id);
      if (c.id === state.currentId) newChat();
      renderChatList();
    });
    li.append(open, del);
    ui.chatList.append(li);
  }
}

function renderMcp() {
  const list = state.mcp;
  const ok = list.filter((s) => s.status === "connected");
  const tools = ok.reduce((n, s) => n + s.tools.length, 0);
  const dot = $("mcp-dot");
  dot.className = "dot " + (list.some((s) => s.status === "error") ? "err" : list.some((s) => s.status === "connecting") ? "warn" : ok.length ? "ok" : "");
  $("mcp-label").textContent = list.length ? `MCP: ${ok.length}/${list.length} server, ${tools} tool` : "MCP: belum ada server";

  const ul = $("mcp-list");
  ul.replaceChildren();
  if (!list.length) ul.append(el("li", "muted", "Belum ada server aktif. Klik \"Edit mcp.json\"."));
  for (const s of list) {
    const li = el("li");
    const head = el("div");
    const d = el("span", "dot " + (s.status === "connected" ? "ok" : s.status === "error" ? "err" : "warn"));
    head.append(d, " ", el("strong", "", s.name), el("span", "muted small", `  ${s.status}`));
    li.append(head);
    if (s.tools.length) li.append(el("div", "tools", s.tools.join(", ")));
    if (s.error) li.append(el("div", "error", s.error));
    ul.append(li);
  }
}

// ---------- chats ----------

async function openChat(id) {
  state.currentId = id;
  const chat = await window.api.chat(id);
  if (state.currentId !== id) return; // another chat was opened meanwhile
  state.chat = chat;
  state.running = Boolean(chat?.running);
  state.draft = null;
  state.approvals.clear();
  // Restore approval cards that are still waiting in this chat.
  for (const a of chat?.approvals ?? []) state.approvals.set(a.reqId, a);
  state.notices = [];
  ui.usage.textContent = "";
  render();
  renderChatList();
  ui.input.focus();
}

function newChat() {
  state.currentId = null;
  state.chat = null;
  state.running = false;
  state.draft = null;
  state.approvals.clear();
  state.notices = [];
  ui.usage.textContent = "";
  render();
  renderChatList();
  ui.input.focus();
}

async function sendMessage() {
  if (state.running) return;
  const text = ui.input.value.trim();
  if (!text && !state.attachments.length) return;
  if (!state.settings?.hasApiKey) {
    $("settings-dlg").showModal();
    return;
  }
  const content = [...state.attachments.map((a) => a.block)];
  if (text) content.push({ type: "text", text });

  state.running = true;
  state.notices = [];
  // For a new chat the id is unknown until send() returns: hold events
  // until then, so events of other running chats are never mistaken for it.
  const isNew = !state.currentId;
  if (isNew) heldEvents = [];
  renderButtons();
  try {
    const { chatId } = await window.api.send(state.currentId, content);
    if (isNew) state.currentId = chatId;
    ui.input.value = "";
    autoSize();
    state.attachments = [];
    renderAttachments();
    renderChatList();
  } catch (e) {
    state.running = false;
    state.notices.push({ text: cleanErr(e), err: true });
    render();
  } finally {
    if (isNew) {
      const held = heldEvents || [];
      heldEvents = null;
      for (const [event, p] of held) queueEvent(event, p);
    }
  }
}

const cleanErr = (e) => String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

// ---------- events from main ----------

// Events are handled strictly one after another: some handlers await a
// chat reload, and a later event must not run before an earlier one ends.
let eventChain = Promise.resolve();
let heldEvents = null; // events that arrive while a new chat's id is unknown

window.api.onEvent((event, p) => {
  if (event === "mcp") {
    state.mcp = p;
    return renderMcp();
  }
  if (heldEvents) return heldEvents.push([event, p]);
  queueEvent(event, p);
});

function queueEvent(event, p) {
  eventChain = eventChain.then(() => handleEvent(event, p)).catch((e) => console.error(e));
}

async function handleEvent(event, p) {
  if (p?.chatId !== state.currentId) {
    if (event === "saved" || event === "done") renderChatList();
    return;
  }
  switch (event) {
    case "turn-start":
      state.draft = { blocks: [] };
      render();
      break;
    case "block-start":
      if (!state.draft) state.draft = { blocks: [] };
      state.draft.blocks[p.index] = { type: p.type, name: p.name, from: p.from, to: p.to, text: "" };
      updateDraft();
      break;
    case "delta": {
      const b = state.draft?.blocks[p.index];
      if (b) {
        b.text += p.text;
        updateDraft();
      }
      break;
    }
    case "saved": {
      const fresh = await window.api.chat(p.chatId);
      if (p.chatId !== state.currentId) break; // user switched chats meanwhile
      state.chat = fresh;
      state.draft = null;
      if (p.usage) {
        ui.usage.textContent = `${p.model ?? ""} · in ${p.usage.input_tokens + (p.usage.cache_read_input_tokens || 0)} · out ${p.usage.output_tokens} token`;
      }
      render();
      break;
    }
    case "approval":
      state.approvals.set(p.reqId, p);
      render();
      break;
    case "notice":
    case "error":
      state.notices.push({ text: p.text, err: event === "error" });
      state.draft = null;
      render();
      break;
    case "done":
      state.running = false;
      state.draft = null;
      state.approvals.clear();
      render();
      renderChatList();
      break;
  }
}

// ---------- composer ----------

function autoSize() {
  ui.input.style.height = "auto";
  ui.input.style.height = Math.min(ui.input.scrollHeight, 240) + "px";
}
ui.input.addEventListener("input", autoSize);
ui.input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    sendMessage();
  }
});
$("composer").addEventListener("submit", (e) => {
  e.preventDefault();
  sendMessage();
});
ui.stop.addEventListener("click", () => state.currentId && window.api.stop(state.currentId));
$("new-chat").addEventListener("click", newChat);

// attachments
const TEXT_EXT = /\.(txt|md|csv|json|js|ts|jsx|tsx|py|java|c|cpp|h|cs|go|rs|rb|php|html|css|xml|yml|yaml|toml|ini|log|sql|sh|ps1|bat)$/i;
const readAs = (file, how) =>
  new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = () => rej(r.error);
    r[how](file);
  });

async function addFiles(files) {
  for (const f of files) {
    try {
      if (/^image\/(png|jpeg|gif|webp)$/.test(f.type)) {
        if (f.size > 5 * 1024 * 1024) throw new Error(`${f.name || "Gambar"} terlalu besar (maks 5 MB per gambar)`);
        const url = await readAs(f, "readAsDataURL");
        state.attachments.push({ name: f.name || "gambar", block: { type: "image", media_type: f.type, data: url.split(",")[1] } });
      } else if (f.type === "application/pdf") {
        if (f.size > 15 * 1024 * 1024) throw new Error(`${f.name} terlalu besar (maks 15 MB per PDF)`);
        const url = await readAs(f, "readAsDataURL");
        state.attachments.push({ name: f.name, block: { type: "pdf", name: f.name, data: url.split(",")[1] } });
      } else if (f.type.startsWith("text/") || TEXT_EXT.test(f.name)) {
        if (f.size > 2 * 1024 * 1024) throw new Error(`${f.name} terlalu besar (maks 2 MB untuk teks)`);
        state.attachments.push({ name: f.name, block: { type: "file-text", name: f.name, text: await readAs(f, "readAsText") } });
      } else {
        throw new Error(`Jenis file ${f.name} belum didukung (gambar, PDF, atau teks saja)`);
      }
    } catch (e) {
      state.notices.push({ text: cleanErr(e), err: true });
      render();
    }
  }
  renderAttachments();
}

function renderAttachments() {
  ui.attachments.replaceChildren();
  state.attachments.forEach((a, i) => {
    const chip = el("span", "chip", "📎 " + a.name);
    const x = el("button", "", "✕");
    x.type = "button";
    x.setAttribute("aria-label", `Hapus lampiran ${a.name}`);
    x.addEventListener("click", () => {
      state.attachments.splice(i, 1);
      renderAttachments();
    });
    chip.append(x);
    ui.attachments.append(chip);
  });
}

$("attach-btn").addEventListener("click", () => ui.fileInput.click());
ui.fileInput.addEventListener("change", () => {
  addFiles([...ui.fileInput.files]);
  ui.fileInput.value = "";
});
ui.input.addEventListener("paste", (e) => {
  const files = [...(e.clipboardData?.files || [])];
  if (files.length) {
    e.preventDefault();
    addFiles(files);
  }
});
document.addEventListener("dragover", (e) => e.preventDefault());
document.addEventListener("drop", (e) => {
  e.preventDefault();
  addFiles([...(e.dataTransfer?.files || [])]);
});

// model / effort
ui.model.addEventListener("change", async () => (state.settings = await window.api.saveSettings({ model: ui.model.value })));
ui.effort.addEventListener("change", async () => (state.settings = await window.api.saveSettings({ effort: ui.effort.value })));

// ---------- dialogs ----------

const settingsDlg = $("settings-dlg");
function updateKeyStatus() {
  $("key-status").textContent = state.settings.hasApiKey ? "✓ API key sudah tersimpan." : "Belum ada API key.";
}
$("settings-btn").addEventListener("click", () => {
  $("key-input").value = "";
  $("system-input").value = state.settings.system || "";
  updateKeyStatus();
  settingsDlg.showModal();
});
settingsDlg.addEventListener("close", async () => {
  if (settingsDlg.returnValue !== "save") return;
  const patch = { system: $("system-input").value };
  const key = $("key-input").value.trim();
  if (key) patch.apiKey = key;
  try {
    state.settings = await window.api.saveSettings(patch);
  } catch (e) {
    state.notices.push({ text: cleanErr(e), err: true });
    render();
  }
});
$("key-clear").addEventListener("click", async () => {
  if (!confirm("Hapus API key yang tersimpan?")) return;
  state.settings = await window.api.saveSettings({ apiKey: "" });
  updateKeyStatus();
});
$("console-link").addEventListener("click", (e) => {
  e.preventDefault();
  window.api.openConsole();
});

$("mcp-btn").addEventListener("click", () => $("mcp-dlg").showModal());
$("mcp-open").addEventListener("click", () => window.api.mcpOpen());
$("mcp-reload").addEventListener("click", () => window.api.mcpReload());

// ---------- start ----------

(async () => {
  const init = await window.api.init();
  state.settings = init.settings;
  state.mcp = init.mcp;
  for (const m of init.models) ui.model.append(new Option(m.label, m.id));
  for (const e of init.efforts) ui.effort.append(new Option(`effort: ${e}`, e));
  ui.model.value = init.settings.model;
  ui.effort.value = init.settings.effort;
  renderMcp();
  newChat();
  if (!init.settings.hasApiKey) settingsDlg.showModal();
})();
