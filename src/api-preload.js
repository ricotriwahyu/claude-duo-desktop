const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("api", {
  init: () => ipcRenderer.invoke("api:init"),
  saveSettings: (patch) => ipcRenderer.invoke("api:settings", patch),
  chats: () => ipcRenderer.invoke("api:chats"),
  chat: (id) => ipcRenderer.invoke("api:chat", id),
  deleteChat: (id) => ipcRenderer.invoke("api:delete-chat", id),
  send: (chatId, content) => ipcRenderer.invoke("api:send", chatId, content),
  stop: (chatId) => ipcRenderer.invoke("api:stop", chatId),
  approve: (reqId, answer) => ipcRenderer.invoke("api:approve", reqId, answer),
  mcpReload: () => ipcRenderer.invoke("api:mcp-reload"),
  mcpOpen: () => ipcRenderer.invoke("api:mcp-open"),
  openConsole: () => ipcRenderer.invoke("api:open-console"),
  onEvent: (fn) => ipcRenderer.on("api:event", (_e, event, payload) => fn(event, payload)),
});
