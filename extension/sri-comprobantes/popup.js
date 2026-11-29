const $ = (id) => document.getElementById(id);
const views = ["view-login", "view-code", "view-logged"];

function send(type, payload = {}) {
  return new Promise((resolve) => chrome.runtime.sendMessage({ type, ...payload }, resolve));
}

function show(view) {
  for (const v of views) $(v).hidden = v !== view;
  $("error").hidden = true;
  const focus = { "view-login": $("email").value ? "password" : "email", "view-code": "code" }[view];
  if (focus) setTimeout(() => $(focus).focus(), 0);
}

function showError(message) {
  $("error").textContent = message;
  $("error").hidden = false;
}

function busy(form, on) {
  for (const b of form.querySelectorAll("button")) b.disabled = on;
}

async function refresh() {
  const s = await send("status");
  $("baseUrl").value = s.baseUrl || "";
  if (s.loggedIn) {
    $("who").textContent = s.email;
    $("role-warning").hidden = s.role === "ADMIN";
    show("view-logged");
  } else if (s.pendingCode) {
    show("view-code");
  } else {
    if (s.email) $("email").value = s.email;
    show("view-login");
  }
}

$("view-login").addEventListener("submit", async (e) => {
  e.preventDefault();
  busy(e.target, true);
  const res = await send("login", {
    baseUrl: $("baseUrl").value,
    email: $("email").value.trim(),
    password: $("password").value,
  });
  busy(e.target, false);
  if (!res.ok) return showError(res.error);
  $("password").value = "";
  if (res.step === "enroll") {
    return showError(
      "Todavía no configuraste el autenticador. Inicia sesión primero en la web de InfoData para vincularlo y luego vuelve aquí."
    );
  }
  show("view-code");
});

$("code").addEventListener("input", (e) => {
  e.target.value = e.target.value.toUpperCase();
});

$("view-code").addEventListener("submit", async (e) => {
  e.preventDefault();
  busy(e.target, true);
  const res = await send("verify", { code: $("code").value.trim() });
  busy(e.target, false);
  $("code").value = "";
  if (!res.ok) {
    if (/expir|intentos/i.test(res.error)) {
      show("view-login");
    }
    return showError(res.error);
  }
  await refresh();
});

$("back").addEventListener("click", async () => {
  await send("cancelLogin");
  show("view-login");
});

$("logout").addEventListener("click", async () => {
  await send("logout");
  await refresh();
});

$("open").addEventListener("click", () => send("openInfoData"));

refresh();
