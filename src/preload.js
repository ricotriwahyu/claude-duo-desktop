const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("duo", {
  state: () => ipcRenderer.invoke("duo:state"),
  add: (name) => ipcRenderer.invoke("duo:add", name),
  rename: (id, name) => ipcRenderer.invoke("duo:rename", id, name),
  remove: (id) => ipcRenderer.invoke("duo:delete", id),
  activate: (id) => ipcRenderer.invoke("duo:activate", id),
  reload: () => ipcRenderer.invoke("duo:reload"),
  onState: (fn) => ipcRenderer.on("state", (_e, s) => fn(s)),
});
