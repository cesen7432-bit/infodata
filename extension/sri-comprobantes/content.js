// InfoData – Comprobantes del SRI
//
// Corre dentro de "Comprobantes electrónicos recibidos" de SRI en línea, en
// el navegador del propio usuario. El usuario pulsa "Consultar" él mismo
// (así pasa el reCAPTCHA como cualquier persona); la extensión detecta los
// resultados y automatiza lo repetitivo: recorrer las páginas de la tabla,
// bajar el XML y el RIDE (PDF) de cada fila — los mismos links que el
// usuario pulsaría a mano — y subirlos a su cuenta de InfoData.
// No guarda ni envía la contraseña del SRI.
(function () {
  if (window.__infodataSriLoaded) return;
  window.__infodataSriLoaded = true;

  const FORM_ID = "frmPrincipal";
  const TABLE_BODY = '[id$="tablaCompRecibidos_data"]';
  const DELAY_BETWEEN_FILES_MS = 300;
  const RESULTS_TIMEOUT_MS = 90000;
  const RESULTS_SETTLE_MS = 4000;

  const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
  const TYPE_BY_TEXT = [
    [/factura/i, 1],
    [/liquidaci/i, 2],
    [/cr[eé]dito/i, 3],
    [/d[eé]bito/i, 4],
    [/retenci/i, 6],
  ];

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").trim().toLowerCase();

  let loggedIn = false;
  let running = false;
  let waiting = false;
  let cancelRequested = false;

  function send(type, payload = {}) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type, ...payload }, (res) => {
          if (chrome.runtime.lastError) resolve({ ok: false, error: "La extensión se actualizó: recarga esta página." });
          else resolve(res || { ok: false, error: "Sin respuesta de la extensión" });
        });
      } catch {
        resolve({ ok: false, error: "La extensión se actualizó: recarga esta página." });
      }
    });
  }

  async function call(type, payload) {
    const res = await send(type, payload);
    if (!res.ok) {
      const err = new Error(res.error);
      err.status = res.status;
      throw err;
    }
    return res;
  }

  // ── Panel ─────────────────────────────────────────────────────────

  const panel = document.createElement("div");
  panel.id = "infodata-sri-panel";
  panel.innerHTML = `
    <div class="idp-head">
      <strong>InfoData</strong> · Comprobantes
      <button type="button" class="idp-min" title="Minimizar">–</button>
    </div>
    <div class="idp-body">
      <p class="idp-status"></p>
      <div class="idp-progress"><div></div></div>
      <div class="idp-actions">
        <button type="button" class="idp-cancel" hidden>Detener</button>
        <button type="button" class="idp-open" hidden>Ver en InfoData</button>
      </div>
      <p class="idp-errors" hidden></p>
    </div>`;

  const $ = (sel) => panel.querySelector(sel);
  const statusEl = $(".idp-status");
  const barEl = $(".idp-progress > div");
  const errorsEl = $(".idp-errors");
  const cancelBtn = $(".idp-cancel");
  const openBtn = $(".idp-open");

  $(".idp-min").addEventListener("click", () => panel.classList.toggle("idp-collapsed"));
  cancelBtn.addEventListener("click", () => {
    cancelRequested = true;
    setStatus("Deteniendo después del comprobante actual…");
  });
  openBtn.addEventListener("click", () => send("openInfoData"));

  function setStatus(text) {
    statusEl.textContent = text;
  }

  function setProgress(done, total) {
    barEl.style.width = total ? `${Math.round((done / total) * 100)}%` : "0";
  }

  function showErrors(list) {
    errorsEl.hidden = !list.length;
    if (list.length) {
      errorsEl.textContent = `No se pudieron descargar ${list.length} archivo(s): ${list.slice(0, 3).join(" · ")}${list.length > 3 ? " …" : ""}`;
    }
  }

  function idleStatus() {
    if (running || waiting) return;
    setStatus(
      loggedIn
        ? "Listo. Elige el período y pulsa \"Consultar\": los comprobantes se subirán a tu cuenta de InfoData."
        : "Inicia sesión en InfoData desde el ícono de la extensión (arriba a la derecha) para subir los comprobantes."
    );
  }

  async function refreshLogin() {
    const s = await send("status");
    loggedIn = !!(s.ok && s.loggedIn);
    panel.classList.toggle("idp-logged-out", !loggedIn);
    idleStatus();
  }

  chrome.storage.onChanged.addListener((changes) => {
    if (changes.token) refreshLogin();
  });

  // ── Lectura del formulario y la tabla ─────────────────────────────

  function tableBody() {
    return document.querySelector(TABLE_BODY);
  }

  function readFilters() {
    const form = document.getElementById(FORM_ID);
    const selects = Array.from(form?.querySelectorAll("select") || []);
    const texts = (sel) => Array.from(sel.options).map((o) => norm(o.textContent));
    const selectedText = (sel) => sel?.options[sel.selectedIndex]?.textContent?.trim() || "";

    const yearSel = selects.find((s) => texts(s).filter((t) => /^(19|20)\d\d$/.test(t)).length >= 2);
    const monthSel = selects.find((s) => texts(s).includes("enero") && texts(s).includes("diciembre"));
    const typeSel = selects.find((s) => texts(s).includes("factura"));

    const year = Number(selectedText(yearSel));
    const month = MONTHS.indexOf(norm(selectedText(monthSel))) + 1;
    let documentType = Number(typeSel?.value);
    if (![1, 2, 3, 4, 6].includes(documentType)) {
      documentType = TYPE_BY_TEXT.find(([re]) => re.test(selectedText(typeSel)))?.[1] ?? 1;
    }
    const rucInput = Array.from(form?.querySelectorAll("input[type=text]") || []).find((i) => /^\d{10,13}$/.test(i.value.trim()));
    const ruc = rucInput?.value.trim() || "";
    return { ruc, year, month, documentType };
  }

  function readRows() {
    const body = tableBody();
    if (!body) return [];
    return Array.from(body.querySelectorAll(":scope > tr[data-ri]"))
      .map((tr) => {
        const cells = Array.from(tr.querySelectorAll(":scope > td"));
        const texts = cells.map((td) => (td.innerText || "").trim());
        const clave = texts[3] && /^\d{49}$/.test(texts[3]) ? texts[3] : texts.find((t) => /^\d{49}$/.test(t)) || "";
        const fecha =
          (texts[5] && /\d{2}\/\d{2}\/\d{4}/.exec(texts[5])?.[0]) ||
          texts.map((t) => /\d{2}\/\d{2}\/\d{4}/.exec(t)?.[0]).find(Boolean) ||
          "";
        const links = Array.from(tr.querySelectorAll("a[id]"));
        const xml = links.find((a) => /xml/i.test(a.id));
        const pdf = links.find((a) => /pdf|ride/i.test(a.id));
        const [emisorRuc, ...rest] = (texts[1] || "").split("\n").map((s) => s.trim()).filter(Boolean);
        return {
          clave,
          fecha,
          emisorRuc: emisorRuc || "",
          emisorNombre: rest.join(" "),
          tipo: texts[2] || "",
          xmlLinkId: xml?.id || "",
          pdfLinkId: pdf?.id || "",
        };
      })
      .filter((r) => r.clave && (r.xmlLinkId || r.pdfLinkId));
  }

  function firstRowKey() {
    return tableBody()?.querySelector(":scope > tr[data-ri]")?.getAttribute("data-ri") ?? null;
  }

  function isBusyDialogVisible() {
    const el = document.getElementById("dlgpopStatusPrime");
    return !!el && getComputedStyle(el).visibility !== "hidden" && getComputedStyle(el).display !== "none";
  }

  async function waitForTableChange(previousKey, timeoutMs = 30000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await sleep(300);
      const key = firstRowKey();
      if (key !== null && key !== previousKey) return true;
    }
    return false;
  }

  function paginatorButton(cls) {
    const btn = document.querySelector(`.ui-paginator-bottom .${cls}`) || document.querySelector(`.${cls}`);
    if (!btn || btn.classList.contains("ui-state-disabled")) return null;
    return btn;
  }

  async function goToFirstPage() {
    const first = paginatorButton("ui-paginator-first");
    if (!first) return;
    const before = firstRowKey();
    first.click();
    await waitForTableChange(before);
  }

  async function maximizePageSize() {
    const sel = document.querySelector(".ui-paginator-bottom select.ui-paginator-rpp-options, select.ui-paginator-rpp-options");
    if (!sel) return;
    const max = Array.from(sel.options).map((o) => Number(o.value)).filter(Number.isFinite).sort((a, b) => b - a)[0];
    if (!max || Number(sel.value) === max) return;
    const before = firstRowKey();
    sel.value = String(max);
    sel.dispatchEvent(new Event("change", { bubbles: true }));
    await waitForTableChange(before, 4000);
    await sleep(800);
  }

  async function goToNextPage() {
    const next = paginatorButton("ui-paginator-next");
    if (!next) return false;
    const before = firstRowKey();
    next.click();
    return waitForTableChange(before);
  }

  // ── Descarga de un archivo del SRI ────────────────────────────────
  //
  // Los links de XML/RIDE son postbacks de JSF (mojarra.jsfcljs): reenvían el
  // formulario completo con el id del link como parámetro y el servidor
  // responde con el archivo. Se hace el mismo POST con fetch para tenerlo en
  // memoria y subirlo, en vez de que el navegador lo guarde en Descargas.

  /**
   * Copia los bytes a un Uint8Array propio del content script. En Firefox los
   * objetos del DOM (Response, FileReader...) son los de la página, así que el
   * ArrayBuffer que devuelven pertenece a la página: leer sus índices funciona,
   * pero métodos como `.slice()`/`.subarray()` consultan su `constructor` y
   * Firefox lo bloquea ("Permission denied to access property constructor").
   * Una copia índice por índice deja datos 100 % nuestros. En Chrome/Edge es
   * solo una copia más (archivos de pocos KB).
   */
  function ownBytes(buffer) {
    const view = new Uint8Array(buffer);
    const out = new Uint8Array(view.length);
    for (let i = 0; i < view.length; i++) out[i] = view[i];
    return out;
  }

  async function fetchLinkFile(linkId) {
    const form = document.getElementById(FORM_ID);
    if (!form) throw new Error("no se encontró el formulario");
    const params = new URLSearchParams();
    for (const [k, v] of new FormData(form)) if (typeof v === "string") params.append(k, v);
    params.set(linkId, linkId);

    const body = params.toString();
    let blob;
    if (typeof content !== "undefined" && content.XMLHttpRequest) {
      // Firefox: el fetch/XHR propio del content script sale con el origen de
      // la extensión; para que la petición salga como la página del SRI (con
      // su sesión) hay que usar los objetos de la página (`content.*`). No se
      // usa `content.fetch`: devuelve una promesa de la página y hacerle
      // `await` desde aquí falla con "Permission denied to access property
      // constructor". XMLHttpRequest trabaja con eventos, sin promesas, y la
      // respuesta llega como Blob (objeto del DOM), que sí se puede leer.
      blob = await new Promise((resolve, reject) => {
        const xhr = new content.XMLHttpRequest();
        xhr.open("POST", form.action);
        xhr.setRequestHeader("Content-Type", "application/x-www-form-urlencoded");
        xhr.responseType = "blob";
        xhr.withCredentials = true;
        xhr.addEventListener("load", () => {
          if (xhr.status >= 200 && xhr.status < 300) resolve(xhr.response);
          else reject(new Error(`HTTP ${xhr.status}`));
        });
        xhr.addEventListener("error", () => reject(new Error("error de red al pedir el archivo al SRI")));
        xhr.addEventListener("timeout", () => reject(new Error("el SRI tardó demasiado en responder")));
        xhr.timeout = 60000;
        xhr.send(body);
      });
    } else {
      // Chrome / Edge: el fetch del content script ya sale como la página.
      const res = await fetch(form.action, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      blob = await res.blob();
    }
    const data = ownBytes(await new Response(blob).arrayBuffer());
    const head = new TextDecoder().decode(data.slice(0, 300)).trimStart().toLowerCase();
    if (head.startsWith("<!doctype html") || head.startsWith("<html")) {
      throw new Error("el SRI devolvió una página en vez del archivo (¿sesión del SRI expirada?)");
    }
    return data;
  }

  function toBase64(bytes) {
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  }

  function folderFor(fecha) {
    const m = /(\d{2})\/(\d{2})\/(\d{4})/.exec(fecha);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : "sin-fecha";
  }

  function summaryCsv(rows) {
    const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = [["clave_acceso", "fecha_emision", "ruc_emisor", "emisor", "tipo_serie", "carpeta"].join(",")];
    for (const r of rows) lines.push([r.clave, r.fecha, r.emisorRuc, r.emisorNombre, r.tipo, r.folder].map(esc).join(","));
    return new TextEncoder().encode("﻿" + lines.join("\r\n") + "\r\n");
  }

  // ── "Consultar" → esperar resultados reales ───────────────────────
  //
  // Al pulsar Consultar el SRI hace primero un postback sin captcha (responde
  // "Captcha incorrecta") y, cuando Google valida, la búsqueda real. Se
  // espera a que la tabla se re-renderice y quede quieta unos segundos antes
  // de leerla, para no tomar resultados viejos ni a medio llegar.

  async function waitForFreshResults(previousBody, previousHtml) {
    const deadline = Date.now() + RESULTS_TIMEOUT_MS;
    let lastBody = previousBody;
    let lastHtml = previousHtml;
    let changedAt = 0;

    while (Date.now() < deadline) {
      await sleep(400);
      const body = tableBody();
      const html = body?.innerHTML ?? "";
      if (body !== lastBody || html !== lastHtml) {
        lastBody = body;
        lastHtml = html;
        changedAt = Date.now();
        continue;
      }
      if (changedAt && Date.now() - changedAt >= RESULTS_SETTLE_MS && !isBusyDialogVisible()) {
        if (readRows().length > 0) return true;
        // Tabla vacía: puede ser el primer postback (sin captcha); se sigue esperando la búsqueda real.
      }
    }
    return false;
  }

  async function onConsultarClicked() {
    if (running || waiting) return;
    // Si el clic llega antes de que termine la consulta inicial de la sesión, se verifica ahora.
    if (!loggedIn) await refreshLogin();
    if (!loggedIn) {
      setStatus("No se subirá nada: inicia sesión en InfoData desde el ícono de la extensión y vuelve a pulsar \"Consultar\".");
      return;
    }
    waiting = true;
    showErrors([]);
    openBtn.hidden = true;
    setProgress(0, 0);
    setStatus("Esperando los resultados del SRI…");
    const body = tableBody();
    try {
      const ok = await waitForFreshResults(body, body?.innerHTML ?? "");
      waiting = false;
      if (!ok) {
        setStatus(
          "No llegaron comprobantes para ese período. Si el SRI mostró \"Captcha incorrecta\", espera unos segundos y vuelve a pulsar \"Consultar\"."
        );
        return;
      }
      await uploadAll();
    } finally {
      waiting = false;
    }
  }

  // Se escucha el clic del usuario en "Consultar" (sin interferir con él).
  document.addEventListener(
    "click",
    (e) => {
      const el = e.target instanceof Element ? e.target.closest("button, input[type=submit], input[type=button], a") : null;
      if (!el) return;
      const text = (el.value || el.textContent || "").trim();
      if (/^consultar$/i.test(text) && el.closest(`#${FORM_ID}`)) onConsultarClicked();
    },
    true
  );

  // ── Subida a InfoData ─────────────────────────────────────────────

  async function uploadAll() {
    const filters = readFilters();
    if (!filters.ruc || !filters.year || !filters.month) {
      setStatus("No se pudo leer el RUC o el período del formulario del SRI.");
      return;
    }

    running = true;
    cancelRequested = false;
    cancelBtn.hidden = false;
    const errors = [];
    const done = [];
    const seen = new Set();
    let jobId = null;

    try {
      ({ jobId } = await call("createJob", filters));
      await goToFirstPage();
      await maximizePageSize();

      for (let pageNum = 1; ; pageNum++) {
        const rows = readRows();
        for (const [i, row] of rows.entries()) {
          if (cancelRequested) break;
          setProgress(i + 1, rows.length);
          if (seen.has(row.clave)) continue;
          seen.add(row.clave);
          setStatus(`Página ${pageNum} · comprobante ${i + 1} de ${rows.length} · ${done.length} subido(s) a InfoData…`);

          const folder = folderFor(row.fecha);
          let uploaded = 0;
          for (const [kind, linkId] of [["xml", row.xmlLinkId], ["pdf", row.pdfLinkId]]) {
            if (!linkId) continue;
            let data;
            try {
              data = await fetchLinkFile(linkId);
            } catch (err) {
              errors.push(`${row.clave.slice(-12)}.${kind}: ${err.message}`);
              continue;
            }
            // Un error al subir (sesión de InfoData vencida, servidor caído) corta todo.
            await call("uploadFile", { jobId, path: `${folder}/${row.clave}.${kind}`, b64: toBase64(data), found: seen.size });
            uploaded++;
            await sleep(DELAY_BETWEEN_FILES_MS);
          }
          // Solo cuenta como subido si llegó al menos uno de sus archivos.
          if (uploaded) done.push({ ...row, folder });

          // Si los primeros comprobantes fallan todos, no tiene sentido seguir con el resto.
          if (seen.size >= 3 && done.length === 0) {
            throw new Error(`no se pudo descargar ningún archivo del SRI (${errors[0] || "error desconocido"})`);
          }
        }
        if (cancelRequested) break;
        if (!(await goToNextPage())) break;
      }

      if (!done.length) {
        throw new Error(
          errors.length ? `no se pudo descargar ningún archivo del SRI (${errors[0]})` : "no había comprobantes para descargar"
        );
      }

      await call("uploadFile", { jobId, path: "resumen.csv", b64: toBase64(summaryCsv(done)), found: seen.size });
      await call("completeJob", { jobId, totalFound: seen.size, failedFiles: errors.length, stoppedByUser: cancelRequested });
      setProgress(1, 1);
      setStatus(
        `${cancelRequested ? "Detenido" : "Listo"}: ${done.length} de ${seen.size} comprobante(s) subido(s) a tu cuenta de InfoData. ` +
          `El .zip ya está en "Comprobantes del SRI". Puedes consultar otro período.`
      );
      openBtn.hidden = false;
    } catch (err) {
      setStatus(`Error: ${err.message}`);
      if (jobId && err.status !== 401) {
        await send("failJob", { jobId, message: `La extensión se detuvo: ${err.message}` });
      }
    } finally {
      running = false;
      cancelBtn.hidden = true;
      showErrors(errors);
    }
  }

  window.addEventListener("beforeunload", (e) => {
    if (running) {
      e.preventDefault();
      e.returnValue = "";
    }
  });

  // ── Montaje ───────────────────────────────────────────────────────
  // Solo aparece en la pantalla de comprobantes recibidos. Antes de la
  // primera consulta la tabla todavía no existe, así que basta con el
  // formulario de búsqueda (año/mes/tipo) — si se esperara a la tabla, el
  // primer "Consultar" llegaba antes de saber si hay sesión de InfoData y se
  // ignoraba (había que pulsar dos veces).

  function isRecibidosPage() {
    if (!document.getElementById(FORM_ID)) return false;
    if (tableBody()) return true;
    const f = readFilters();
    return /recibidos/i.test(location.pathname) || (f.year > 0 && f.month > 0);
  }

  function mountWhenReady() {
    if (!panel.isConnected && isRecibidosPage()) {
      document.body.appendChild(panel);
      refreshLogin();
    }
  }

  // El estado de la sesión se conoce desde el arranque, no solo al montar el panel.
  refreshLogin();
  mountWhenReady();
  let scheduled = false;
  new MutationObserver(() => {
    if (scheduled || panel.isConnected) return;
    scheduled = true;
    setTimeout(() => {
      scheduled = false;
      mountWhenReady();
    }, 500);
  }).observe(document.body, { childList: true, subtree: true });
})();
