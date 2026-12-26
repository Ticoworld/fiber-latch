import { RequestError } from "./service.mjs";

// Adapted from the existing FiberLatch JSON Inspector reference.
export function prepareInspection(text) {
  const payloadBytes = Buffer.byteLength(text, "utf8");
  if (payloadBytes > 16_384) throw new RequestError("input_too_large");
  let root;
  try {
    root = JSON.parse(text);
  } catch {
    throw new RequestError("invalid_json");
  }
  const fields = [];
  const stack = [{ value: root, path: "", depth: 0 }];
  let maximumDepth = 0;
  while (stack.length) {
    const { value, path, depth } = stack.pop();
    if (fields.length >= 512 || depth > 24) throw new RequestError("json_complexity_limit");
    const type = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
    const entries = type === "object" || type === "array" ? Object.entries(value) : [];
    maximumDepth = Math.max(maximumDepth, depth);
    fields.push({ path, type, ...(type === "array" ? { arrayLength: entries.length } : {}),
      ...(type === "object" ? { objectKeys: entries.length } : {}) });
    for (const [key, child] of entries.reverse()) {
      stack.push({ value: child, path: `${path}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`, depth: depth + 1 });
    }
  }
  return JSON.stringify({ payloadBytes, maximumDepth, totalValues: fields.length, fields });
}
