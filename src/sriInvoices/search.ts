import type { Page } from "puppeteer";
import { env } from "../config/env";
import { logger } from "../lib/logger";
import { submitCredentials } from "./login";
import { ComprobanteRow, DOCUMENT_TYPES, DocumentTypeCode, Period } from "./types";

const PAGE_SIZE = "75"; // el máximo que ofrece el propio selector del paginador

const MONTH_NAMES = [
  "enero", "febrero", "marzo", "abril", "mayo", "junio",
  "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Error del flujo de búsqueda con un mensaje pensado para el usuario final
 * (se muestra tal cual en la pantalla de "Comprobantes del SRI").
 */
export class SriInvoicesFlowError extends Error {}

/**
 * `page.$` justo después de un `goto` puede reventar con "Protocol error
 * (DOM.describeNode): Cannot find context with specified id" — el sitio
 * encadena su propia redirección apenas dispara "domcontentloaded" y eso
 * destruye el contexto de ejecución a mitad de la consulta. Se reintenta.
 */
async function safeEvaluate<T>(page: Page, fn: () => Promise<T>, fallback: T): Promise<T> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await fn();
    } catch {
      if (attempt === 3) return fallback;
      await sleep(800);
    }
  }
  return fallback;
}

function isOnLoginForm(page: Page): Promise<boolean> {
  return safeEvaluate(page, async () => !!(await page.$("#usuario")), false);
}

// ── Detección del formulario por contenido, no por id ───────────────
//
// Los ids de JSF (frmPrincipal:ano, j_idt26, ...) cambian entre versiones
// del portal. Lo que no cambia es lo que el usuario ve: un select de años,
// uno de meses ("Enero"...), uno de días ("Todos", 1..31) y uno de tipo de
// comprobante ("Factura"...). Se marcan con data-eu-field para poder usar
// page.select sobre ellos. Hay que volver a marcarlos después de cada
// cambio, porque PrimeFaces re-renderiza los selects vía AJAX.

type FieldName = "year" | "month" | "day" | "type";

async function tagFormFields(page: Page): Promise<Record<FieldName, boolean>> {
  return safeEvaluate(
    page,
    () =>
      page.evaluate(() => {
        const found = { year: false, month: false, day: false, type: false };
        const norm = (s: string) =>
          s.normalize("NFD").replace(/[̀-ͯ]/g, "").trim().toLowerCase();

        for (const sel of Array.from(document.querySelectorAll("select"))) {
          const texts = Array.from(sel.options).map((o) => norm(o.textContent || ""));
          let field: string | null = null;
          if (texts.some((t) => t === "enero") && texts.some((t) => t === "diciembre")) field = "month";
          else if (texts.some((t) => t === "factura")) field = "type";
          else if (texts.length >= 28 && texts.includes("31")) field = "day";
          else if (texts.filter((t) => /^(19|20)\d\d$/.test(t)).length >= 2) field = "year";

          if (field && !(found as Record<string, boolean>)[field]) {
            sel.setAttribute("data-eu-field", field);
            (found as Record<string, boolean>)[field] = true;
          }
        }
        return found;
      }),
    { year: false, month: false, day: false, type: false }
  );
}

async function hasSearchForm(page: Page): Promise<boolean> {
  const f = await tagFormFields(page);
  return f.year && f.month && f.type;
}

/** Hace clic en el primer enlace/botón visible cuyo texto coincida. Devuelve false si no hay. */
async function clickByText(page: Page, pattern: RegExp): Promise<boolean> {
  return safeEvaluate(
    page,
    () =>
      page.evaluate((source, flags) => {
        const re = new RegExp(source, flags);
        const candidates = Array.from(document.querySelectorAll("a, button, input[type=button], input[type=submit]"));
        const el = candidates.find((c) => {
          const text = (c as HTMLInputElement).value || c.textContent || "";
          return re.test(text.trim()) && (c as HTMLElement).offsetParent !== null;
        }) as HTMLElement | undefined;
        if (!el) return false;
        el.click();
        return true;
      }, pattern.source, pattern.flags),
    false
  );
}

async function waitForSearchForm(page: Page, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await hasSearchForm(page)) return true;
    await sleep(1000);
  }
  return false;
}

/**
 * Llega al formulario de "Comprobantes electrónicos recibidos" replicando el
 * camino real del portal:
 *   gateway de tuportal-internet (mismo link del menú "Producción > Consultas")
 *   → página "Recupere y/o consulte información referente a comprobantes
 *     electrónicos" con una lista de enlaces
 *   → clic en "Comprobantes electrónicos recibidos" (postback JSF)
 *   → formulario de consulta.
 * Si el gateway ya deja directo en el formulario, el paso del enlace se salta.
 */
async function navigateToComprobantes(page: Page, credentials: { ruc: string; password: string }): Promise<void> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await page.goto(env.SRI_INVOICES_COMPROBANTES_GATEWAY_URL, { waitUntil: "domcontentloaded" });
    } catch (err) {
      // ERR_ABORTED es normal: el gateway reenvía al JSF real de inmediato.
      if (!(err as Error).message.includes("ERR_ABORTED")) throw err;
    }
    await sleep(2000);

    if (await isOnLoginForm(page)) {
      if (attempt === 2) break;
      logger.warn("[sri-invoices] la navegación a comprobantes volvió al login — reautenticando", { attempt });
      await submitCredentials(page, credentials.ruc, credentials.password);
      await sleep(4000);
      continue;
    }

    if (await hasSearchForm(page)) return;

    // Página intermedia con la lista de consultas.
    const clicked = await clickByText(page, /comprobantes\s+electr[oó]nicos\s+recibidos/i);
    if (clicked) {
      logger.info("[sri-invoices] clic en 'Comprobantes electrónicos recibidos'");
      await page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 30000 }).catch(() => null);
      if (await waitForSearchForm(page, 30000)) return;
    }

    // Puede que la sesión de la app JSF todavía no estuviera lista — un reintento.
    if (attempt === 1) await sleep(3000);
  }

  const url = page.url();
  const title = await page.title().catch(() => "?");
  const bodySnippet = await page
    .evaluate(() => document.body?.innerText?.slice(0, 500) ?? "(sin body)")
    .catch((e) => `(evaluate falló: ${(e as Error).message})`);
  logger.error("[sri-invoices] no se llegó al formulario de comprobantes recibidos", { url, title, bodySnippet });
  throw new SriInvoicesFlowError(
    `No se pudo abrir "Comprobantes electrónicos recibidos" en SRI en línea (quedó en: ${title || url}).`
  );
}

// ── Filtros ─────────────────────────────────────────────────────────

function isDialogVisible(): boolean {
  const el = document.getElementById("dlgpopStatusPrime");
  return !!el && getComputedStyle(el).visibility !== "hidden";
}

/** Espera a que termine el AJAX de PrimeFaces (diálogo "Espere por favor") disparado por un cambio. */
async function waitForAjax(page: Page): Promise<void> {
  await page.waitForFunction(isDialogVisible, { timeout: 1500 }).catch(() => {});
  await page.waitForFunction(`!(${isDialogVisible.toString()})()`, { timeout: 30000 }).catch(() => {});
  await sleep(500);
}

/**
 * Selecciona una opción por value o, si no existe, por texto visible.
 * Verifica que quedó seleccionada — `page.select` con un value inexistente
 * no falla, simplemente no hace nada, y la búsqueda saldría con el filtro
 * equivocado (p. ej. solo el día de hoy en vez del mes completo).
 */
async function selectOption(page: Page, field: FieldName, wanted: { values: string[]; texts: string[] }): Promise<void> {
  await tagFormFields(page);
  const value = await page.evaluate(
    (f, values, texts) => {
      const sel = document.querySelector(`select[data-eu-field="${f}"]`) as HTMLSelectElement | null;
      if (!sel) return null;
      const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").trim().toLowerCase();
      const opts = Array.from(sel.options);
      const byValue = opts.find((o) => values.includes(o.value));
      const byText = opts.find((o) => texts.map(norm).includes(norm(o.textContent || "")));
      return (byValue ?? byText)?.value ?? null;
    },
    field,
    wanted.values,
    wanted.texts
  );

  if (value === null) {
    throw new SriInvoicesFlowError(
      `El formulario del SRI no tiene la opción "${wanted.texts[0]}" en el campo ${field}.`
    );
  }

  const current = await page.$eval(`select[data-eu-field="${field}"]`, (el) => (el as HTMLSelectElement).value);
  if (current !== value) {
    await page.select(`select[data-eu-field="${field}"]`, value);
    await waitForAjax(page);
  }
}

async function setSearchFilters(page: Page, period: Period, documentType: DocumentTypeCode): Promise<void> {
  const monthName = MONTH_NAMES[period.month - 1];
  await selectOption(page, "year", { values: [String(period.year)], texts: [String(period.year)] });
  await selectOption(page, "month", {
    values: [String(period.month)],
    texts: [monthName, monthName.charAt(0).toUpperCase() + monthName.slice(1)],
  });
  // Día "Todos" = mes completo en una sola búsqueda.
  await selectOption(page, "day", { values: ["0"], texts: ["Todos"] });
  await selectOption(page, "type", { values: [String(documentType)], texts: [DOCUMENT_TYPES[documentType]] });
}

// ── Consultar ───────────────────────────────────────────────────────

async function readPageMessages(page: Page): Promise<string> {
  return page
    .evaluate(() =>
      Array.from(document.querySelectorAll(".ui-messages, .ui-message, .ui-growl-message, [id$='messages'], [id$='mensajes']"))
        .map((el) => (el as HTMLElement).innerText.trim())
        .filter(Boolean)
        .join(" | ")
        .slice(0, 400)
    )
    .catch(() => "");
}

const rand = (min: number, max: number) => min + Math.random() * (max - min);

/**
 * reCAPTCHA v3 puntúa la sesión por su comportamiento (movimiento del mouse,
 * scroll, tiempo en la página). Un robot que entra y pulsa "Consultar" en el
 * mismo milisegundo, sin ningún evento de mouse, saca la nota mínima. Esto
 * solo imita el uso normal de la página: no resuelve ni salta el captcha.
 */
async function behaveLikeAUser(page: Page): Promise<void> {
  const { width, height } = page.viewport() ?? { width: 1366, height: 768 };
  for (let i = 0; i < 4; i++) {
    await page.mouse.move(rand(100, width - 100), rand(100, height - 100), { steps: Math.round(rand(8, 20)) });
    await sleep(rand(200, 600));
  }
  await page.mouse.wheel({ deltaY: rand(80, 200) });
  await sleep(rand(400, 900));
  await page.mouse.wheel({ deltaY: -rand(80, 200) });
  await sleep(rand(800, 1500));
}

async function tagConsultarButton(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const candidates = Array.from(document.querySelectorAll("button, input[type=button], input[type=submit], a"));
    const el = candidates.find((c) => {
      const text = ((c as HTMLInputElement).value || c.textContent || "").trim();
      return /^consultar$/i.test(text) && (c as HTMLElement).offsetParent !== null;
    });
    if (!el) return false;
    el.setAttribute("data-eu-consultar", "1");
    return true;
  });
}

/** Mueve el mouse hasta el botón en varios pasos y hace clic en un punto no exactamente centrado. */
async function humanClick(page: Page, selector: string): Promise<void> {
  const el = await page.$(selector);
  const box = await el?.boundingBox();
  if (!el || !box) {
    await page.click(selector);
    return;
  }
  await el.evaluate((n) => n.scrollIntoView({ block: "center" }));
  const fresh = (await el.boundingBox()) ?? box;
  const x = fresh.x + fresh.width * rand(0.3, 0.7);
  const y = fresh.y + fresh.height * rand(0.3, 0.7);
  await page.mouse.move(x, y, { steps: Math.round(rand(15, 30)) });
  await sleep(rand(150, 400));
  await page.mouse.down();
  await sleep(rand(60, 140));
  await page.mouse.up();
}

const CONSULTAR_MAX_ATTEMPTS = 2;
/** Lo que Google puede tardar en validar (o en que alguien resuelva un desafío de imágenes). */
const RECAPTCHA_TIMEOUT_MS = 60000;

/** Google mostró el desafío de imágenes del reCAPTCHA invisible (iframe "bframe" visible). */
function isChallengeVisible(): boolean {
  return Array.from(document.querySelectorAll("iframe")).some((f) => {
    if (!/recaptcha\/(enterprise|api2)\/bframe/.test(f.src)) return false;
    const rect = f.getBoundingClientRect();
    if (rect.width < 100 || rect.height < 100) return false;
    for (let el: HTMLElement | null = f; el; el = el.parentElement) {
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || cs.display === "none") return false;
    }
    return true;
  });
}

/** Valor de `javax.faces.source` de un postback de PrimeFaces (form-urlencoded). */
function facesSource(postData: string | undefined): string | null {
  const m = /(?:^|&)javax\.faces\.source=([^&]*)/.exec(postData ?? "");
  return m ? decodeURIComponent(m[1].replace(/\+/g, " ")) : null;
}

/**
 * Cómo funciona "Consultar" en el SRI (sri-reCAPTCHAEnterprise.js, público):
 *
 *   onclick = deshabilitarBoton(this);
 *             executeRecaptcha('consulta_cel_recibidos','SI');   // async
 *             PrimeFaces.ab({source:'frmPrincipal:btnBuscar'});  // inmediato
 *
 * El postback de btnBuscar sale al instante SIN token y su respuesta trae
 * "Captcha incorrecta" — es esperable, no es el rechazo real. Cuando
 * Google termina de validar, su callback `onSubmit` llama a `rcBuscar()`,
 * que es la búsqueda de verdad (con el token). Antes se leía el mensaje
 * del primer postback y se reintentaba, cortando la validación en curso.
 *
 * Ahora se espera la respuesta de rcBuscar (cualquier postback AJAX cuyo
 * source no sea btnBuscar) y solo esa decide. Si Google en vez de validar
 * muestra el desafío de imágenes, se informa con un error claro.
 */
async function clickConsultar(page: Page): Promise<void> {
  if (!(await tagConsultarButton(page))) {
    throw new SriInvoicesFlowError('No se encontró el botón "Consultar" en el formulario de comprobantes recibidos.');
  }

  let lastMessages = "";
  for (let attempt = 1; attempt <= CONSULTAR_MAX_ATTEMPTS; attempt++) {
    await behaveLikeAUser(page);
    // El botón puede haberse re-renderizado tras un intento anterior.
    await tagConsultarButton(page);

    const searchResponse = page
      .waitForResponse(
        (r) => {
          const req = r.request();
          if (req.method() !== "POST") return false;
          const body = req.postData() ?? "";
          if (!body.includes("javax.faces.partial.ajax=true")) return false;
          const source = facesSource(body);
          return !!source && source !== "frmPrincipal:btnBuscar";
        },
        { timeout: RECAPTCHA_TIMEOUT_MS }
      )
      .then((r) => ({ kind: "response" as const, response: r }))
      .catch(() => ({ kind: "timeout" as const }));

    const challenge = page
      .waitForFunction(isChallengeVisible, { timeout: RECAPTCHA_TIMEOUT_MS, polling: 1000 })
      .then(() => ({ kind: "challenge" as const }))
      .catch(() => ({ kind: "timeout" as const }));

    await humanClick(page, "[data-eu-consultar]");
    const outcome = await Promise.race([searchResponse, challenge]);

    if (outcome.kind === "challenge") {
      logger.warn("[sri-invoices] Google mostró el desafío de imágenes del reCAPTCHA");
      throw new SriInvoicesFlowError(
        "Google pidió resolver un desafío de imágenes (reCAPTCHA) al consultar en el SRI. Por ahora no se puede resolver desde InfoData."
      );
    }

    if (outcome.kind === "timeout") {
      logger.warn("[sri-invoices] la búsqueda con reCAPTCHA no respondió a tiempo", { attempt });
      lastMessages = "sin respuesta de la verificación";
    } else {
      const body = await outcome.response.text().catch(() => "");
      await waitForAjax(page);
      lastMessages = await readPageMessages(page);
      const rejected = /captcha\s+incorrect/i.test(body);
      logger.info("[sri-invoices] respuesta de la búsqueda", {
        attempt,
        source: facesSource(outcome.response.request().postData()),
        rejected,
        messages: lastMessages,
      });
      if (!rejected) return;
    }

    if (attempt < CONSULTAR_MAX_ATTEMPTS) {
      logger.warn("[sri-invoices] reCAPTCHA rechazado, se reintenta tras una pausa", { attempt });
      await sleep(rand(15000, 25000));
    }
  }

  throw new SriInvoicesFlowError(
    `El SRI rechazó la verificación reCAPTCHA al consultar ("${lastMessages}"). Espera un rato antes de volver a intentar.`
  );
}

// ── Resultados ──────────────────────────────────────────────────────

/** tbody de la tabla de resultados — por id conocido o, si cambió, cualquier datatable de PrimeFaces con filas. */
const TABLE_DATA_SELECTOR = '[id$="tablaCompRecibidos_data"], .ui-datatable tbody[id$="_data"]';

async function setPageSize(page: Page): Promise<void> {
  const selector = ".ui-paginator-bottom select.ui-paginator-rpp-options, select.ui-paginator-rpp-options";
  const hasSelector = await page.$(selector);
  if (!hasSelector) return; // sin paginador visible (todo cabe en una sola página, o 0 resultados)
  await page.select(selector, PAGE_SIZE).catch(() => {});
  await waitForAjax(page);
}

async function readCurrentPageRows(page: Page): Promise<ComprobanteRow[]> {
  const raw = await page.evaluate((tableSelector) => {
    const body = document.querySelector(tableSelector);
    if (!body) return [];
    // Sin resultados, PrimeFaces deja una fila "ui-datatable-empty-message"
    // sin data-ri — no es un comprobante.
    const rows = Array.from(body.querySelectorAll(":scope > tr[data-ri]"));
    return rows.map((tr) => {
      const cells = tr.querySelectorAll(":scope > td");
      const emisorText = ((cells[1] as HTMLElement | undefined)?.innerText || "").trim();
      const [emisorRuc, ...rest] = emisorText.split("\n").map((s) => s.trim()).filter(Boolean);
      const links = Array.from(tr.querySelectorAll("a[id]")) as HTMLAnchorElement[];
      const xml = links.find((a) => /xml/i.test(a.id));
      const pdf = links.find((a) => /pdf|ride/i.test(a.id));
      return {
        rowIndex: tr.getAttribute("data-ri") || "-1",
        emisorRuc: emisorRuc || "",
        emisorNombre: rest.join(" ") || "",
        tipoYSerie: (cells[2]?.textContent || "").trim(),
        claveAcceso: (cells[3]?.textContent || "").trim(),
        fechaEmision: (cells[5]?.textContent || "").trim(),
        xmlLinkId: xml?.id ?? "",
        pdfLinkId: pdf?.id ?? "",
      };
    });
  }, TABLE_DATA_SELECTOR);

  return (raw as Array<Record<string, string>>)
    .map((r) => ({
      rowIndex: Number(r.rowIndex),
      claveAcceso: r.claveAcceso,
      emisorRuc: r.emisorRuc,
      emisorNombre: r.emisorNombre,
      fechaEmision: r.fechaEmision,
      tipoYSerie: r.tipoYSerie,
      xmlLinkId: r.xmlLinkId || undefined,
      pdfLinkId: r.pdfLinkId || undefined,
    }))
    .filter((r) => /^\d{49}$/.test(r.claveAcceso) || r.xmlLinkId || r.pdfLinkId);
}

async function goToNextPage(page: Page): Promise<boolean> {
  const clicked = await page.evaluate(() => {
    const nextBtn = document.querySelector(".ui-paginator-bottom .ui-paginator-next, .ui-paginator-next");
    if (!nextBtn || nextBtn.classList.contains("ui-state-disabled")) return false;
    (nextBtn as HTMLElement).click();
    return true;
  });
  if (!clicked) return false;
  await waitForAjax(page);
  return true;
}

/**
 * Busca un mes completo y va entregando los resultados página por página
 * (no los junta todos antes de devolver) porque los links de descarga de
 * cada fila son relativos a la página actual — hay que descargar los
 * archivos de una página ANTES de pasar a la siguiente.
 */
export async function searchInvoicesByMonth(
  page: Page,
  period: Period,
  documentType: DocumentTypeCode,
  credentials: { ruc: string; password: string },
  onPage: (rows: ComprobanteRow[]) => Promise<void>
): Promise<number> {
  logger.info("[sri-invoices] buscando período", { year: period.year, month: period.month, documentType });

  await navigateToComprobantes(page, credentials);
  await setSearchFilters(page, period, documentType);
  await clickConsultar(page);
  await setPageSize(page);

  let total = 0;
  let pageNum = 1;
  for (;;) {
    const rows = await readCurrentPageRows(page);
    if (rows.length === 0) {
      if (pageNum === 1) logger.info("[sri-invoices] sin comprobantes en el período", { messages: await readPageMessages(page) });
      break;
    }

    logger.info("[sri-invoices] página de resultados", { pageNum, rows: rows.length });
    await onPage(rows);
    total += rows.length;

    const advanced = await goToNextPage(page);
    if (!advanced) break;
    pageNum++;
  }

  return total;
}
