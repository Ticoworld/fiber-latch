import { generateKeyPairSync } from "node:crypto";
import pg from "pg";
import { createAccessReceiptSigner, createAccessReceiptVerifier } from "@fiberlatch/access";
import { reportAccess } from "./service.mjs";

export function fixtureKeys() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const keyInfo = { kid: "reports-fixture", alg: "EdDSA" };
  return {
    privateKey: { ...privateKey.export({ format: "jwk" }), ...keyInfo },
    publicKey: { ...publicKey.export({ format: "jwk" }), ...keyInfo },
  };
}

export function fixturePool() {
  if (!process.env.FL03_DATABASE_URL) throw new Error("Set FL03_DATABASE_URL to a fresh fixture database");
  return new pg.Pool({ connectionString: process.env.FL03_DATABASE_URL, connectionTimeoutMillis: 3000 });
}

export async function openFixture({ mode, scope, order, payment, privateKey, publicKey }) {
  const signer = privateKey && await createAccessReceiptSigner({ privateKey });
  const verifier = publicKey && await createAccessReceiptVerifier({
    publicKeys: [publicKey], issuer: scope.issuer, audience: scope.audience,
  });
  const pool = fixturePool();
  const access = reportAccess({
    pool, mode, scope, signer, verifier,
    readOrder: (id) => id === order?.purchase ? order : null,
    readSettlement: (id) => id === payment?.payment ? payment : null,
  });
  return { access, pool, verifier };
}
