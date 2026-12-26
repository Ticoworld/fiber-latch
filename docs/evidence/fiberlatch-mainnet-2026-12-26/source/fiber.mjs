import { randomUUID } from "node:crypto";

const profiles = { testnet: "fibt", mainnet: "fibb" };
const publicKey = (value) => typeof value === "string" ? value.toLowerCase().replace(/^0x/, "") : "";
const chainHash = /^0x[0-9a-f]{64}$/;

export function fiberSettlement({ rpcUrl, network, genesis, merchant, version }) {
  if (!Object.hasOwn(profiles, network) || !chainHash.test(genesis)
    || !/^(02|03)[0-9a-f]{64}$/.test(publicKey(merchant)) || !version) {
    throw new Error("Invalid Fiber deployment profile");
  }
  const url = new URL(rpcUrl);
  if (url.username || url.password || (url.protocol !== "https:"
    && !(url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)))) {
    throw new Error("Use HTTPS or loopback Fiber RPC");
  }
  const currency = profiles[network];

  async function rpc(method, params) {
    const id = randomUUID();
    const response = await fetch(url, {
      method: "POST", redirect: "error", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error("Fiber RPC unavailable");
    const value = await response.json();
    if (value.jsonrpc !== "2.0" || value.id !== id || value.error || !value.result) {
      throw new Error("Fiber RPC did not return an authoritative result");
    }
    return value.result;
  }

  async function assertNode() {
    const info = await rpc("node_info", []);
    if (info.chain_hash !== genesis || publicKey(info.pubkey) !== publicKey(merchant) || info.version !== version) {
      throw new Error("Fiber RPC identity does not match the deployment profile");
    }
  }

  async function invoiceStatus(order) {
      if (order.asset !== "CKB" || order.network !== network || order.provider !== "fiber"
        || order.merchant !== merchant || !chainHash.test(order.payment)
        || typeof order.amount !== "string" || !/^[1-9][0-9]*$/.test(order.amount)
        || typeof order.invoice !== "string" || !order.invoice.startsWith(currency)) {
        throw new Error("Invalid merchant invoice binding");
      }
      await assertNode();
      const result = await rpc("get_invoice", [{ payment_hash: order.payment }]);
      const invoice = result.invoice;
      const attributes = invoice?.data?.attrs;
      const payees = Array.isArray(attributes) ? attributes.filter((attribute) =>
        attribute && Object.hasOwn(attribute, "payee_public_key")) : [];
      if (result.invoice_address !== order.invoice || invoice?.currency?.toLowerCase() !== currency
        || invoice.data?.payment_hash !== order.payment || typeof invoice.amount !== "string"
        || !/^0x[0-9a-f]+$/i.test(invoice.amount) || BigInt(invoice.amount) !== BigInt(order.amount)
        || payees.length !== 1 || publicKey(payees[0].payee_public_key) !== publicKey(merchant)
        || attributes.some((attribute) => attribute && Object.hasOwn(attribute, "udt_script"))) {
        throw new Error("Fiber invoice differs from the merchant order; investigate payment");
      }
      return result.status;
  }
  return {
    assertNode,
    invoiceStatus,
    async readSettlement(order) {
      return { ...order, settled: await invoiceStatus(order) === "Paid" };
    },
  };
}
