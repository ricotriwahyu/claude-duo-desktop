const tabs = document.getElementById("tabs");
const welcome = document.getElementById("welcome");
const errorBox = document.getElementById("error");
const addBtn = document.getElementById("add-btn");
const addForm = document.getElementById("add-form");
const addInput = document.getElementById("add-input");
const firstForm = document.getElementById("first-form");
const firstInput = document.getElementById("first-input");
const reloadBtn = document.getElementById("reload-btn");

let current = { profiles: [], activeId: null };
let errorTimer;

function showError(e) {
  errorBox.textContent = String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
  errorBox.hidden = false;
  clearTimeout(errorTimer);
  errorTimer = setTimeout(() => (errorBox.hidden = true), 4000);
}

async function run(fn) {
  try {
    await fn();
  } catch (e) {
    showError(e);
  }
}

function startRename(tab, profile) {
  const label = tab.querySelector(".label");
  const input = document.createElement("input");
  input.value = profile.name;
  input.maxLength = 40;
  label.replaceWith(input);
  input.focus();
  input.select();

  let done = false;
  const finish = (save) => {
    if (done) return;
    done = true;
    const name = input.value.trim();
    if (save && name && name !== profile.name) {
      run(() => window.duo.rename(profile.id, name));
    } else {
      render(current);
    }
  };
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") finish(true);
    if (e.key === "Escape") finish(false);
  });
  input.addEventListener("blur", () => finish(true));
  input.addEventListener("click", (e) => e.stopPropagation());
}

function render(state) {
  current = state;
  const { profiles, activeId } = state;
  tabs.replaceChildren();

  profiles.forEach((p, i) => {
    const tab = document.createElement("button");
    tab.className = "tab";
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", String(p.id === activeId));
    tab.title = `${p.name}  (Ctrl+${i + 1})\nKlik dua kali: ganti nama · Klik kanan: hapus`;

    if (i < 9) {
      const n = document.createElement("span");
      n.className = "n";
      n.textContent = i + 1;
      tab.append(n);
    }
    const label = document.createElement("span");
    label.className = "label";
    label.textContent = p.name;
    tab.append(label);

    tab.addEventListener("click", () => run(() => window.duo.activate(p.id)));
    tab.addEventListener("dblclick", () => startRename(tab, p));
    tab.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      run(() => window.duo.remove(p.id));
    });
    tabs.append(tab);
  });

  apiTab.setAttribute("aria-selected", String(activeId === "__api__"));
  welcome.hidden = profiles.length > 0 || activeId === "__api__";
  reloadBtn.hidden = !activeId;
}

const apiTab = document.getElementById("api-tab");
apiTab.addEventListener("click", () => run(() => window.duo.activate("__api__")));

function toggleAdd(show) {
  addForm.hidden = !show;
  addBtn.hidden = show;
  if (show) {
    addInput.value = "";
    addInput.focus();
  }
}

addBtn.addEventListener("click", () => toggleAdd(true));
addInput.addEventListener("keydown", (e) => e.key === "Escape" && toggleAdd(false));
addInput.addEventListener("blur", () => toggleAdd(false));
addForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const name = addInput.value;
  toggleAdd(false);
  if (name.trim()) run(() => window.duo.add(name));
});

firstForm.addEventListener("submit", (e) => {
  e.preventDefault();
  run(() => window.duo.add(firstInput.value));
});

reloadBtn.addEventListener("click", () => run(() => window.duo.reload()));

window.duo.onState(render);
run(async () => render(await window.duo.state()));
