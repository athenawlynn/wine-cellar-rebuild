const listRoutes = new Map([
  ["/api/wines", "wines"],
  ["/api/archive", "archive"],
]);
const photoTypes = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif", "image/heic", "image/heif"]);
const photoLimit = 6 * 1024 * 1024;
const chunkSize = 512 * 1024;

function json(data, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

async function handleList(request, db, key) {
  if (request.method === "GET") {
    const row = await db.prepare("SELECT data FROM cellar_store WHERE key = ?").bind(key).first();
    if (!row) return json({ error: "Cellar data has not been imported" }, 503);
    return new Response(row.data, {
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }
  if (request.method !== "PUT") return json({ error: "Method not allowed" }, 405);
  const list = await request.json();
  if (!Array.isArray(list)) return json({ error: "Expected an array" }, 400);
  const data = JSON.stringify(list);
  if (new TextEncoder().encode(data).length > 1_900_000) return json({ error: "Inventory is too large" }, 413);
  await db.prepare("INSERT INTO cellar_store (key, data) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data")
    .bind(key, data).run();
  return json({ ok: true });
}

async function handlePhoto(request, db, url) {
  if (request.method === "GET") {
    const key = url.searchParams.get("key");
    if (!key) return json({ error: "Missing key" }, 400);
    const photo = await db.prepare("SELECT content_type FROM cellar_photos WHERE key = ?").bind(key).first();
    if (!photo) return json({ error: "Photo not found" }, 404);
    const { results } = await db.prepare("SELECT data FROM cellar_photo_chunks WHERE photo_key = ? ORDER BY position")
      .bind(key).all();
    return new Response(new Blob(results.map(row => Uint8Array.from(row.data))), {
      headers: { "Content-Type": photo.content_type, "Cache-Control": "private, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" },
    });
  }
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const { data, contentType } = await request.json();
  if (typeof data !== "string" || !photoTypes.has(contentType)) return json({ error: "Expected image data" }, 400);
  const encoded = data.includes(",") ? data.slice(data.indexOf(",") + 1) : data;
  if (encoded.length > Math.ceil(photoLimit / 3) * 4) return json({ error: "Photo too large" }, 413);
  const bytes = Uint8Array.fromBase64(encoded);
  if (!bytes.length) return json({ error: "Missing photo data" }, 400);
  const key = crypto.randomUUID();
  const inserts = [db.prepare("INSERT INTO cellar_photos (key, content_type) VALUES (?, ?)").bind(key, contentType)];
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    inserts.push(db.prepare("INSERT INTO cellar_photo_chunks (photo_key, position, data) VALUES (?, ?, ?)")
      .bind(key, offset / chunkSize, bytes.slice(offset, offset + chunkSize)));
  }
  await db.batch(inserts);
  return json({ key });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const list = listRoutes.get(url.pathname);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    try {
      if (list) return await handleList(request, env.CELLAR, list);
      if (url.pathname === "/api/photos") return await handlePhoto(request, env.CELLAR, url);
      return json({ error: "Not found" }, 404);
    } catch (error) {
      if (error instanceof SyntaxError) return json({ error: "Invalid request body" }, 400);
      return json({ error: "Cellar storage request failed" }, 500);
    }
  },
};
