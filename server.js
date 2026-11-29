const express = require("express");
const crypto = require("crypto");

const app = express();
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: false }));
const PORT = process.env.PORT || 10000;
const EVREN_BASE_URL = "https://evren-llmapi.ssyz.org.tr/v1";
const clients = new Map(), codes = new Map(), tokens = new Map();

function origin(req) { return `${req.protocol}://${req.get("host")}`; }
function id() { return crypto.randomBytes(32).toString("base64url"); }
function reply(res, id, result) { res.type("application/json").json({ jsonrpc: "2.0", id, result }); }
function error(res, id, code, message) { res.type("application/json").json({ jsonrpc: "2.0", id, error: { code, message } }); }
function validPassword(value) {
  const expected = process.env.MCP_ACCESS_TOKEN || "";
  const a = Buffer.from(String(value || "")), b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function authorized(req) {
  const token = (req.get("authorization") || "").replace(/^Bearer\s+/i, "");
  return tokens.has(token) || validPassword(token);
}
function challenge(verifier) { return crypto.createHash("sha256").update(verifier).digest("base64url"); }
function deny(req, res) {
  res.set("WWW-Authenticate", `Bearer resource_metadata="${origin(req)}/.well-known/oauth-protected-resource/mcp"`);
  return res.status(401).json({ error: "Unauthorized" });
}

const tools = [
  { name: "evren_chat", description: "EVREN LLM ile sohbet eder.", inputSchema: { type: "object", properties: { message: { type: "string" }, model: { type: "string" }, instructions: { type: "string" } }, required: ["message"], additionalProperties: false } },
  { name: "evren_write_code", description: "EVREN LLM'den kod taslağı ister.", inputSchema: { type: "object", properties: { task: { type: "string" }, language: { type: "string" }, model: { type: "string" } }, required: ["task"], additionalProperties: false } }
];

app.get("/.well-known/oauth-authorization-server", (req, res) => {
  const base = origin(req);
  res.json({ issuer: base, authorization_endpoint: base + "/authorize", token_endpoint: base + "/token", registration_endpoint: base + "/register", response_types_supported: ["code"], grant_types_supported: ["authorization_code"], token_endpoint_auth_methods_supported: ["none"], code_challenge_methods_supported: ["S256"] });
});
app.get("/.well-known/oauth-protected-resource/mcp", (req, res) => {
  const base = origin(req);
  res.json({ resource: base + "/mcp", authorization_servers: [base], bearer_methods_supported: ["header"] });
});
app.post("/register", (req, res) => {
  const redirectUris = req.body.redirect_uris;
  if (!Array.isArray(redirectUris) || redirectUris.length === 0) return res.status(400).json({ error: "invalid_client_metadata" });
  const clientId = id();
  clients.set(clientId, { redirectUris });
  res.status(201).json({ client_id: clientId, redirect_uris: redirectUris, token_endpoint_auth_method: "none", grant_types: ["authorization_code"], response_types: ["code"] });
});
app.get("/authorize", (req, res) => {
  const { client_id, redirect_uri, response_type, code_challenge, code_challenge_method, state } = req.query;
  const client = clients.get(client_id);
  if (!client || response_type !== "code" || !client.redirectUris.includes(redirect_uri) || !code_challenge || code_challenge_method !== "S256") return res.status(400).send("Geçersiz OAuth isteği.");
  const fields = Object.entries({ client_id, redirect_uri, code_challenge, state: state || "" }).map(([k,v]) => `<input type="hidden" name="${k}" value="${String(v).replace(/"/g, "&quot;")}">`).join("");
  res.type("html").send(`<!doctype html><title>Evren Asistanı</title><form method="post" action="/authorize"><h2>Evren Asistanı</h2><p>Render'da oluşturduğun MCP erişim parolasını gir.</p>${fields}<input name="password" type="password" autofocus required><button>Bağlan</button></form>`);
});
app.post("/authorize", (req, res) => {
  const { client_id, redirect_uri, code_challenge, state, password } = req.body;
  const client = clients.get(client_id);
  if (!client || !client.redirectUris.includes(redirect_uri) || !validPassword(password)) return res.status(401).send("Parola yanlış.");
  const code = id();
  codes.set(code, { clientId: client_id, redirectUri: redirect_uri, codeChallenge: code_challenge, expires: Date.now() + 300000 });
  const url = new URL(redirect_uri); url.searchParams.set("code", code); if (state) url.searchParams.set("state", state);
  res.redirect(url.toString());
});
app.post("/token", (req, res) => {
  const { grant_type, code, redirect_uri, client_id, code_verifier } = req.body;
  const entry = codes.get(code);
  if (!entry || grant_type !== "authorization_code" || entry.clientId !== client_id || entry.redirectUri !== redirect_uri || entry.expires < Date.now() || !code_verifier || challenge(code_verifier) !== entry.codeChallenge) return res.status(400).json({ error: "invalid_grant" });
  codes.delete(code); const token = id(); tokens.set(token, Date.now() + 86400000);
  res.json({ access_token: token, token_type: "Bearer", expires_in: 86400 });
});

async function askEvren(messages, model) {
  if (!process.env.EVREN_LLM_API_KEY) throw new Error("EVREN_LLM_API_KEY Render'da ayarlanmamış.");
  const response = await fetch(`${EVREN_BASE_URL}/chat/completions`, { method: "POST", headers: { Authorization: `Bearer ${process.env.EVREN_LLM_API_KEY}`, "Content-Type": "application/json" }, body: JSON.stringify({ model: model || "auto", messages, stream: false }) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body?.error?.message || body?.message || `EVREN HTTP ${response.status}`);
  const text = body?.choices?.[0]?.message?.content;
  if (!text) throw new Error("EVREN boş yanıt döndürdü.");
  return text;
}
app.get("/healthz", (_req, res) => res.status(200).send("ok"));
app.post("/mcp", async (req, res) => {
  if (!authorized(req)) return deny(req, res);
  const { id: requestId, method, params = {} } = req.body || {};
  if (method === "notifications/initialized") return res.status(202).end();
  try {
    if (method === "initialize") return reply(res, requestId, { protocolVersion: params.protocolVersion || "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "evren-cloud-mcp", version: "1.1.0" } });
    if (method === "tools/list") return reply(res, requestId, { tools });
    if (method !== "tools/call") return error(res, requestId, -32601, "Yöntem bulunamadı.");
    const args = params.arguments || {};
    let text;
    if (params.name === "evren_chat") { const messages = args.instructions ? [{ role: "system", content: args.instructions }] : []; messages.push({ role: "user", content: args.message }); text = await askEvren(messages, args.model); }
    else if (params.name === "evren_write_code") text = await askEvren([{ role: "system", content: "Sen deneyimli bir yazılım geliştiricisin. Güvenli ve çalıştırılabilir kod üret." }, { role: "user", content: `Kodlama görevi: ${args.task}${args.language ? ` Tercih edilen dil: ${args.language}.` : ""}` }], args.model);
    else return error(res, requestId, -32602, "Bilinmeyen araç.");
    return reply(res, requestId, { content: [{ type: "text", text }] });
  } catch (err) { return reply(res, requestId, { content: [{ type: "text", text: err.message }], isError: true }); }
});
app.listen(PORT, "0.0.0.0", () => console.log(`Evren MCP listening on ${PORT}`));
