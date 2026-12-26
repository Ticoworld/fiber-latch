const byId = id => document.getElementById(id);
const status = byId("status");
const pendingKey = "fiberlatch-pilot-pending";
let pending = JSON.parse(sessionStorage.getItem(pendingKey) ?? "null");
if (pending) byId("payload").value = pending.text;

async function post(path, body) {
  return fetch(path, {
    method: "POST",
    headers: { authorization: `Bearer ${byId("invite").value.trim()}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

fetch("/health").then(response => response.json()).then(({ checkout }) => {
  if (checkout === "paused") {
    byId("availability").textContent = "Checkout is paused while the mainnet pilot is being prepared.";
    byId("checkout").querySelector("button").disabled = true;
  }
}).catch(() => {});

byId("checkout").onsubmit = async event => {
  event.preventDefault();
  const button = event.submitter;
  button.disabled = true;
  try {
    const response = await post("/api/checkout", {});
    const body = await response.json();
    byId("invoice-panel").hidden = response.status !== 402;
    byId("inspect-panel").hidden = !response.ok;
    if (response.status === 402) {
      byId("invoice").value = body.payment_reference;
      status.textContent = "Awaiting Fiber payment.";
    } else if (response.ok) status.textContent = `Payment confirmed. ${body.remaining} inspections remaining.`;
    else status.textContent = body.error === "invite_required" ? "Check your invitation." : "Checkout is currently unavailable.";
  } catch {
    status.textContent = "Checkout could not be reached. Try again.";
  } finally {
    button.disabled = false;
  }
};

byId("copy").onclick = async () => {
  try { await navigator.clipboard.writeText(byId("invoice").value); }
  catch { byId("invoice").select(); }
};

byId("inspect").onsubmit = async event => {
  event.preventDefault();
  const button = byId("inspect-button");
  button.disabled = true;
  try {
    const text = byId("payload").value;
    if (pending && pending.text !== text) {
      status.textContent = "Restore the previous input and retry to recover its result before starting another inspection.";
      return;
    }
    pending ??= { key: crypto.randomUUID(), text };
    sessionStorage.setItem(pendingKey, JSON.stringify(pending));
    const response = await post("/api/inspect", pending);
    const body = await response.json();
    if (!response.ok) {
      if (response.status === 409) {
        pending = null;
        sessionStorage.removeItem(pendingKey);
      }
      status.textContent = `Inspection unavailable (${body.error}).`;
      return;
    }
    byId("result").hidden = false;
    byId("result").textContent = JSON.stringify(body.report, null, 2);
    status.textContent = `Inspection ${body.id} saved. ${body.remaining} remaining.`;
    pending = null;
    sessionStorage.removeItem(pendingKey);
  } catch {
    status.textContent = "Response interrupted. Retry the same input to recover the inspection.";
  } finally {
    button.disabled = false;
  }
};
