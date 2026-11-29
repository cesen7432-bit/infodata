import "dotenv/config";
import { z } from "zod";

const schema = z.object({
  PORT: z.coerce.number().default(3000),
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),

  DATABASE_URL: z.string().min(1, "DATABASE_URL es requerido"),
  REDIS_URL: z.string().min(1, "REDIS_URL es requerido"),

  SESSION_TTL_HOURS: z.coerce.number().default(8),

  // Autenticador (TOTP) obligatorio. La clave cifra los secretos TOTP en BD:
  // si se filtra la base sin esta clave, no se pueden generar códigos.
  // Generar con: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
  // OJO: si se cambia, todos los usuarios tienen que volver a vincular su app.
  MFA_ENCRYPTION_KEY: z.string().min(32, "MFA_ENCRYPTION_KEY es requerido (mínimo 32 caracteres)"),
  // Nombre que aparece en la app del autenticador junto al correo.
  MFA_ISSUER: z.string().default("InfoData"),

  DATADIVERSERVICE_USER: z.string().default(""),
  DATADIVERSERVICE_PASS: z.string().default(""),
  DATADIVERSERVICE_BASE_URL: z.string().default("https://datadiverservice.com"),
  DATADIVERSERVICE_API_URL: z.string().default("https://api.datadiverservice.com"),
  QUEUE_CONCURRENCY_DATADIVERSERVICE: z.coerce.number().default(5),

  SATJE_API_BASE: z.string().default("https://api.funcionjudicial.gob.ec"),
  QUEUE_CONCURRENCY_SATJE: z.coerce.number().default(5),

  SRI_BASE_URL: z.string().default("https://srienlinea.sri.gob.ec/sri-en-linea/SriRucWeb/ConsultaRuc/Consultas/consultaRuc"),
  SRI_CONTRIBUYENTE_URL: z
    .string()
    .default("https://srienlinea.sri.gob.ec/sri-catastro-sujeto-servicio-internet/rest/ConsolidadoContribuyente/obtenerPorNumerosRuc"),
  SRI_ESTABLECIMIENTOS_URL: z
    .string()
    .default("https://srienlinea.sri.gob.ec/sri-catastro-sujeto-servicio-internet/rest/Establecimiento/consultarPorNumeroRuc"),
  QUEUE_CONCURRENCY_SRI: z.coerce.number().default(2),

  ANT_URL: z.string().default("https://consultaweb.ant.gob.ec/PortalWEB/paginas/clientes/clp_grid_citaciones.jsp"),
  QUEUE_CONCURRENCY_ANT: z.coerce.number().default(2),

  // Descarga de comprobantes electrónicos recibidos — login real del
  // contribuyente (no una cuenta compartida), por eso concurrencia baja por
  // defecto: cada job abre su propia sesión y no conviene machacar el
  // portal del SRI con logins simultáneos.
  SRI_INVOICES_KEYCLOAK_AUTH_URL: z
    .string()
    .default("https://srienlinea.sri.gob.ec/auth/realms/Internet/protocol/openid-connect/auth"),
  SRI_INVOICES_CLIENT_ID: z.string().default("app-sri-claves-angular"),
  SRI_INVOICES_REDIRECT_URI: z.string().default("https://srienlinea.sri.gob.ec/sri-en-linea//contribuyente/perfil"),
  // Ir directo a la URL del JSF (comprobantes-electronicos-internet) siempre
  // rebota al login: esa app no tiene sesión propia hasta que se pasa por
  // este gateway de "tuportal-internet" (el mismo que usa el link del menú
  // real), que hace de puente de SSO entre la SPA y las apps JSF legacy y
  // recién ahí reenvía a comprobantesRecibidos.jsf. redireccion/idGrupo son
  // los ids fijos de ese ítem de menú, no algo por sesión.
  SRI_INVOICES_COMPROBANTES_GATEWAY_URL: z
    .string()
    .default("https://srienlinea.sri.gob.ec/tuportal-internet/accederAplicacion.jspa?redireccion=57&idGrupo=55"),
  SRI_INVOICES_STORAGE_DIR: z.string().default("./data/sri-invoices"),
  QUEUE_CONCURRENCY_SRI_INVOICES: z.coerce.number().default(1),
  // Navegador visible para la descarga de comprobantes (independiente de
  // HEADLESS, que sigue rigiendo a los demás scrapers). El "Consultar" de
  // comprobantes recibidos pasa por reCAPTCHA v3, que puntúa muy bajo a un
  // Chromium headless ("Captcha incorrecta"). En Docker el worker corre bajo
  // xvfb-run (pantalla virtual), así que "false" funciona sin monitor.
  SRI_INVOICES_HEADLESS: z
    .string()
    .default("false")
    .transform((v) => v !== "false"),
  // Proxy de salida SOLO para la descarga de comprobantes (p. ej. tinyproxy
  // en una Raspberry de la oficina, alcanzable por la VPN): el SRI/Google ven
  // la IP de la oficina en vez de la del VPS, que reCAPTCHA v3 puntúa como
  // centro de datos. Formato: http://10.8.0.2:8888 — vacío = salida directa.
  SRI_INVOICES_PROXY_URL: z.string().default(""),

  HEADLESS: z
    .string()
    .default("true")
    .transform((v) => v !== "false"),
  PUPPETEER_EXECUTABLE_PATH: z.string().optional(),
});

const parsed = schema.safeParse(process.env);

if (!parsed.success) {
  console.error("Variables de entorno inválidas:", parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = parsed.data;
