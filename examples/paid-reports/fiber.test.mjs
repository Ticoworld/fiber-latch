import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { test } from "node:test";
import { fiberSettlement } from "./fiber.mjs";

test("settlement requires the pinned merchant node and the exact paid native invoice", async () => {
  const hash = "0x" + "a".repeat(64);
  const genesis = "0x" + "b".repeat(64);
  const merchant = "02" + "c".repeat(64);
  const order = {
    network: "testnet", provider: "fiber", merchant, asset: "CKB",
    amount: "100000000", payment: hash, invoice: "fibt1000000001example",
  };
  const node = { chain_hash: genesis, pubkey: merchant, version: "0.9.0-rc3" };
  const result = {
    invoice_address: order.invoice, status: "Open",
    invoice: {
      currency: "Fibt", amount: "0x5f5e100",
      data: { payment_hash: hash, attrs: [{ payee_public_key: merchant }] },
    },
  };
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const { id, method } = JSON.parse(body);
    res.end(JSON.stringify({ jsonrpc: "2.0", id, result: method === "node_info" ? node : result }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const rpc = fiberSettlement({
      rpcUrl: `http://127.0.0.1:${server.address().port}`, network: "testnet",
      genesis, merchant, version: node.version,
    });
    for (const status of ["Open", "Received", "Cancelled", "Expired"]) {
      result.status = status;
      assert.equal((await rpc.readSettlement(order)).settled, false);
    }
    result.status = "Paid";
    assert.equal((await rpc.readSettlement(order)).settled, true);
    await assert.rejects(rpc.readSettlement({ ...order, amount: "1" }), /invoice differs/);
    await assert.rejects(rpc.readSettlement({ ...order, network: "mainnet" }), /Invalid merchant invoice binding/);
    result.invoice.data.attrs.push({ udt_script: "0x01" });
    await assert.rejects(rpc.readSettlement(order), /invoice differs/);
    node.chain_hash = hash;
    await assert.rejects(rpc.readSettlement(order), /identity does not match/);
  } finally {
    server.close();
    await once(server, "close");
  }
});
