export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method;

    // API so'rovlari uchun umumiy JSON javob yordamchisi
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

    // CORS preflight so'rovi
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

        // Fikrlarni person_id bo'yicha guruhlash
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

        // JSON matn ko'rinishidagi massivlarni qayta tiklash
        const people = peopleRows.map((p) => ({
          ...p,
          achievements: safeJsonParse(p.achievements, []),
          facts: safeJsonParse(p.facts, []),
          comments: commentsByPerson[p.id] || []
        }));

        return json(people);
      }

      // 2. Baza bo'sh bo'lganda boshlang'ich 15 ta shaxsni bir martada yuklash (Seed)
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

          // Boshlang'ich fikrlarni ham qo'shish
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

        await