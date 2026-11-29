// Service worker de la extensión: es el único que habla con InfoData y el
// único que conoce el token de sesión (guardado en chrome.storage.local).
// El popup y el content script le piden cosas por mensajes; la página del
// SRI nunca ve el token.
//
// Chrome/Edge lo corren como service worker (carga config.js con
// importScripts); Firefox como página de fondo, donde config.js ya viene
// cargado por "background.scripts" del manifest.
if (typeof importScripts === "function") importScripts("config.js");

const STORE_KEYS = ["baseUrl", "token", "email", "role", "mfaToken"];

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function normalizeBase(url) {
  const u = new URL(String(url || "").trim());
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("La dirección debe empezar con http:// o https://");
  return (u.origin + u.pathname).replace(/\/+$/, "");
}

async function state() {
  const s = await chrome.storage.local.get(STORE_KEYS);
  return { ...s, baseUrl: s.baseUrl || self.INFODATA_DEFAULT_URL || "" };
}

async function api(path, { method = "GET", json, binary, token, baseUrl } = {}) {
  const s = await state();
  const base = baseUrl || s.baseUrl;
  if (!base) throw new Error("Configura la dirección de InfoData en la extensión.");
  const headers = {};
  const authToken = token === undefined ? s.token : token;
  if (authToken) headers.Authorization = `Bearer ${authToken}`;
  let body;
  if (json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(json);
  } else if (binary !== undefined) {
    headers["Content-Type"] = "application/octet-stream";
    body = binary;
  }

  let res;
  try {
    res = await fetch(`${base}/api${path}`, { method, headers, body });
  } catch {
    throw new Error(`No se pudo conectar con InfoData (${base}).`);
  }
  if (res.status === 204) return null;
  let data = null;
  try {
    data = await res.json();
  } catch {
    // sin cuerpo JSON
  }
  if (!res.ok) {
    const raw = data && (data.error ?? data.message);
    const msg = typeof raw === "string" ? raw : raw ? JSON.stringify(raw) : `Error ${res.status}`;
    // Sesión vencida o cerrada desde la web: se borra para que el popup pida login de nuevo.
    if (res.status === 401 && authToken && !path.startsWith("/auth/login")) {
      await chrome.storage.local.remove(["token", "email", "role"]);
      throw new ApiError(401, "Tu sesión de InfoData expiró. Vuelve a iniciar sesión desde el ícono de la extensión.");
    }
    throw new ApiError(res.status, msg);
  }
  return data;
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const handlers = {
  async status() {
    const s = await state();
    return { baseUrl: s.baseUrl, email: s.email || null, role: s.role || null, loggedIn: !!s.token, pendingCode: !!s.mfaToken };
  },

  async login({ baseUrl, email, password }) {
    const base = normalizeBase(baseUrl);
    await chrome.storage.local.set({ baseUrl: base });
    const res = await api("/auth/login", {
      method: "POST",
      json: { email, password, client: "extension" },
      token: null,
      baseUrl: base,
    });
    if (res.status === "enrollment_required") {
      return { step: "enroll" };
    }
    await chrome.storage.local.set({ mfaToken: res.mfaToken, email });
    return { step: "code" };
  },

  async verify({ code }) {
    const s = await state();
    if (!s.mfaToken) throw new Error("Vuelve a ingresar tu correo y contraseña.");
    let res;
    try {
      res = await api("/auth/login/verify", { method: "POST", json: { mfaToken: s.mfaToken, code }, token: null });
    } catch (err) {
      if (/expir|intentos/i.test(err.message)) await chrome.storage.local.remove("mfaToken");
      throw err;
    }
    await chrome.storage.local.set({ token: res.token, email: res.email, role: res.role });
    await chrome.storage.local.remove("mfaToken");
    return { email: res.email, role: res.role };
  },

  async cancelLogin() {
    await chrome.storage.local.remove("mfaToken");
    return {};
  },

  async logout() {
    try {
      await api("/auth/logout", { method: "POST" });
    } catch {
      // igual se borra localmente
    }
    await chrome.storage.local.remove(["token", "email", "role", "mfaToken"]);
    return {};
  },

  async createJob(payload) {
    return api("/admin/sri-invoices/extension/jobs", { method: "POST", json: payload });
  },

  async uploadFile({ jobId, path, b64, found }) {
    const qs = new URLSearchParams({ path, found: String(found ?? 0) });
    await api(`/admin/sri-invoices/extension/jobs/${encodeURIComponent(jobId)}/files?${qs}`, {
      method: "PUT",
      binary: base64ToBytes(b64),
    });
    return {};
  },

  async completeJob({ jobId, totalFound, failedFiles, stoppedByUser }) {
    return api(`/admin/sri-invoices/extension/jobs/${encodeURIComponent(jobId)}/complete`, {
      method: "POST",
      json: { totalFound, failedFiles, stoppedByUser },
    });
  },

  async failJob({ jobId, message }) {
    await api(`/admin/sri-invoices/extension/jobs/${encodeURIComponent(jobId)}/fail`, { method: "POST", json: { message } });
    return {};
  },

  async openInfoData() {
    const s = await state();
    if (s.baseUrl) await chrome.tabs.create({ url: `${s.baseUrl}/sri-comprobantes` });
    return {};
  },
};

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  const handler = handlers[msg?.type];
  if (!handler) return false;
  handler(msg)
    .then((result) => sendResponse({ ok: true, ...(result || {}) }))
    .catch((err) => sendResponse({ ok: false, error: err.message, status: err.status ?? null }));
  return true; // respuesta asíncrona
});
