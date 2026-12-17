import { openFixture } from "./fixture.mjs";
import { RequestError } from "./service.mjs";

const checkoutMethods = new Set(["acceptPayment", "recoverPurchase", "recoverGrant"]);
const workerMethods = new Set(["submitReport", "readReport", "completeReport"]);

process.once("message", async ({ options, role }) => {
  const { access, pool } = await openFixture(options);
  const allowed = role === "checkout" ? checkoutMethods : workerMethods;
  process.on("disconnect", () => pool.end());
  process.on("message", async ({ id, method, args, dropReply }) => {
    try {
      if (!allowed.has(method)) throw new Error("Unexpected fixture method");
      const result = await access[method](...args);
      if (dropReply) process.exit(75);
      process.send({ id, result });
    } catch (error) {
      const code = error instanceof RequestError ? error.code : "system_failure";
      process.send({ id, code });
    }
  });
  process.send({ ready: true });
});
