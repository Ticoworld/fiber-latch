import assert from "node:assert/strict";
import { createHash, timingSafeEqual } from "node:crypto";
import { access, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import pg from "pg";
import {
  createAccessReceiptSigner, createAccessReceiptVerifier, paymentRequiredResponse,
} from "@fiberlatch/access";
import { fiberSettlement } from "./fiber.mjs";
import { prepareInspection } from "./pilot-inspector.mjs";
import { reportAccess, RequestError } from "./service.mjs";

const genesis = "0x92b197aa1fba0f63633922c61c92375c9c074a93e85963554f5499fe1450d0e5";
const page = await readFile(new URL("./pilot.html", import.meta.url));
const browserScript = await readFile(new URL("./pilot-browser.js", import.meta.url));
const paused = process.env.FL_PILOT_ENABLED !== "1";
const digest = value => createHash("sha256").update(value).digest();
let api;

if (!paused) {
  const { FL05_PROFILE, FL05_ORDER, FL05_DATABASE_URL, FL05_KEY, FIBER_RPC_URL,
    FL_PILOT_INVITE_SHA256, FL_PILOT_SALES_FILE } = process.env;
  const readJson = async path => JSON.parse((await readFile(path, "utf8")).replace(/^\uFEFF/, ""));
  const [profile, order, privateKey] = await Promise.all([FL05_PROFILE, FL05_ORDER, FL05_KEY].map(readJson));
  assert.equal(profile.network, "mainnet");
  assert.equal(profile.genesis, genesis);
  assert.equal(order.network, profile.network);
  assert.equal(order.merchant, profile.merchant);
  assert.equal(order.amount, "100000000");
  assert.equal(order.budget, 3);
  assert(Number.isSafeInteger(order.invoice_expires_at) && order.invoice_expires_at < order.deadline);
  assert(/^[0-9a-f]{64}$/.test(FL_PILOT_INVITE_SHA256 ?? ""));
  const invite = Buffer.from(FL_PILOT_INVITE_SHA256, "hex");
  const pool = new pg.Pool({ connectionString: FL05_DATABASE_URL, connectionTimeoutMillis: 5000, max: 5 });
  const settlement = fiberSettlement({ ...profile, rpcUrl: FIBER_RPC_URL });
  await settlement.readSettlement(order);
  const { kty, crv, x, alg, kid } = privateKey;
  const issuer = `https://fiber-reports.example/${profile.network}/${profile.merchant}`;
  const audience = `fiber-reports:${profile.network}`;
  const deployment = digest(JSON.stringify([profile.network, profile.genesis, profile.merchant, x])).toString("hex");
  const { rows } = await pool.query("SELECT identity FROM fiber_deployment");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].identity, deployment);
  const reports = reportAccess({
    pool, mode: "sdk", scope: { ...profile, issuer, audience },
    signer: await createAccessReceiptSigner({ privateKey }),
    verifier: await createAccessReceiptVerifier({ publicKeys: [{ kty, crv, x, alg, kid }], issuer, audience }),
    readOrder: id => id === order.purchase ? order : null,
    readSettlement: hash => hash === order.payment ? settlement.readSettlement(order) : null,
    prepareReport: prepareInspection,
  });
  async function recover() {
    try {
      return await reports.recoverPurchase(order.customer, order.purchase);
    } catch (error) {
      if (!(error instanceof RequestError) || error.code !== "not_found") throw error;
      await reports.acceptPayment(order.purchase);
      return reports.recoverPurchase(order.customer, order.purchase);
    }
  }
  api = async (request, response) => {
    const header = request.headers.authorization ?? "";
    if (header.length > 128 || !timingSafeEqual(digest(header), invite)) return json(response, 401, { error: "invite_required" });
    let grant;
    try {
      grant = await recover();
    } catch (error) {
      if (!(error instanceof RequestError) || error.code !== "unmatched_payment") throw error;
      const status = await settlement.invoiceStatus(order);
      if (status !== "Open") return json(response, 409, { error: "invoice_unavailable" });
      if (request.url !== "/api/checkout") return json(response, 409, { error: "payment_required" });
      if (!FL_PILOT_SALES_FILE || !(await access(FL_PILOT_SALES_FILE).then(() => true, () => false))) {
        return json(response, 503, { error: "checkout_paused" });
      }
      const quote = paymentRequiredResponse({
        scheme: "fiber", amount: order.amount, asset: "CKB", network: "mainnet", recipient: profile.merchant,
        resource: "json-inspection", intent_id: order.purchase, expires_at: order.invoice_expires_at,
        payment_reference: order.invoice,
      });
      if (quote.body.expires_at <= Math.floor(Date.now() / 1000)) return json(response, 409, { error: "invoice_unavailable" });
      return json(response, quote.status, quote.body, quote.headers);
    }
    if (request.url === "/api/checkout") return json(response, 200, { state: grant.status, remaining: grant.remaining });
    const { key, text } = await readBody(request);
    const result = await reports.submitReport(order.customer, grant.id, { retryKey: key, topic: text, receipt: grant.receipt });
    const updated = await recover();
    return json(response, 200, { id: result.id, report: JSON.parse(result.result), remaining: updated.remaining });
  };
}

async function readBody(request) {
  if (request.headers["content-type"] !== "application/json") throw new RequestError("invalid_request");
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 100_000) throw new RequestError("input_too_large");
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks));
    if (!value || typeof value !== "object") throw new Error();
    return value;
  } catch {
    throw new RequestError("invalid_request");
  }
}

function json(response, status, body, headers = {}) {
  response.writeHead(status, { ...headers, "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, async (request, response) => {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "no-referrer");
  try {
    if (request.method === "GET" && ["/", "/pilot-browser.js"].includes(request.url)) {
      const script = request.url !== "/";
      response.writeHead(200, { "Content-Type": script ? "text/javascript; charset=utf-8" : "text/html; charset=utf-8" });
      return response.end(script ? browserScript : page);
    }
    if (request.method === "GET" && request.url === "/health") return json(response, 200, { checkout: paused ? "paused" : "configured" });
    if (request.method !== "POST" || !["/api/checkout", "/api/inspect"].includes(request.url)) return json(response, 404, { error: "not_found" });
    if (!api) return json(response, 503, { error: "checkout_paused" });
    return await api(request, response);
  } catch (error) {
    if (error instanceof RequestError) return json(response, 409, { error: error.code });
    return json(response, 503, { error: "temporarily_unavailable" });
  }
});
server.listen(Number(process.env.PORT ?? 18380), "127.0.0.1");
