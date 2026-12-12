export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method;

    const json = (data, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type"
        }
      });

    if (method === "OPTIONS" && pathname.startsWith("/api/")) {
      return json({}, 204);
    }

    try {
      // 1. Barcha shaxslar va ularning fikrlarini olish
      if (pathname === "/api/people" && method === "GET") {
        const { results: peopleRows } = await env.DB.prepare(
          "SELECT * FROM shaxslar ORDER BY createdAt DESC"
        ).all();

        const { results: commentRows } = await env.DB.prepare(
          "SELECT * FROM comments ORDER BY timestamp DESC"
        ).all();

        const commentsByPerson = {};
        for (const c of commentRows) {
          if (!commentsByPerson[c.person_id]) {
            commentsByPerson[c.person_id] = [];
          }
          commentsByPerson[c.person_id].push({
            id: c.id,
            author: c.author,
            text: c.text,
            timestamp: c.timestamp
          });
        }

        const people = peopleRows.map((p) => ({
          ...p,
          achievements: safeJsonParse(p.achievements, []),
          facts: safeJsonParse(p.facts, []),
          comments: commentsByPerson[p.id] || []
        }));

        return json(people);
      }

      // 2. Boshlang'ich 15 ta shaxsni yuklash (Seed)
      if (pathname === "/api/seed" && method === "POST") {
        const { count } = await env.DB.prepare(
          "SELECT COUNT(*) AS count FROM shaxslar"
        ).first();

        if (count > 0) {
          return json({ seeded: false, message: "Baza allaqachon to'ldirilgan" });
        }

        const defaultPeople = await request.json();
        if (!Array.isArray(defaultPeople) || defaultPeople.length === 0) {
          return json({ error: "Ma'lumotlar massivi bo'sh" }, 400);
        }

        const statements = [];
        for (const p of defaultPeople) {
          statements.push(
            env.DB.prepare(
              `INSERT OR IGNORE INTO shaxslar
              (id, name, wikiTitle, imageUrl, years, country, category, tagline, bio, achievements, quote, facts, likes, createdAt)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            ).bind(
              p.id,
              p.name,
              p.wikiTitle || "",
              p.imageUrl || "",
              p.years || "",
              p.country || "",
              p.category || "Fan va texnologiya",
              p.tagline || "",
              p.bio || "",
              JSON.stringify(p.achievements || []),
              p.quote || "",
              JSON.stringify(p.facts || []),
              p.likes || 0,
              p.createdAt || Date.now()
            )
          );

          const commentsList = Array.isArray(p.comments)
            ? p.comments
            : Object.values(p.comments || {});

          for (const c of commentsList) {
            if (c && c.author && c.text) {
              statements.push(
                env.DB.prepare(
                  "INSERT INTO comments (person_id, author, text, timestamp) VALUES (?, ?, ?, ?)"
                ).bind(p.id, c.author, c.text, c.timestamp || Date.now())
              );
            }
          }
        }

        await env.DB.batch(statements);
        return json({ seeded: true, count: defaultPeople.length }, 201);
      }

      // 3. Yangi shaxs qo'shish
      if (pathname === "/api/people" && method === "POST") {
        const body = await request.json();
        if (!body.name || !body.years || !body.country || !body.bio) {
          return json({ error: "Majburiy maydonlar to'ldirilmagan" }, 400);
        }

        const id =
          body.id ||
          `${slugify(body.name)}-${Date.now().toString(36)}`;
        const createdAt = Date.now();

        await env.DB.prepare(
          `INSERT INTO shaxslar
          (id, name, wikiTitle, imageUrl, years, country, category, tagline, bio, achievements, quote, facts, likes, createdAt)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
          .bind(
            id,
            body.name.trim(),
            body.wikiTitle || "",
            body.imageUrl || "",
            body.years.trim(),
            body.country.trim(),
            body.category || "Fan va texnologiya",
            (body.tagline || "").trim(),
            body.bio.trim(),
            JSON.stringify(body.achievements || []),
            (body.quote || "").trim(),
            JSON.stringify(body.facts || []),
            typeof body.likes === "number" ? body.likes : 1,
            createdAt
          )
          .run();

        return json({ id, ...body, createdAt, comments: [] }, 201);
      }

      // 4. Like bosish / bekor qilish
      const likeMatch = pathname.match(/^\/api\/people\/([^/]+)\/like$/);
      if (likeMatch && method === "POST") {
        const personId = decodeURIComponent(likeMatch[1]);
        const { delta } = await request.json();
        const step = delta === -1 ? -1 : 1;

        await env.DB.prepare(
          "UPDATE shaxslar SET likes = MAX(0, likes + ?) WHERE id = ?"
        )
          .bind(step, personId)
          .run();

        const updated = await env.DB.prepare(
          "SELECT likes FROM shaxslar WHERE id = ?"
        )
          .bind(personId)
          .first();

        if (!updated) {
          return json({ error: "Shaxs topilmadi" }, 404);
        }

        return json({ id: personId, likes: updated.likes });
      }

      // 5. Fikr (comment) qo'shish
      const commentMatch = pathname.match(/^\/api\/people\/([^/]+)\/comments$/);
      if (commentMatch && method === "POST") {
        const personId = decodeURIComponent(commentMatch[1]);
        const { author, text } = await request.json();

        if (!author?.trim() || !text?.trim()) {
          return json({ error: "Ism va fikr matni kiritilishi shart" }, 400);
        }

        const timestamp = Date.now();
        const result = await env.DB.prepare(
          "INSERT INTO comments (person_id, author, text, timestamp) VALUES (?, ?, ?, ?)"
        )
          .bind(personId, author.trim(), text.trim(), timestamp)
          .run();

        return json(
          {
            id: result.meta?.last_row_id || Date.now(),
            person_id: personId,
            author: author.trim(),
            text: text.trim(),
            timestamp
          },
          201
        );
      }

      return env.ASSETS.fetch(request);
    } catch (err) {
      return json({ error: "Server xatosi", details: err.message }, 500);
    }
  }
};

function safeJsonParse(str, fallback) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

function slugify(text) {
  return String(text || "shaxs")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32) || "shaxs";
}