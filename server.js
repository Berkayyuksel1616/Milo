const express = require("express");
const app = express();
app.use(express.json({ limit: "1mb" }));
const PORT = process.env.PORT || 10000;
const EVREN_BASE_URL = "https://evren-llmapi.ssyz.org.tr/v1";

function reply(res, id, result) { res.type("application/json").json({ jsonrpc: "2.0", id, result }); }
function error(res, id, code, message) { res.type("application/json").json({ jsonrpc: "2.0", id, error: { code, message } }); }
function authorized(req) {
  return Boolean(process.env.MCP_ACCESS_TOKEN) && req.get("authorization") === `Bearer ${process.env.MCP_ACCESS_TOKEN}`;
}
const tools = [
  { name: "evren_chat", description: "EVREN LLM ile sohbet eder.", inputSchema: { type: "object", properties: { message: { type: "string" }, model: { type: "string" }, instructions: { type: "string" } }, required: ["message"], additionalProperties: false } },
  { name: "evren_write_code", description: "EVREN LLM'den kod taslağı ister.", inputSchema: { type: "object", properties: { task: { type: "string" }, language: { type: "string" }, model: { type: "string" } }, required: ["task"], additionalProperties: false } }
];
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
  if (!authorized(req)) return res.status(401).json({ error: "Unauthorized" });
  const { id, method, params = {} } = req.body || {};
  if (method === "notifications/initialized") return res.status(202).end();
  try {
    if (method === "initialize") return reply(res, id, { protocolVersion: params.protocolVersion || "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "evren-cloud-mcp", version: "1.0.0" } });
    if (method === "tools/list") return reply(res, id, { tools });
    if (method !== "tools/call") return error(res, id, -32601, "Yöntem bulunamadı.");
    const args = params.arguments || {};
    let text;
    if (params.name === "evren_chat") {
      const messages = args.instructions ? [{ role: "system", content: args.instructions }] : [];
      messages.push({ role: "user", content: args.message });
      text = await askEvren(messages, args.model);
    } else if (params.name === "evren_write_code") {
      text = await askEvren([{ role: "system", content: "Sen deneyimli bir yazılım geliştiricisin. Güvenli ve çalıştırılabilir kod üret." }, { role: "user", content: `Kodlama görevi: ${args.task}${args.language ? ` Tercih edilen dil: ${args.language}.` : ""}` }], args.model);
    } else return error(res, id, -32602, "Bilinmeyen araç.");
    return reply(res, id, { content: [{ type: "text", text }] });
  } catch (err) { return reply(res, id, { content: [{ type: "text", text: err.message }], isError: true }); }
});
app.listen(PORT, "0.0.0.0", () => console.log(`Evren MCP listening on ${PORT}`));
