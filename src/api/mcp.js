// Connects to the MCP servers listed in mcp.json (same shape as Claude
// Desktop's claude_desktop_config.json) and exposes their tools to Claude.
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport, getDefaultEnvironment } = require("@modelcontextprotocol/sdk/client/stdio.js");
const { StreamableHTTPClientTransport } = require("@modelcontextprotocol/sdk/client/streamableHttp.js");
const { spawnSync } = require("child_process");
const store = require("./store");

const servers = new Map(); // name -> { client, tools, status, error }
const toolIndex = new Map(); // api tool name -> { server, tool }
let onChange = () => {};

// Anthropic tool names: ^[a-zA-Z0-9_-]{1,64}$
function apiToolName(server, tool) {
  const clean = (s) => s.replace(/[^a-zA-Z0-9_-]/g, "_");
  let name = `${clean(server)}__${clean(tool)}`.slice(0, 64);
  let n = 2;
  while (toolIndex.has(name)) name = `${name.slice(0, 60)}_${n++}`;
  return name;
}

async function connectOne(name, cfg) {
  const entry = { client: null, tools: [], status: "connecting", error: null };
  servers.set(name, entry);
  onChange();
  let stderrTail = "";
  try {
    let transport;
    if (cfg.url) {
      transport = new StreamableHTTPClientTransport(new URL(cfg.url), {
        requestInit: cfg.headers ? { headers: cfg.headers } : undefined,
      });
    } else if (cfg.command) {
      transport = new StdioClientTransport({
        command: cfg.command,
        args: Array.isArray(cfg.args) ? cfg.args.map(String) : [],
        env: { ...getDefaultEnvironment(), ...(cfg.env || {}) },
        cwd: cfg.cwd,
        stderr: "pipe",
      });
      // Keep the last bit of stderr to explain start-up failures.
      transport.stderr?.on("data", (chunk) => {
        stderrTail = (stderrTail + chunk.toString()).slice(-1500);
      });
    } else {
      throw new Error('Butuh "command" (lokal) atau "url" (remote)');
    }
    entry.transport = transport;
    const client = new Client({ name: "claude-duo", version: "0.2.0" });
    await client.connect(transport);
    const tools = [];
    let cursor;
    do {
      const page = await client.listTools(cursor ? { cursor } : undefined);
      tools.push(...page.tools);
      cursor = page.nextCursor;
    } while (cursor);
    Object.assign(entry, { client, tools, status: "connected" });
  } catch (e) {
    let error = String(e?.message || e);
    if (e?.code === "ENOENT") error = `Perintah "${cfg.command}" tidak ditemukan. Sudah terpasang dan ada di PATH?`;
    if (stderrTail.trim()) error += `\n\nstderr:\n${stderrTail.trim()}`;
    Object.assign(entry, { status: "error", error });
  }
  rebuildIndex();
  onChange();
}

function rebuildIndex() {
  toolIndex.clear();
  for (const [server, entry] of servers) {
    if (entry.status !== "connected") continue;
    for (const tool of entry.tools) toolIndex.set(apiToolName(server, tool.name), { server, tool });
  }
}

// On Windows a stdio server started through npx/uvx runs under cmd.exe;
// killing only cmd.exe would leave the real server running. Kill the tree.
function killTree(pid) {
  if (!pid || process.platform !== "win32") return;
  try {
    spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, timeout: 3000 });
  } catch {
    /* already gone */
  }
}

async function disconnectAll() {
  const all = [...servers.values()];
  servers.clear();
  toolIndex.clear();
  for (const s of all) killTree(s.transport?.pid);
  await Promise.allSettled(all.map((s) => s.client?.close() ?? s.transport?.close()));
}

/** (Re)load mcp.json and connect to every server whose name doesn't start with "_". */
async function reload() {
  await disconnectAll();
  let config;
  try {
    config = store.readMcpConfig();
  } catch (e) {
    servers.set("mcp.json", { client: null, tools: [], status: "error", error: `File tidak valid: ${e.message}` });
    onChange();
    return;
  }
  const enabled = Object.entries(config).filter(([name, cfg]) => !name.startsWith("_") && !cfg?.disabled);
  onChange();
  await Promise.allSettled(enabled.map(([name, cfg]) => connectOne(name, cfg || {})));
}

function status() {
  return [...servers].map(([name, s]) => ({
    name,
    status: s.status,
    error: s.error,
    tools: s.tools.map((t) => t.name),
  }));
}

/** Tool definitions for the Messages API. */
function apiTools() {
  return [...toolIndex].map(([name, { server, tool }]) => ({
    name,
    description: `[${server}] ${tool.description || tool.name}`.slice(0, 4000),
    input_schema: tool.inputSchema?.type === "object" ? tool.inputSchema : { type: "object", properties: {} },
  }));
}

function describe(apiName) {
  const t = toolIndex.get(apiName);
  return t ? { server: t.server, tool: t.tool.name } : null;
}

/** Run a tool; returns content blocks for a tool_result. */
async function callTool(apiName, input) {
  const t = toolIndex.get(apiName);
  if (!t) return { isError: true, content: [{ type: "text", text: `Tool ${apiName} tidak tersedia` }] };
  const client = servers.get(t.server)?.client;
  try {
    const res = await client.callTool({ name: t.tool.name, arguments: input ?? {} });
    return { isError: Boolean(res.isError), content: toResultBlocks(res) };
  } catch (e) {
    return { isError: true, content: [{ type: "text", text: String(e?.message || e) }] };
  }
}

// Map MCP result content to tool_result content blocks (text + images).
function toResultBlocks(res) {
  const out = [];
  for (const c of res.content || []) {
    if (c.type === "text") out.push({ type: "text", text: c.text });
    else if (c.type === "image" && /^image\/(png|jpeg|gif|webp)$/.test(c.mimeType)) {
      out.push({ type: "image", source: { type: "base64", media_type: c.mimeType, data: c.data } });
    } else if (c.type === "resource" && c.resource?.text) {
      out.push({ type: "text", text: c.resource.text });
    } else {
      out.push({ type: "text", text: JSON.stringify(c).slice(0, 20000) });
    }
  }
  if (res.structuredContent && out.length === 0) {
    out.push({ type: "text", text: JSON.stringify(res.structuredContent) });
  }
  if (out.length === 0) out.push({ type: "text", text: "(kosong)" });
  return out;
}

module.exports = {
  reload,
  disconnectAll,
  status,
  apiTools,
  callTool,
  describe,
  setOnChange: (fn) => (onChange = fn),
};
