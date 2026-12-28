/** Ask the server: api("jobs", {method, body}). Throws an Error with a message to show. */
export async function api(path, { method = "GET", body, raw, headers = {} } = {}) {
  const opts = { method, headers: { ...headers } };
  if (method !== "GET") opts.headers["X-Piraibqp"] = "1";
  if (raw) opts.body = raw;
  else if (body !== undefined) (opts.body = JSON.stringify(body)), (opts.headers["Content-Type"] = "application/json");
  let r;
  try {
    r = await fetch(`/api/${path}`, opts);
  } catch {
    throw Object.assign(new Error("piraibqp is not answering. Start it again, then reload this page."), { offline: true });
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || `Something went wrong (${r.status})`), { status: r.status });
  return data;
}
