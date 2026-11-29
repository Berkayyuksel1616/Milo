const express = require("express");
const app = express();
app.use(express.json({ limit: "1mb" }));
const PORT = process.env.PORT || 10000;
const EVREN_BASE_URL = "https://evren-llmapi.ssyz.org.tr/v1";
let verifier;

function issuer() {
  const domain = process.env.AUTH0_DOMAIN;
  return domain ? `https://${domain.replace(/^https:\/\//, "").replace(/\/$/, "")}/` : "";
}
async function authorized(req) {
  const token = (req.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token || !issuer()) return false;
  try {
    const { createRemoteJWKSet, jwtVerify } = await import("jose");
    if (!verifier) verifier = createRemoteJWKSet(new URL(issuer() + ".well-known/jwks.json"));
    await jwtVerify(token, verifier, { issuer: issuer() });
    return true;
  } catch { return false; }
}
function deny(req, res) {
  if (issuer()) res.set("WWW-Authenticate", `Bearer resource_metadata="${req.protocol}://${req.get("host")}/.well-known/oauth-protected-resource/mcp"`);
  return res.status(401).json({ error: "Unauthorized" });
}
function reply(res, id, result) { res.type("application/json").json({ jsonrpc: "2.0", id, result }); }
function error(res, id, code, message) { res.type("application/json").json({ jsonrpc: "2.0", id, error: { code, message } }); }
const tools = [
  { name: "evren_chat", description: "EVREN LLM ile sohbet eder.", inputSchema: { type: "object", properties: { message: { type: "string" }, model: { type: "string" }, instructions: { type: "string" } }, required: ["message"] } },
  { name: "evren_write_code", description: "EVREN LLM'den kod taslağı ister.", inputSchema: { type: "object", properties: { task: { type: "string" }, language: { type: "string" }, model: { type: "string" } }, required: ["task"] } }
];
app.get("/.well-known/oauth-protected-resource/mcp", (req, res) => {
  const base = `${req.protocol}://${req.get("host")}`;
  res.json({ resource: base + "/mcp", authorization_servers: [issuer()] });
});
async function askEvren(messages, model) {
  const key = process.env.EVREN_LLM_API_KEY;
  if (!key) throw new Error("EVREN_LLM_API_KEY ayarlanmamış.");
  const response = await fetch(EVREN_BASE_URL + "/chat/completions", { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: JSON.stringify({ model: model || "auto", messages, stream: false }) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body?.error?.message || `EVREN HTTP ${response.status}`);
  return body?.choices?.[0]?.message?.content || "EVREN boş yanıt döndürdü.";
}
app.get("/healthz", (_req, res) => res.send("ok"));
app.post("/mcp", async (req, res) => {
  if (!(await authorized(req))) return deny(req, res);
  const { id, method, params = {} } = req.body || {};
  if (method === "notifications/initialized") return res.status(202).end();
  try {
    if (method === "initialize") return reply(res, id, { protocolVersion: params.protocolVersion || "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "evren-cloud-mcp", version: "1.2.0" } });
    if (method === "tools/list") return reply(res, id, { tools });
    if (method !== "tools/call") return error(res, id, -32601, "Yöntem bulunamadı.");
    const a = params.arguments || {};
    let text;
    if (params.name === "evren_chat") { const m = a.instructions ? [{ role: "system", content: a.instructions }] : []; m.push({ role: "user", content: a.message }); text = await askEvren(m, a.model); }
    else if (params.name === "evren_write_code") text = await askEvren([{ role: "system", content: "Sen deneyimli bir yazılım geliştiricisin. Güvenli ve çalıştırılabilir kod üret." }, { role: "user", content: `Kodlama görevi: ${a.task}${a.language ? ` Tercih edilen dil: ${a.language}.` : ""}` }], a.model);
    else return error(res, id, -32602, "Bilinmeyen araç.");
    return reply(res, id, { content: [{ type: "text", text }] });
  } catch (e) { return reply(res, id, { content: [{ type: "text", text: e.message }], isError: true }); }
});
app.listen(PORT, "0.0.0.0", () => console.log("Evren MCP ready"));
