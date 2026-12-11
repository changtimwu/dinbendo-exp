// dinbendon.itsi.xyz — shop query frontend over D1.
//
// Routes:
//   GET /                    — search form + result list (LIKE on shop name + optional area filter)
//   GET /ask                 — natural-language search page
//   GET /shop/:id            — shop detail page with full menu
//   GET /healthz             — DB sanity check
//   GET /api/v1/shops        — JSON shop search
//   GET /api/v1/shops/:id    — JSON shop detail with menu
//   GET /api/v1/products     — JSON menu-product search
//   GET /api/v1/ask          — JSON natural-language search
//   GET /api/v1/healthz      — JSON DB sanity check
//
// HTML pages are server-rendered with no client JS. The JSON API is
// read-only and unauthenticated; see worker/openapi.yaml.

export interface Env {
  DB: D1Database;
  AI: Ai;
}

const SITE_TITLE = "DinBenDon Browser";
const SOURCE_URL = "https://github.com/changtimwu/dinbendo-exp";

// Surfaced as clickable chips on the home page so users see the
// shape of natural-language queries the worker understands. Each
// `why` is the hover tooltip — keep it short.
const ASK_EXAMPLES: { q: string; why: string }[] = [
  { q: "古亭站附近的炒飯",            why: "MRT 站附近 1.5 km" },
  { q: "fried rice near Taipei 101",   why: "English place + dish, auto-translated" },
  { q: "便當 in 內湖 under 100",       why: "服務類型 + 地區 + 價格上限" },
  { q: "最便宜的小籠包",               why: "依菜色排序" },
  { q: "新開的飲料店",                 why: "依更新時間排序" },
  { q: "coffee near 台灣大學",         why: "校園附近" },
  { q: "cheapest 便當 in 信義",        why: "中英混合也行" },
  { q: "台北車站附近的拉麵",            why: "車站定位" },
];

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;

    try {
      if (path === "/api" || path.startsWith("/api/")) {
        return await handleApi(req, env, url);
      }
      if (path === "/") return await renderSearch(env, url);
      if (path === "/ask") return await renderAsk(env, url);
      if (path === "/healthz") return await renderHealth(env);
      const shopMatch = path.match(/^\/shop\/(\d+)\/?$/);
      if (shopMatch) return await renderShop(env, Number(shopMatch[1]));
      return notFound();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (path === "/api" || path.startsWith("/api/")) {
        return apiErrorResponse(500, "internal_error", "Internal server error.");
      }
      return new Response(`Internal error: ${escapeHtml(msg)}`, {
        status: 500,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }
  },
} satisfies ExportedHandler<Env>;

// ─────────── pages ───────────

async function renderSearch(env: Env, url: URL): Promise<Response> {
  const q = (url.searchParams.get("q") ?? "").trim();
  const area = (url.searchParams.get("area") ?? "").trim();
  const limit = Math.min(Math.max(Number(url.searchParams.get("n")) || 50, 1), 200);

  type Row = {
    id: number;
    name: string;
    address: string | null;
    tel_no: string | null;
    owner_name: string | null;
    last_modified_date: string | null;
    img_count: number;
    source: string;
    rating: number | null;
    rating_count: number | null;
    gmaps_types_json: string | null;
  };

  let rows: Row[] = [];
  let total: number | null = null;

  if (q || area) {
    const filters: string[] = [];
    const params: unknown[] = [];
    if (q) {
      params.push(likePattern(q));
      filters.push(`(s.name LIKE ?${params.length} ESCAPE '\\' OR s.address LIKE ?${params.length} ESCAPE '\\')`);
    }
    if (area) {
      params.push(area);
      filters.push(`EXISTS (SELECT 1 FROM shop_sent_areas a WHERE a.shop_id = s.id AND a.area = ?${params.length})`);
    }
    const where = filters.length ? `WHERE ${filters.join(" AND ")}` : "";

    const countRes = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM shops s ${where}`
    ).bind(...params).first<{ n: number }>();
    total = countRes?.n ?? 0;

    const listRes = await env.DB.prepare(
      `SELECT s.id, s.name, s.address, s.tel_no, s.owner_name, s.last_modified_date,
              s.source, s.rating, s.rating_count, s.gmaps_types_json,
              COALESCE((SELECT COUNT(*) FROM products p JOIN categories c ON c.id = p.category_id
                        WHERE c.shop_id = s.id AND p.image_url IS NOT NULL), 0) AS img_count
       FROM shops s ${where}
       ORDER BY s.last_modified_date DESC NULLS LAST, s.id DESC
       LIMIT ${limit}`
    ).bind(...params).all<Row>();
    rows = listRes.results ?? [];
  }

  const body = /* html */ `
    <form action="/ask" method="get" class="ask-on-home">
      <label>✨ 自然語言搜尋</label>
      <div class="ask-row">
        <input type="search" name="q" placeholder="例：cheapest 便當 in 內湖" />
        <button type="submit">問</button>
      </div>
      <p class="hint">用一句話描述你想找的東西 — 模型會幫你翻譯地名 (Da'an → 大安) 與菜色，並對 MRT 站、地標附近 1.5 km 搜尋。</p>
      <ul class="examples">
        ${ASK_EXAMPLES.map(ex => `<li><a href="/ask?q=${encodeURIComponent(ex.q)}" title="${escapeAttr(ex.why)}">${escapeHtml(ex.q)}</a></li>`).join("")}
      </ul>
    </form>
    <form action="/" method="get" class="search">
      <input type="search" name="q" value="${escapeHtml(q)}" placeholder="店名 / 地址" />
      <input type="text" name="area" value="${escapeHtml(area)}" placeholder="送達地區 (例: 台北市)" />
      <button type="submit">搜尋</button>
    </form>
    ${
      (q || area)
        ? `<p class="meta">找到 <strong>${total}</strong> 家，顯示前 ${rows.length}。</p>`
        : `<p class="meta">輸入店名、地址，或送達地區開始搜尋。</p>`
    }
    ${
      rows.length
        ? `<ul class="results">${rows.map(rowHtml).join("")}</ul>`
        : (q || area)
        ? `<p class="empty">沒有符合的店家。</p>`
        : ""
    }
  `;

  return html(layout("搜尋店家", body));
}

function rowHtml(r: {
  id: number;
  name: string;
  address: string | null;
  tel_no: string | null;
  owner_name: string | null;
  last_modified_date: string | null;
  img_count: number;
  source?: string | null;
  rating?: number | null;
  rating_count?: number | null;
  gmaps_types_json?: string | null;
  dist_km?: number;
}): string {
  const isGmaps = r.source === "gmaps";
  const distBadge = r.dist_km != null
    ? `<span class="badge dist">${r.dist_km.toFixed(2)} km</span>`
    : "";
  const srcBadge = isGmaps
    ? `<span class="badge src-gmaps" title="from Google Maps">🗺 maps</span>`
    : "";
  const ratingBadge = isGmaps && r.rating != null
    ? `<span class="badge rating" title="${r.rating_count ?? "?"} reviews">★ ${r.rating.toFixed(1)}</span>`
    : "";
  const imgBadge = !isGmaps && r.img_count > 0
    ? `<span class="badge" title="${r.img_count} 張產品圖">📷 ${r.img_count}</span>`
    : "";
  // gmaps cuisine type goes in the meta line; dinbendon shows owner + updated date.
  let cuisine = "";
  if (isGmaps && r.gmaps_types_json) {
    try {
      const arr = JSON.parse(r.gmaps_types_json) as unknown[];
      if (Array.isArray(arr) && arr.length && typeof arr[0] === "string") {
        cuisine = `🍴 ${escapeHtml(arr[0])}`;
      }
    } catch { /* malformed JSON — skip */ }
  }
  const dinbendonMeta = isGmaps ? "" : [
    r.tel_no ? `☎ ${escapeHtml(r.tel_no)}` : "",
    r.owner_name ? ` · ${escapeHtml(r.owner_name)}` : "",
    r.last_modified_date ? ` · 更新 ${escapeHtml(r.last_modified_date)}` : "",
  ].join("");
  return /* html */ `
    <li${isGmaps ? ' class="gmaps"' : ""}>
      <a href="/shop/${r.id}" class="name">${escapeHtml(r.name)}</a> ${srcBadge}${ratingBadge}${imgBadge}${distBadge}
      <div class="addr">${escapeHtml(r.address ?? "—")}</div>
      <div class="meta">
        ${cuisine}
        ${dinbendonMeta}
        · id ${r.id}
      </div>
    </li>
  `;
}

async function renderShop(env: Env, id: number): Promise<Response> {
  type ShopRow = {
    id: number; name: string; description: string | null; url: string | null;
    tel_no: string | null; fax_no: string | null; address: string | null;
    lat: number | null; lng: number | null;
    last_modified_date: string | null; owner_name: string | null;
    notice: string | null; public_notice: string | null;
  };
  const shop = await env.DB.prepare(
    `SELECT id, name, description, url, tel_no, fax_no, address, lat, lng,
            last_modified_date, owner_name, notice, public_notice
     FROM shops WHERE id = ?1`
  ).bind(id).first<ShopRow>();

  if (!shop) return notFound();

  type AreaRow = { area: string };
  type SvcRow = { service_type: string };
  type CatRow = { id: number; name: string | null; position: number };
  type ProdRow = {
    id: number; category_id: number; name: string | null; position: number;
    image_url: string | null; image_thumbnail_url: string | null;
  };
  type VarRow = { product_id: number; name: string | null; price: number | null; position: number };

  const [areas, svcs, cats, prods, vars_] = await Promise.all([
    env.DB.prepare(`SELECT area FROM shop_sent_areas WHERE shop_id = ?1 ORDER BY LENGTH(area) DESC, area`).bind(id).all<AreaRow>(),
    env.DB.prepare(`SELECT service_type FROM shop_service_types WHERE shop_id = ?1 ORDER BY service_type`).bind(id).all<SvcRow>(),
    env.DB.prepare(`SELECT id, name, position FROM categories WHERE shop_id = ?1 ORDER BY position`).bind(id).all<CatRow>(),
    env.DB.prepare(
      `SELECT p.id, p.category_id, p.name, p.position, p.image_url, p.image_thumbnail_url
       FROM products p JOIN categories c ON c.id = p.category_id
       WHERE c.shop_id = ?1 ORDER BY c.position, p.position`
    ).bind(id).all<ProdRow>(),
    env.DB.prepare(
      `SELECT v.product_id, v.name, v.price, v.position
       FROM variations v JOIN products p ON p.id = v.product_id
       JOIN categories c ON c.id = p.category_id
       WHERE c.shop_id = ?1 ORDER BY v.product_id, v.position`
    ).bind(id).all<VarRow>(),
  ]);

  const varsByProd = new Map<number, VarRow[]>();
  for (const v of vars_.results ?? []) {
    const arr = varsByProd.get(v.product_id) ?? [];
    arr.push(v);
    varsByProd.set(v.product_id, arr);
  }
  const prodsByCat = new Map<number, ProdRow[]>();
  for (const p of prods.results ?? []) {
    const arr = prodsByCat.get(p.category_id) ?? [];
    arr.push(p);
    prodsByCat.set(p.category_id, arr);
  }

  const totalProducts = (prods.results ?? []).length;
  const imgUrls = (prods.results ?? []).filter(p => p.image_url).map(p => p.image_url!);
  const isMenuImagePattern =
    imgUrls.length > 0 && imgUrls.length <= 2 && imgUrls.length / Math.max(totalProducts, 1) <= 0.15;

  const menuImagesBlock = imgUrls.length
    ? /* html */ `
      <section class="images">
        <h2>${isMenuImagePattern ? "菜單照片" : "產品照片"}</h2>
        <div class="image-grid">
          ${imgUrls.map(u => `<a href="https://dinbendon.net${escapeAttr(u)}" target="_blank" rel="noopener"><img loading="lazy" src="https://dinbendon.net${escapeAttr(u)}" alt="" /></a>`).join("")}
        </div>
      </section>` : "";

  const tags = [
    ...(svcs.results ?? []).map(s => s.service_type),
  ];

  const visibleAreas = (areas.results ?? [])
    .map(a => a.area)
    .filter(a => a.length >= 2)
    .slice(0, 20);

  const menuBlock = (cats.results ?? []).map(cat => {
    const items = prodsByCat.get(cat.id) ?? [];
    if (!items.length) return "";
    return /* html */ `
      <section class="cat">
        <h3>${escapeHtml(cat.name ?? "—")}</h3>
        <ul class="items">
          ${items.map(p => {
            const vs = varsByProd.get(p.id) ?? [];
            const priceCell = vs.length === 1 && (!vs[0].name)
              ? formatPrice(vs[0].price)
              : vs.length
              ? vs.map(v => `<span class="var">${escapeHtml(v.name ?? "")} ${formatPrice(v.price)}</span>`).join("")
              : "";
            const img = p.image_thumbnail_url
              ? `<img class="thumb" loading="lazy" src="https://dinbendon.net${escapeAttr(p.image_thumbnail_url)}" alt="" />`
              : "";
            return `<li>${img}<span class="pname">${escapeHtml(p.name ?? "")}</span><span class="prices">${priceCell}</span></li>`;
          }).join("")}
        </ul>
      </section>
    `;
  }).join("");

  const body = /* html */ `
    <p><a href="/" class="back">← 搜尋</a></p>
    <header class="shop-head">
      <h1>${escapeHtml(shop.name)}</h1>
      ${shop.description ? `<p class="subtitle">${escapeHtml(shop.description)}</p>` : ""}
      <dl class="facts">
        ${shop.address ? `<dt>地址</dt><dd>${escapeHtml(shop.address)}${shop.lat && shop.lng ? ` <a href="https://www.google.com/maps/search/?api=1&query=${shop.lat},${shop.lng}" target="_blank" rel="noopener">地圖</a>` : ""}</dd>` : ""}
        ${shop.tel_no ? `<dt>電話</dt><dd>${escapeHtml(shop.tel_no)}</dd>` : ""}
        ${shop.fax_no ? `<dt>傳真</dt><dd>${escapeHtml(shop.fax_no)}</dd>` : ""}
        ${shop.url ? `<dt>網址</dt><dd><a href="${escapeAttr(shop.url)}" target="_blank" rel="noopener">${escapeHtml(shop.url)}</a></dd>` : ""}
        ${tags.length ? `<dt>類型</dt><dd>${tags.map(t => `<span class="tag">${escapeHtml(t)}</span>`).join(" ")}</dd>` : ""}
        ${visibleAreas.length ? `<dt>送達</dt><dd>${visibleAreas.map(a => `<a class="tag" href="/?area=${encodeURIComponent(a)}">${escapeHtml(a)}</a>`).join(" ")}</dd>` : ""}
        ${shop.notice ? `<dt>備註</dt><dd class="notice">${escapeMultiline(shop.notice)}</dd>` : ""}
        ${shop.public_notice ? `<dt>公告</dt><dd class="notice">${escapeMultiline(shop.public_notice)}</dd>` : ""}
        ${shop.last_modified_date ? `<dt>更新</dt><dd>${escapeHtml(shop.last_modified_date)}${shop.owner_name ? ` · by ${escapeHtml(shop.owner_name)}` : ""}</dd>` : ""}
        <dt>shopId</dt><dd>${shop.id} · <a href="https://dinbendon.net/do/idine?shop=${shop.id}" target="_blank" rel="noopener">官方頁面</a></dd>
      </dl>
    </header>
    ${menuImagesBlock}
    ${menuBlock || `<p class="empty">沒有菜單資料。</p>`}
  `;
  return html(layout(shop.name, body));
}

// ─────────── /ask — natural-language search ───────────

type ParsedIntent = {
  item_keywords: string[];
  area: string | null;
  near_landmark: string | null;  // raw landmark text (MRT station, building, etc.) for geocoding
  service_type: string | null;
  sort_by: "price_asc" | "price_desc" | "newest" | "relevance";
  max_price: number | null;
  result_grain: "product" | "shop";
  limit: number;
  rationale: string;
};

const INTENT_SCHEMA = {
  type: "object",
  properties: {
    item_keywords: { type: "array", items: { type: "string" } },
    area: { type: ["string", "null"] },
    near_landmark: { type: ["string", "null"] },
    service_type: { type: ["string", "null"] },
    sort_by: { type: "string", enum: ["price_asc", "price_desc", "newest", "relevance"] },
    max_price: { type: ["number", "null"] },
    result_grain: { type: "string", enum: ["product", "shop"] },
    limit: { type: "number" },
    rationale: { type: "string" },
  },
  required: [
    "item_keywords", "area", "near_landmark", "service_type", "sort_by",
    "max_price", "result_grain", "limit", "rationale",
  ],
  additionalProperties: false,
};

const PROXIMITY_RADIUS_KM = 1.5;
const NL_MODEL = "@cf/google/gemma-4-26b-a4b-it";
const NOMINATIM_UA = "dinbendon.itsi.xyz (https://dinbendon.itsi.xyz; https://github.com/changtimwu/dinbendo-exp)";

const SERVICE_TYPES = ["便當", "中式", "麵食", "飲料", "小吃", "日式", "其他", "甜點", "南洋", "西式"] as const;
const SORTS = ["price_asc", "price_desc", "newest", "relevance"] as const;

// Try one call to env.AI.run and recover a JSON object from its response,
// regardless of which response shape Workers AI uses or whether the model
// wrapped the JSON in prose / markdown. Returns null when nothing parses.
async function tryParseIntentCall(env: Env, systemPrompt: string, userPrompt: string): Promise<Record<string, unknown> | null> {
  const res = await env.AI.run(
    NL_MODEL as keyof AiModels,
    {
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
      response_format: { type: "json_schema", json_schema: INTENT_SCHEMA },
      reasoning_effort: "none",
      max_tokens: 600,
    } as never,
  ) as unknown as Record<string, unknown>;

  let text: string | unknown = res?.response;
  if (typeof text !== "string" && Array.isArray(res?.choices)) {
    const choice = (res.choices as Array<{ message?: { content?: unknown; reasoning?: unknown } }>)[0];
    text = choice?.message?.content;
    if (typeof text !== "string" || !text) text = choice?.message?.reasoning;
  }

  if (typeof text === "string") {
    try { return JSON.parse(text); } catch { /* try prose fallback */ }
    const m = text.match(/\{[\s\S]*\}/);
    if (m) {
      try { return JSON.parse(m[0]); } catch { /* fall through */ }
    }
  } else if (text && typeof text === "object") {
    return text as Record<string, unknown>;
  }
  return null;
}

async function parseIntent(env: Env, query: string): Promise<ParsedIntent> {
  const system = [
    "You parse food-delivery search queries for a Taiwanese platform into JSON.",
    "The platform's data is in Traditional Chinese. When the user uses English names for places or dishes, translate to the Taiwanese term. Examples: Da'an → 大安, Xinyi → 信義, Songshan → 松山, Neihu → 內湖, soup dumplings → 小籠包, lunchbox → 便當, bubble tea → 珍珠奶茶, fried rice → 炒飯.",
    `Service types available: ${SERVICE_TYPES.join(", ")}.`,
    "Fields:",
    "  area:           a Taipei-area district / city name from the delivery list (e.g. 大安, 內湖, 台北市). Use ONLY for broad districts. Leave null if the user named something more specific (an MRT station, building, road, university, etc.).",
    "  near_landmark:  a specific landmark string suitable for geocoding (e.g. \"古亭站\", \"台北車站\", \"台灣大學\", \"信義誠品\", \"台北101\"). Use whenever the user mentions a station, building, university, road, or other point of interest — even if you also recognize a containing district. ALWAYS preserve city qualifiers — \"Taipei 101\" → \"台北101\" (not just \"101\"), \"Taipei Main Station\" → \"台北車站\", \"Taipei Zoo\" → \"台北市立動物園\". Stations: append \"站\" if missing (\"Songshan\" → \"松山車站\" or \"松山火車站\"; if the user says \"MRT\" or \"捷運\" use \"捷運XX站\").",
    "  item_keywords:  dish names (e.g. \"炒飯\", \"小籠包\"). Empty for restaurant-level queries.",
    "  result_grain:   \"product\" if a specific dish is named, otherwise \"shop\".",
    "  rationale:      one-line Chinese summary of what you understood (e.g. \"大安最便宜的小籠包\").",
    "  limit:          default 20.",
    "Output only valid JSON.",
    "Examples:",
    'Q: cheapest soup dumplings in Da\'an district',
    'A: {"item_keywords":["小籠包"],"area":"大安","near_landmark":null,"service_type":null,"sort_by":"price_asc","max_price":null,"result_grain":"product","limit":20,"rationale":"大安最便宜的小籠包"}',
    "Q: 古亭站附近的炒飯",
    'A: {"item_keywords":["炒飯"],"area":null,"near_landmark":"古亭站","service_type":null,"sort_by":"relevance","max_price":null,"result_grain":"product","limit":20,"rationale":"古亭站附近的炒飯"}',
    "Q: fried rice near Taipei Main Station",
    'A: {"item_keywords":["炒飯"],"area":null,"near_landmark":"台北車站","service_type":null,"sort_by":"relevance","max_price":null,"result_grain":"product","limit":20,"rationale":"台北車站附近的炒飯"}',
    "Q: coffee near Taipei 101",
    'A: {"item_keywords":["咖啡"],"area":null,"near_landmark":"台北101","service_type":null,"sort_by":"relevance","max_price":null,"result_grain":"product","limit":20,"rationale":"台北101附近的咖啡"}',
    "Q: 便當 in 內湖 under 100",
    'A: {"item_keywords":[],"area":"內湖","near_landmark":null,"service_type":"便當","sort_by":"price_asc","max_price":100,"result_grain":"shop","limit":20,"rationale":"內湖區、100元以下的便當店"}',
    "Q: 新開的飲料店",
    'A: {"item_keywords":[],"area":null,"near_landmark":null,"service_type":"飲料","sort_by":"newest","max_price":null,"result_grain":"shop","limit":20,"rationale":"最新加入的飲料店"}',
    "Q: 台大附近的咖啡店",
    'A: {"item_keywords":[],"area":null,"near_landmark":"台灣大學","service_type":null,"sort_by":"relevance","max_price":null,"result_grain":"shop","limit":20,"rationale":"台大附近的咖啡店"}',
  ].join("\n");

  // First pass: the well-tuned prompt with examples. Succeeds ~95% of the time.
  let obj = await tryParseIntentCall(env, system, query);

  // Recovery pass: Gemma 4 occasionally ignores `response_format` and
  // outputs a markdown-bulleted reasoning trace with no { … } anywhere.
  // The regex fallback can't recover that, so retry once with a stripped
  // system prompt that constrains output even harder. Keeps the same
  // schema + model for consistency.
  if (!obj) {
    const strict = [
      "You parse food-delivery search queries into JSON for a Taiwanese platform.",
      "OUTPUT RULES (non-negotiable): respond with a single JSON object only. The first character MUST be `{` and the last MUST be `}`. No prose, no markdown, no bullets, no explanation.",
      `Schema fields: item_keywords (string[]), area (string|null), near_landmark (string|null), service_type (string|null, one of: ${SERVICE_TYPES.join(", ")}), sort_by (one of: ${SORTS.join(", ")}), max_price (number|null), result_grain ("product"|"shop"), limit (number, default 20), rationale (string).`,
      "near_landmark holds MRT stations / buildings / universities / roads (preserve city qualifiers, append 站 for stations). area holds broad districts only.",
      'Example. Q: 古亭站附近的炒飯',
      'A: {"item_keywords":["炒飯"],"area":null,"near_landmark":"古亭站","service_type":null,"sort_by":"relevance","max_price":null,"result_grain":"product","limit":20,"rationale":"古亭站附近的炒飯"}',
    ].join("\n");
    obj = await tryParseIntentCall(env, strict, query);
    if (obj) console.log(`[ask] q=${JSON.stringify(query)} parseIntent recovered on retry`);
  }

  if (!obj) throw new Error("model returned no JSON after retry");

  const sort = (SORTS as readonly string[]).includes(obj.sort_by as string)
    ? (obj.sort_by as ParsedIntent["sort_by"])
    : "relevance";
  const grain = obj.result_grain === "product" ? "product" : "shop";
  const items = Array.isArray(obj.item_keywords)
    ? obj.item_keywords.filter((s: unknown): s is string => typeof s === "string" && s.length > 0)
    : [];
  return {
    item_keywords: items,
    area: typeof obj.area === "string" && obj.area.length > 0 ? obj.area : null,
    near_landmark: typeof obj.near_landmark === "string" && obj.near_landmark.length > 0 ? obj.near_landmark : null,
    service_type: typeof obj.service_type === "string" && obj.service_type.length > 0 ? obj.service_type : null,
    sort_by: sort,
    max_price: typeof obj.max_price === "number" && isFinite(obj.max_price) ? obj.max_price : null,
    result_grain: grain,
    limit: Math.min(
      Math.max(Math.floor(typeof obj.limit === "number" && isFinite(obj.limit) ? obj.limit : 20), 1),
      50,
    ),
    rationale: typeof obj.rationale === "string" ? obj.rationale : "",
  };
}

type Geocode = { lat: number; lng: number; display_name: string };

async function geocode(env: Env, query: string): Promise<Geocode | null> {
  const key = query.trim();
  if (!key) return null;

  // 1. Cache lookup
  const cached = await env.DB.prepare(
    "SELECT lat, lng, display_name FROM geocache WHERE query = ?1"
  ).bind(key).first<{ lat: number | null; lng: number | null; display_name: string | null }>();
  if (cached) {
    if (cached.lat == null || cached.lng == null) return null;
    return { lat: cached.lat, lng: cached.lng, display_name: cached.display_name ?? key };
  }

  // 2. Cache miss → call Nominatim. Country-restricted to Taiwan; one result.
  const url = new URL("https://nominatim.openstreetmap.org/search");
  url.searchParams.set("q", key);
  url.searchParams.set("countrycodes", "tw");
  url.searchParams.set("limit", "1");
  url.searchParams.set("format", "json");
  url.searchParams.set("addressdetails", "0");

  let hit: Geocode | null = null;
  try {
    const r = await fetch(url.toString(), {
      headers: { "user-agent": NOMINATIM_UA, "accept": "application/json" },
      cf: { cacheTtl: 86400, cacheEverything: true } as RequestInitCfProperties,
    });
    if (r.ok) {
      const arr = (await r.json()) as Array<{ lat: string; lon: string; display_name: string }>;
      if (Array.isArray(arr) && arr.length > 0) {
        const lat = parseFloat(arr[0].lat);
        const lng = parseFloat(arr[0].lon);
        if (isFinite(lat) && isFinite(lng)) {
          hit = { lat, lng, display_name: arr[0].display_name };
        }
      }
    }
  } catch {
    // network or JSON failure — treat as miss; we'll still cache the null
    // so we don't hammer Nominatim with retries for the same bad term.
  }

  // 3. Save (negative cache included so repeat-misses stay cheap)
  await env.DB.prepare(
    "INSERT OR REPLACE INTO geocache(query, lat, lng, display_name, fetched_at) VALUES (?1, ?2, ?3, ?4, ?5)"
  ).bind(
    key,
    hit?.lat ?? null,
    hit?.lng ?? null,
    hit?.display_name ?? null,
    Math.floor(Date.now() / 1000),
  ).run();

  return hit;
}

function distanceKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

function boundingBox(lat: number, lng: number, radiusKm: number): { latMin: number; latMax: number; lngMin: number; lngMax: number } {
  const dLat = radiusKm / 111;                                  // 1° lat ≈ 111 km
  const dLng = radiusKm / (111 * Math.cos(lat * Math.PI / 180)); // narrows toward the poles
  return { latMin: lat - dLat, latMax: lat + dLat, lngMin: lng - dLng, lngMax: lng + dLng };
}

type Near = { lat: number; lng: number; radiusKm: number };

type ProductRow = {
  product_id: number;
  product_api_id: number | null;
  variation_id: number | null;
  variation_api_id: number | null;
  variation_name: string | null;
  shop_id: number;
  shop_name: string;
  address: string | null;
  tel_no: string | null;
  category: string | null;
  product: string | null;
  image_url: string | null;
  image_thumbnail_url: string | null;
  price: number | null;
  lat?: number | null;
  lng?: number | null;
  dist_km?: number;
};

async function runProductSearch(db: D1Database, intent: ParsedIntent, near: Near | null): Promise<ProductRow[]> {
  const kws = intent.item_keywords.slice(0, 5);
  if (!kws.length) return [];

  const bindings: unknown[] = [];
  const likeClauses: string[] = [];
  for (const k of kws) {
    bindings.push(likePattern(k));
    likeClauses.push(`p.name LIKE ?${bindings.length} ESCAPE '\\'`);
  }
  const filters: string[] = [`(${likeClauses.join(" OR ")})`];

  if (intent.area) {
    bindings.push(intent.area);
    filters.push(`EXISTS (SELECT 1 FROM shop_sent_areas a WHERE a.shop_id = s.id AND a.area = ?${bindings.length})`);
  }
  if (intent.service_type) {
    bindings.push(intent.service_type);
    filters.push(`EXISTS (SELECT 1 FROM shop_service_types t WHERE t.shop_id = s.id AND t.service_type = ?${bindings.length})`);
  }
  if (intent.max_price !== null) {
    bindings.push(intent.max_price);
    filters.push(`v.price <= ?${bindings.length}`);
  }
  if (near) {
    const bb = boundingBox(near.lat, near.lng, near.radiusKm);
    bindings.push(bb.latMin, bb.latMax, bb.lngMin, bb.lngMax);
    filters.push(`s.lat IS NOT NULL AND s.lat BETWEEN ?${bindings.length - 3} AND ?${bindings.length - 2}`);
    filters.push(`s.lng BETWEEN ?${bindings.length - 1} AND ?${bindings.length}`);
  }

  let orderBy = "s.last_modified_date DESC";
  if (intent.sort_by === "price_asc") orderBy = "(v.price IS NULL), v.price ASC";
  else if (intent.sort_by === "price_desc") orderBy = "(v.price IS NULL), v.price DESC";
  // newest / relevance → date desc (current default)

  // When proximity is active, fetch a wider candidate pool and re-rank by distance in JS.
  const fetchLimit = near ? Math.max(intent.limit * 5, 50) : intent.limit;

  const sql = `
    SELECT p.id AS product_id, p.api_id AS product_api_id,
           v.id AS variation_id, v.api_id AS variation_api_id, v.name AS variation_name,
           s.id AS shop_id, s.name AS shop_name, s.address, s.tel_no,
           c.name AS category, p.name AS product, p.image_url, p.image_thumbnail_url, v.price,
           s.lat, s.lng
    FROM products p
    JOIN categories c ON c.id = p.category_id
    JOIN shops      s ON s.id = c.shop_id
    LEFT JOIN variations v ON v.product_id = p.id
    WHERE ${filters.join(" AND ")}
    ORDER BY ${orderBy}
    LIMIT ${fetchLimit}
  `;
  const r = await db.prepare(sql).bind(...bindings).all<ProductRow>();
  const rows = r.results ?? [];
  if (!near) return rows;

  const withDist = rows
    .filter(x => x.lat != null && x.lng != null)
    .map(x => ({ ...x, dist_km: distanceKm(near.lat, near.lng, x.lat!, x.lng!) }))
    .filter(x => x.dist_km! <= near.radiusKm);

  // For "cheapest near X" we want price first, but only among nearby; rows are
  // already in price-asc order from SQL, so a stable filter preserves it. For
  // relevance/newest, sort by distance.
  if (intent.sort_by !== "price_asc" && intent.sort_by !== "price_desc") {
    withDist.sort((a, b) => a.dist_km! - b.dist_km!);
  }
  return withDist.slice(0, intent.limit);
}

type ShopRow = {
  id: number;
  name: string;
  address: string | null;
  tel_no: string | null;
  owner_name: string | null;
  last_modified_date: string | null;
  img_count: number;
  source: string;
  rating: number | null;
  rating_count: number | null;
  gmaps_types_json: string | null;
  lat?: number | null;
  lng?: number | null;
  dist_km?: number;
};

// Single shop-grain SQL covering both dinbendon and gmaps rows.
// area / service_type filters use EXISTS subqueries that naturally exclude
// gmaps rows (which have no entries in shop_sent_areas / shop_service_types),
// so "便當 in 內湖" stays dinbendon-only — gmaps doesn't know that metadata.
// item_keywords match name OR address OR gmaps_types_json so a query like
// "Japanese near 台北101" hits gmaps cuisine types.
async function runShopSearch(
  db: D1Database,
  intent: ParsedIntent,
  near: Near | null,
  opts: {
    sourceFilter?: "gmaps" | "dinbendon";
    limitOverride?: number;
    // Extra keywords ORed into the keyword filter alongside item_keywords.
    // Used by the product-grain sidecar to pass raw English tokens, since
    // gmaps_types_json stores English ("Ramen restaurant") while the LLM
    // often translates item_keywords into Chinese.
    extraKeywords?: string[];
  } = {},
): Promise<ShopRow[]> {
  const bindings: unknown[] = [];
  const filters: string[] = [];

  if (opts.sourceFilter) {
    bindings.push(opts.sourceFilter);
    filters.push(`s.source = ?${bindings.length}`);
  }
  // area + service_type live in dinbendon-only side tables. Skip them when
  // the caller wants only gmaps rows (otherwise the EXISTS subqueries
  // always fail and the sidecar returns 0 results).
  const skipDinbendonFilters = opts.sourceFilter === "gmaps";
  if (intent.area && !skipDinbendonFilters) {
    bindings.push(intent.area);
    filters.push(`EXISTS (SELECT 1 FROM shop_sent_areas a WHERE a.shop_id = s.id AND a.area = ?${bindings.length})`);
  }
  if (intent.service_type && !skipDinbendonFilters) {
    bindings.push(intent.service_type);
    filters.push(`EXISTS (SELECT 1 FROM shop_service_types t WHERE t.shop_id = s.id AND t.service_type = ?${bindings.length})`);
  }
  const keywords = [...intent.item_keywords.slice(0, 5), ...(opts.extraKeywords ?? []).slice(0, 5)];
  if (keywords.length) {
    const parts: string[] = [];
    for (const k of keywords) {
      bindings.push(likePattern(k));
      const i = bindings.length;
      parts.push(
        `s.name LIKE ?${i} ESCAPE '\\'`,
        `s.address LIKE ?${i} ESCAPE '\\'`,
        `s.gmaps_types_json LIKE ?${i} ESCAPE '\\'`,
      );
    }
    filters.push(`(${parts.join(" OR ")})`);
  }
  if (near) {
    const bb = boundingBox(near.lat, near.lng, near.radiusKm);
    bindings.push(bb.latMin, bb.latMax, bb.lngMin, bb.lngMax);
    filters.push(`s.lat IS NOT NULL AND s.lat BETWEEN ?${bindings.length - 3} AND ?${bindings.length - 2}`);
    filters.push(`s.lng BETWEEN ?${bindings.length - 1} AND ?${bindings.length}`);
  }

  const where = filters.length ? `WHERE ${filters.join(" AND ")}` : "";
  // Without proximity: dinbendon by last_modified_date (NULL for gmaps, so they sink).
  // With proximity: distance rerank in JS, so initial order is just a candidate pool.
  const orderBy = "s.last_modified_date DESC";
  const limit = opts.limitOverride ?? intent.limit;
  const fetchLimit = near ? Math.max(limit * 5, 50) : limit;

  const sql = `
    SELECT s.id, s.name, s.address, s.tel_no, s.owner_name, s.last_modified_date,
           s.lat, s.lng, s.source, s.rating, s.rating_count, s.gmaps_types_json,
           COALESCE((SELECT COUNT(*) FROM products p JOIN categories c ON c.id = p.category_id
                     WHERE c.shop_id = s.id AND p.image_url IS NOT NULL), 0) AS img_count
    FROM shops s
    ${where}
    ORDER BY ${orderBy}
    LIMIT ${fetchLimit}
  `;
  const r = await db.prepare(sql).bind(...bindings).all<ShopRow>();
  const rows = r.results ?? [];
  if (!near) return rows;

  return rows
    .filter(x => x.lat != null && x.lng != null)
    .map(x => ({ ...x, dist_km: distanceKm(near.lat, near.lng, x.lat!, x.lng!) }))
    .filter(x => x.dist_km! <= near.radiusKm)
    .sort((a, b) => a.dist_km! - b.dist_km!)
    .slice(0, limit);
}

function askFormHtml(q: string): string {
  return /* html */ `
    <p><a href="/" class="back">← 結構化搜尋</a></p>
    <form action="/ask" method="get" class="ask-page">
      <input type="search" name="q" value="${escapeHtml(q)}" placeholder="例：cheapest 便當 in 內湖" autofocus />
      <button type="submit">問</button>
    </form>
  `;
}

function intentBlockHtml(intent: ParsedIntent, geo: Geocode | null): string {
  const chips: string[] = [];
  if (intent.item_keywords.length) chips.push("關鍵字: " + intent.item_keywords.join(", "));
  if (intent.area) chips.push("地區: " + intent.area);
  if (intent.near_landmark) {
    chips.push(geo
      ? `📍 ${intent.near_landmark} (${PROXIMITY_RADIUS_KM}km)`
      : `📍 ${intent.near_landmark} (找不到位置)`);
  }
  if (intent.service_type) chips.push("類型: " + intent.service_type);
  if (intent.max_price !== null) chips.push("≤ $" + intent.max_price);
  if (intent.sort_by === "price_asc") chips.push("最便宜");
  else if (intent.sort_by === "price_desc") chips.push("最貴");
  else if (intent.sort_by === "newest") chips.push("最新");
  const geoLine = geo
    ? `<div class="geo">📍 <small>${escapeHtml(geo.display_name)}</small></div>`
    : intent.near_landmark
      ? `<div class="geo geo-miss">⚠️ <small>「${escapeHtml(intent.near_landmark)}」找不到座標，已忽略附近條件</small></div>`
      : "";
  return /* html */ `
    <div class="intent">
      <div><span class="label">✨ 理解為：</span><strong>${escapeHtml(intent.rationale || "(沒有 rationale)")}</strong></div>
      ${chips.length ? `<div class="chips">${chips.map(c => `<span class="chip">${escapeHtml(c)}</span>`).join("")}</div>` : ""}
      ${geoLine}
    </div>
  `;
}

function productRowHtml(r: ProductRow): string {
  const thumb = r.image_thumbnail_url
    ? `<img class="thumb" loading="lazy" src="https://dinbendon.net${escapeAttr(r.image_thumbnail_url)}" alt="" />`
    : `<span class="thumb thumb-empty"></span>`;
  const dist = r.dist_km != null
    ? `<span class="dist-inline">${r.dist_km.toFixed(2)} km</span>`
    : "";
  return /* html */ `
    <li class="product">
      ${thumb}
      <div class="pinfo">
        <div class="pname">${escapeHtml(r.product ?? "—")}</div>
        <div class="pmeta">
          <a href="/shop/${r.shop_id}">${escapeHtml(r.shop_name)}</a>
          ${r.category ? ` · ${escapeHtml(r.category)}` : ""}
          ${dist ? ` · ${dist}` : ""}
        </div>
        ${r.address ? `<div class="paddr">${escapeHtml(r.address)}</div>` : ""}
      </div>
      <div class="pprice">${r.price != null ? `$${r.price}` : ""}</div>
    </li>
  `;
}

async function renderAsk(env: Env, url: URL): Promise<Response> {
  const q = (url.searchParams.get("q") ?? "").trim();

  if (!q) {
    return html(layout("AI 搜尋", askFormHtml("") + `<p class="meta">輸入一句話開始 — 例如「古亭站附近的炒飯」「cheapest 便當 in 內湖」「最新的飲料店」。</p>`));
  }

  // Streamed response: the form + "searching…" spinner render in <100ms;
  // intent parse + geocode + SQL stream in when ready.
  const encoder = new TextEncoder();
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();

  const earlyHtml = layoutHead("AI 搜尋: " + q) + askFormHtml(q) + /* html */ `
    <div id="loading" class="searching" aria-live="polite">
      <span class="spinner"></span>
      <span>搜尋中…</span>
      <span class="status">解析查詢 → 地圖定位 → 查詢菜單</span>
    </div>
  `;
  writer.write(encoder.encode(earlyHtml));

  // Run the work concurrently with the response flush. The Worker keeps
  // executing until the stream is closed, so this background task lives
  // for the full response duration without needing ctx.waitUntil.
  void (async () => {
    let intent: ParsedIntent | null = null;
    let geo: Geocode | null = null;
    let near: Near | null = null;
    const t0 = Date.now();
    let t1 = t0, t2 = t0, t3 = t0;

    try {
      intent = await parseIntent(env, q);
      t1 = Date.now();

      if (intent.near_landmark) {
        geo = await geocode(env, intent.near_landmark);
        if (geo) near = { lat: geo.lat, lng: geo.lng, radiusKm: PROXIMITY_RADIUS_KM };
      }
      t2 = Date.now();

      let resultsHtml: string;
      if (intent.result_grain === "product") {
        const rows = await runProductSearch(env.DB, intent, near);
        // Sidecar: gmaps shops nearby that match the same keywords. Only
        // shown when proximity is active — without near, gmaps shops have
        // no useful filter (no service_type, no area, no last_modified).
        // Pass raw query tokens as extra keywords so English words like
        // "ramen" can still match English gmaps_types_json even after the
        // LLM translates item_keywords into Chinese.
        const rawTokens = q.split(/[\s,]+/).filter((t) => /^[A-Za-z]{3,}$/.test(t));
        const gmapsRows = near
          ? await runShopSearch(env.DB, intent, near, { sourceFilter: "gmaps", limitOverride: 10, extraKeywords: rawTokens })
          : [];
        const productList = rows.length
          ? `<ul class="results products">${rows.map(productRowHtml).join("")}</ul>`
          : `<p class="empty">沒有符合的菜單項目。${near ? `(在 ${escapeHtml(intent.near_landmark!)} ${PROXIMITY_RADIUS_KM}km 範圍內) ` : ""}試試放寬條件，或<a href="/">改用結構化搜尋</a>。</p>`;
        const gmapsSection = gmapsRows.length
          ? `<h3 class="gmaps-heading">🍽 附近的餐廳 <small>(Google Maps)</small></h3><ul class="results gmaps-list">${gmapsRows.map(rowHtml).join("")}</ul>`
          : "";
        resultsHtml = productList + gmapsSection;
        t3 = Date.now();
        console.log(`[ask] q=${JSON.stringify(q)} parse=${t1 - t0}ms geo=${t2 - t1}ms query=${t3 - t2}ms total=${t3 - t0}ms grain=product rows=${rows.length} gmaps=${gmapsRows.length}`);
      } else {
        const rows = await runShopSearch(env.DB, intent, near);
        resultsHtml = rows.length
          ? `<ul class="results">${rows.map(rowHtml).join("")}</ul>`
          : `<p class="empty">沒有符合的店家。${near ? `(在 ${escapeHtml(intent.near_landmark!)} ${PROXIMITY_RADIUS_KM}km 範圍內) ` : ""}試試放寬條件，或<a href="/">改用結構化搜尋</a>。</p>`;
        t3 = Date.now();
        const gmapsCount = rows.filter((x) => x.source === "gmaps").length;
        console.log(`[ask] q=${JSON.stringify(q)} parse=${t1 - t0}ms geo=${t2 - t1}ms query=${t3 - t2}ms total=${t3 - t0}ms grain=shop rows=${rows.length} gmaps=${gmapsCount}`);
      }

      const lateHtml = /* html */ `
        <style>#loading{display:none!important}</style>
        ${intentBlockHtml(intent, geo)}
        ${resultsHtml}
        <div class="timings">
          <small>耗時：<code>parseIntent ${t1 - t0}ms</code> · <code>geocode ${t2 - t1}ms${geo ? "" : intent.near_landmark ? " (miss)" : " (skipped)"}</code> · <code>D1 query ${t3 - t2}ms</code> · 總 <code>${t3 - t0}ms</code></small>
        </div>
      `;
      writer.write(encoder.encode(lateHtml));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      writer.write(encoder.encode(/* html */ `
        <style>#loading{display:none!important}</style>
        <p class="empty">⚠️ AI 解析失敗：${escapeHtml(msg)}</p>
        <p><a href="/">改用手動搜尋 →</a></p>
      `));
      console.log(`[ask] q=${JSON.stringify(q)} ERROR ${msg}`);
    } finally {
      writer.write(encoder.encode(layoutFooter()));
      writer.close();
    }
  })();

  return new Response(readable, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-cache",
      "transfer-encoding": "chunked",
    },
  });
}

async function renderHealth(env: Env): Promise<Response> {
  const r = await env.DB.prepare(`SELECT COUNT(*) AS n FROM shops`).first<{ n: number }>();
  return new Response(JSON.stringify({ ok: true, shops: r?.n ?? 0 }), {
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

// ─────────── JSON API (/api/v1) ───────────

class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

const API_CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, OPTIONS",
  "access-control-allow-headers": "Accept, Content-Type",
  "access-control-max-age": "86400",
};

function jsonResponse(body: unknown, status = 200, cacheControl = "public, max-age=60"): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...API_CORS_HEADERS,
      "content-type": "application/json; charset=utf-8",
      "cache-control": cacheControl,
    },
  });
}

function apiErrorResponse(status: number, code: string, message: string): Response {
  return jsonResponse({ error: { code, message } }, status, "no-store");
}

function likePattern(value: string): string {
  return `%${value.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

function optionalParam(url: URL, name: string, maxLength = 200): string | null {
  const value = (url.searchParams.get(name) ?? "").trim();
  if (!value) return null;
  if (value.length > maxLength) {
    throw new ApiError(400, "invalid_parameter", `${name} must be at most ${maxLength} characters.`);
  }
  return value;
}

function integerParam(
  url: URL,
  name: string,
  defaultValue: number,
  min: number,
  max: number,
): number {
  const raw = url.searchParams.get(name);
  if (raw === null || raw.trim() === "") return defaultValue;
  if (!/^-?\d+$/.test(raw.trim())) {
    throw new ApiError(400, "invalid_parameter", `${name} must be an integer.`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new ApiError(400, "invalid_parameter", `${name} must be between ${min} and ${max}.`);
  }
  return value;
}

function paginationParams(url: URL): { limit: number; offset: number } {
  return {
    limit: integerParam(url, "limit", 50, 1, 200),
    offset: integerParam(url, "offset", 0, 0, 100_000),
  };
}

function priceParam(url: URL, name: string): number | null {
  const raw = url.searchParams.get(name);
  if (raw === null || raw.trim() === "") return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || value > 1_000_000) {
    throw new ApiError(400, "invalid_parameter", `${name} must be a number between 0 and 1000000.`);
  }
  return value;
}

function enumParam<T extends string>(
  url: URL,
  name: string,
  allowed: readonly T[],
  defaultValue: T | null,
): T | null {
  const value = optionalParam(url, name, 50);
  if (value === null) return defaultValue;
  if (!(allowed as readonly string[]).includes(value)) {
    throw new ApiError(
      400,
      "invalid_parameter",
      `${name} must be one of: ${allowed.join(", ")}.`,
    );
  }
  return value as T;
}

function paginationBody(limit: number, offset: number, total: number) {
  return {
    limit,
    offset,
    total,
    has_more: offset + limit < total,
  };
}

function parseJsonValue(value: string | null): unknown {
  if (!value) return null;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

function parseStringArray(value: string | null): string[] {
  const parsed = parseJsonValue(value);
  return Array.isArray(parsed)
    ? parsed.filter((item): item is string => typeof item === "string")
    : [];
}

function absoluteDinbendonUrl(value: string | null): string | null {
  if (!value) return null;
  if (/^https?:\/\//i.test(value)) return value;
  return `https://dinbendon.net${value.startsWith("/") ? "" : "/"}${value}`;
}

function serializeShopSummary(row: ShopRow) {
  return {
    id: row.id,
    name: row.name,
    source: row.source,
    address: row.address,
    tel_no: row.tel_no,
    owner_name: row.owner_name,
    last_modified_date: row.last_modified_date,
    lat: row.lat ?? null,
    lng: row.lng ?? null,
    image_count: row.img_count,
    rating: row.rating,
    rating_count: row.rating_count,
    types: parseStringArray(row.gmaps_types_json),
    ...(row.dist_km === undefined ? {} : { distance_km: row.dist_km }),
    url: `/shop/${row.id}`,
  };
}

function serializeProductRow(row: ProductRow) {
  return {
    product_id: row.product_id,
    product_api_id: row.product_api_id,
    name: row.product,
    category: row.category,
    variation: row.variation_id === null
      ? null
      : {
          id: row.variation_id,
          api_id: row.variation_api_id,
          name: row.variation_name,
          price: row.price,
        },
    price: row.price,
    image_url: absoluteDinbendonUrl(row.image_url),
    image_thumbnail_url: absoluteDinbendonUrl(row.image_thumbnail_url),
    shop: {
      id: row.shop_id,
      name: row.shop_name,
      address: row.address,
      tel_no: row.tel_no,
      lat: row.lat ?? null,
      lng: row.lng ?? null,
      url: `/shop/${row.shop_id}`,
    },
    ...(row.dist_km === undefined ? {} : { distance_km: row.dist_km }),
  };
}

async function apiListShops(env: Env, url: URL): Promise<Response> {
  const q = optionalParam(url, "q");
  const area = optionalParam(url, "area");
  const serviceType = optionalParam(url, "service_type");
  const source = enumParam(url, "source", ["dinbendon", "gmaps"] as const, null);
  const { limit, offset } = paginationParams(url);

  const filters: string[] = [];
  const bindings: unknown[] = [];
  if (q) {
    bindings.push(likePattern(q));
    const i = bindings.length;
    filters.push(`(s.name LIKE ?${i} ESCAPE '\\' OR s.address LIKE ?${i} ESCAPE '\\')`);
  }
  if (area) {
    bindings.push(area);
    filters.push(
      `EXISTS (SELECT 1 FROM shop_sent_areas a WHERE a.shop_id = s.id AND a.area = ?${bindings.length})`,
    );
  }
  if (serviceType) {
    bindings.push(serviceType);
    filters.push(
      `EXISTS (SELECT 1 FROM shop_service_types t WHERE t.shop_id = s.id AND t.service_type = ?${bindings.length})`,
    );
  }
  if (source) {
    bindings.push(source);
    filters.push(`s.source = ?${bindings.length}`);
  }
  const where = filters.length ? `WHERE ${filters.join(" AND ")}` : "";

  const count = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM shops s ${where}`,
  ).bind(...bindings).first<{ n: number }>();
  const total = count?.n ?? 0;

  const result = await env.DB.prepare(
    `SELECT s.id, s.name, s.address, s.tel_no, s.owner_name, s.last_modified_date,
            s.lat, s.lng, s.source, s.rating, s.rating_count, s.gmaps_types_json,
            COALESCE((SELECT COUNT(*) FROM products p JOIN categories c ON c.id = p.category_id
                      WHERE c.shop_id = s.id AND p.image_url IS NOT NULL), 0) AS img_count
     FROM shops s
     ${where}
     ORDER BY s.last_modified_date DESC NULLS LAST, s.id DESC
     LIMIT ?${bindings.length + 1} OFFSET ?${bindings.length + 2}`,
  ).bind(...bindings, limit, offset).all<ShopRow>();

  return jsonResponse({
    data: (result.results ?? []).map(serializeShopSummary),
    pagination: paginationBody(limit, offset, total),
  });
}

async function apiGetShop(env: Env, id: number): Promise<Response> {
  type ShopDetailRow = {
    id: number;
    source: string;
    external_id: string | null;
    name: string;
    description: string | null;
    url: string | null;
    tel_no: string | null;
    fax_no: string | null;
    address: string | null;
    lat: number | null;
    lng: number | null;
    last_modified_date: string | null;
    owner_name: string | null;
    notice: string | null;
    public_notice: string | null;
    rating: number | null;
    rating_count: number | null;
    price_level: number | null;
    opening_hours_json: string | null;
    gmaps_types_json: string | null;
  };
  const shop = await env.DB.prepare(
    `SELECT id, source, external_id, name, description, url, tel_no, fax_no,
            address, lat, lng, last_modified_date, owner_name, notice,
            public_notice, rating, rating_count, price_level,
            opening_hours_json, gmaps_types_json
     FROM shops WHERE id = ?1`,
  ).bind(id).first<ShopDetailRow>();
  if (!shop) {
    throw new ApiError(404, "shop_not_found", `Shop ${id} was not found.`);
  }

  type AreaRow = { area: string };
  type ServiceTypeRow = { service_type: string };
  type CategoryRow = {
    id: number;
    name: string | null;
    position: number;
    defined: number | null;
  };
  type ProductDetailRow = {
    id: number;
    api_id: number | null;
    category_id: number;
    name: string | null;
    position: number;
    image_url: string | null;
    image_thumbnail_url: string | null;
  };
  type VariationRow = {
    id: number;
    api_id: number | null;
    product_id: number;
    name: string | null;
    price: number | null;
    position: number;
  };

  const [areas, serviceTypes, categories, products, variations] = await Promise.all([
    env.DB.prepare(
      "SELECT area FROM shop_sent_areas WHERE shop_id = ?1 ORDER BY LENGTH(area) DESC, area",
    ).bind(id).all<AreaRow>(),
    env.DB.prepare(
      "SELECT service_type FROM shop_service_types WHERE shop_id = ?1 ORDER BY service_type",
    ).bind(id).all<ServiceTypeRow>(),
    env.DB.prepare(
      "SELECT id, name, position, defined FROM categories WHERE shop_id = ?1 ORDER BY position",
    ).bind(id).all<CategoryRow>(),
    env.DB.prepare(
      `SELECT p.id, p.api_id, p.category_id, p.name, p.position,
              p.image_url, p.image_thumbnail_url
       FROM products p JOIN categories c ON c.id = p.category_id
       WHERE c.shop_id = ?1 ORDER BY c.position, p.position`,
    ).bind(id).all<ProductDetailRow>(),
    env.DB.prepare(
      `SELECT v.id, v.api_id, v.product_id, v.name, v.price, v.position
       FROM variations v
       JOIN products p ON p.id = v.product_id
       JOIN categories c ON c.id = p.category_id
       WHERE c.shop_id = ?1 ORDER BY v.product_id, v.position`,
    ).bind(id).all<VariationRow>(),
  ]);

  const variationsByProduct = new Map<number, VariationRow[]>();
  for (const variation of variations.results ?? []) {
    const rows = variationsByProduct.get(variation.product_id) ?? [];
    rows.push(variation);
    variationsByProduct.set(variation.product_id, rows);
  }
  const productsByCategory = new Map<number, ProductDetailRow[]>();
  for (const product of products.results ?? []) {
    const rows = productsByCategory.get(product.category_id) ?? [];
    rows.push(product);
    productsByCategory.set(product.category_id, rows);
  }

  return jsonResponse({
    data: {
      id: shop.id,
      source: shop.source,
      external_id: shop.external_id,
      name: shop.name,
      description: shop.description,
      url: shop.url,
      tel_no: shop.tel_no,
      fax_no: shop.fax_no,
      address: shop.address,
      lat: shop.lat,
      lng: shop.lng,
      last_modified_date: shop.last_modified_date,
      owner_name: shop.owner_name,
      notice: shop.notice,
      public_notice: shop.public_notice,
      rating: shop.rating,
      rating_count: shop.rating_count,
      price_level: shop.price_level,
      opening_hours: parseJsonValue(shop.opening_hours_json),
      types: parseStringArray(shop.gmaps_types_json),
      delivery_areas: (areas.results ?? []).map((row) => row.area),
      service_types: (serviceTypes.results ?? []).map((row) => row.service_type),
      categories: (categories.results ?? []).map((category) => ({
        id: category.id,
        name: category.defined === 0 ? null : category.name,
        position: category.position,
        products: (productsByCategory.get(category.id) ?? []).map((product) => ({
          id: product.id,
          api_id: product.api_id,
          name: product.name,
          position: product.position,
          image_url: absoluteDinbendonUrl(product.image_url),
          image_thumbnail_url: absoluteDinbendonUrl(product.image_thumbnail_url),
          variations: (variationsByProduct.get(product.id) ?? []).map((variation) => ({
            id: variation.id,
            api_id: variation.api_id,
            name: variation.name,
            price: variation.price,
            position: variation.position,
          })),
        })),
      })),
      html_url: `/shop/${shop.id}`,
      official_url: shop.source === "dinbendon"
        ? `https://dinbendon.net/do/idine?shop=${shop.id}`
        : null,
    },
  });
}

async function apiListProducts(env: Env, url: URL): Promise<Response> {
  const keywordText = optionalParam(url, "keywords", 500) ?? optionalParam(url, "q", 500);
  const keywords = keywordText
    ? [...new Set(keywordText.split(/[,，]/).map((value) => value.trim()).filter(Boolean))]
    : [];
  if (keywords.length > 5 || keywords.some((keyword) => keyword.length > 100)) {
    throw new ApiError(
      400,
      "invalid_parameter",
      "keywords accepts at most 5 comma-separated values, each at most 100 characters.",
    );
  }

  const area = optionalParam(url, "area");
  const serviceType = optionalParam(url, "service_type");
  const minPrice = priceParam(url, "min_price");
  const maxPrice = priceParam(url, "max_price");
  if (minPrice !== null && maxPrice !== null && minPrice > maxPrice) {
    throw new ApiError(400, "invalid_parameter", "min_price must not exceed max_price.");
  }
  const sort = enumParam(
    url,
    "sort",
    ["price_asc", "price_desc", "newest", "relevance"] as const,
    "relevance",
  )!;
  const { limit, offset } = paginationParams(url);

  const filters: string[] = [];
  const bindings: unknown[] = [];
  if (keywords.length) {
    const clauses = keywords.map((keyword) => {
      bindings.push(likePattern(keyword));
      return `p.name LIKE ?${bindings.length} ESCAPE '\\'`;
    });
    filters.push(`(${clauses.join(" OR ")})`);
  }
  if (area) {
    bindings.push(area);
    filters.push(
      `EXISTS (SELECT 1 FROM shop_sent_areas a WHERE a.shop_id = s.id AND a.area = ?${bindings.length})`,
    );
  }
  if (serviceType) {
    bindings.push(serviceType);
    filters.push(
      `EXISTS (SELECT 1 FROM shop_service_types t WHERE t.shop_id = s.id AND t.service_type = ?${bindings.length})`,
    );
  }
  if (minPrice !== null) {
    bindings.push(minPrice);
    filters.push(`v.price >= ?${bindings.length}`);
  }
  if (maxPrice !== null) {
    bindings.push(maxPrice);
    filters.push(`v.price <= ?${bindings.length}`);
  }
  const where = filters.length ? `WHERE ${filters.join(" AND ")}` : "";
  const from = `
    FROM products p
    JOIN categories c ON c.id = p.category_id
    JOIN shops s ON s.id = c.shop_id
    LEFT JOIN variations v ON v.product_id = p.id
  `;

  const count = await env.DB.prepare(
    `SELECT COUNT(*) AS n ${from} ${where}`,
  ).bind(...bindings).first<{ n: number }>();
  const total = count?.n ?? 0;

  const orderBy = sort === "price_asc"
    ? "(v.price IS NULL), v.price ASC, s.id ASC, p.id ASC, v.position ASC"
    : sort === "price_desc"
    ? "(v.price IS NULL), v.price DESC, s.id ASC, p.id ASC, v.position ASC"
    : "s.last_modified_date DESC NULLS LAST, s.id DESC, c.position ASC, p.position ASC, v.position ASC";

  const result = await env.DB.prepare(
    `SELECT p.id AS product_id, p.api_id AS product_api_id,
            v.id AS variation_id, v.api_id AS variation_api_id, v.name AS variation_name,
            s.id AS shop_id, s.name AS shop_name, s.address, s.tel_no,
            c.name AS category, p.name AS product, p.image_url,
            p.image_thumbnail_url, v.price, s.lat, s.lng
     ${from}
     ${where}
     ORDER BY ${orderBy}
     LIMIT ?${bindings.length + 1} OFFSET ?${bindings.length + 2}`,
  ).bind(...bindings, limit, offset).all<ProductRow>();

  return jsonResponse({
    data: (result.results ?? []).map(serializeProductRow),
    pagination: paginationBody(limit, offset, total),
  });
}

async function apiAsk(env: Env, url: URL): Promise<Response> {
  const q = optionalParam(url, "q", 500);
  if (!q) {
    throw new ApiError(400, "missing_parameter", "q is required.");
  }

  const startedAt = Date.now();
  let intent: ParsedIntent;
  try {
    intent = await parseIntent(env, q);
  } catch {
    throw new ApiError(
      502,
      "ai_parse_failed",
      "The natural-language query could not be parsed. Try rephrasing it or use the structured endpoints.",
    );
  }
  const parsedAt = Date.now();

  let geo: Geocode | null = null;
  let near: Near | null = null;
  if (intent.near_landmark) {
    geo = await geocode(env, intent.near_landmark);
    if (geo) {
      near = { lat: geo.lat, lng: geo.lng, radiusKm: PROXIMITY_RADIUS_KM };
    }
  }
  const geocodedAt = Date.now();

  const warnings: string[] = [];
  if (intent.near_landmark && !geo) {
    warnings.push(`Landmark "${intent.near_landmark}" could not be geocoded; proximity filtering was skipped.`);
  }

  let results: unknown[];
  let nearbyGmapsShops: unknown[] | undefined;
  if (intent.result_grain === "product") {
    const rows = await runProductSearch(env.DB, intent, near);
    results = rows.map(serializeProductRow);
    if (near) {
      const rawTokens = q.split(/[\s,]+/).filter((token) => /^[A-Za-z]{3,}$/.test(token));
      const gmapsRows = await runShopSearch(env.DB, intent, near, {
        sourceFilter: "gmaps",
        limitOverride: 10,
        extraKeywords: rawTokens,
      });
      nearbyGmapsShops = gmapsRows.map(serializeShopSummary);
    }
  } else {
    const rows = await runShopSearch(env.DB, intent, near);
    results = rows.map(serializeShopSummary);
  }
  const queriedAt = Date.now();

  return jsonResponse(
    {
      data: {
        query: q,
        intent,
        landmark: geo
          ? {
              query: intent.near_landmark,
              display_name: geo.display_name,
              lat: geo.lat,
              lng: geo.lng,
              radius_km: PROXIMITY_RADIUS_KM,
            }
          : null,
        result_grain: intent.result_grain,
        results,
        ...(nearbyGmapsShops === undefined
          ? {}
          : { nearby_gmaps_shops: nearbyGmapsShops }),
        warnings,
        timings_ms: {
          parse_intent: parsedAt - startedAt,
          geocode: geocodedAt - parsedAt,
          query: queriedAt - geocodedAt,
          total: queriedAt - startedAt,
        },
      },
    },
    200,
    "no-store",
  );
}

async function handleApi(req: Request, env: Env, url: URL): Promise<Response> {
  try {
    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: API_CORS_HEADERS });
    }
    if (req.method !== "GET") {
      return new Response(
        JSON.stringify({
          error: { code: "method_not_allowed", message: "Only GET and OPTIONS are supported." },
        }),
        {
          status: 405,
          headers: {
            ...API_CORS_HEADERS,
            "allow": "GET, OPTIONS",
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
          },
        },
      );
    }

    const path = url.pathname.replace(/\/+$/, "") || "/";
    if (path === "/api/v1/shops") return await apiListShops(env, url);
    const shopMatch = path.match(/^\/api\/v1\/shops\/(\d+)$/);
    if (shopMatch) return await apiGetShop(env, Number(shopMatch[1]));
    if (path === "/api/v1/products") return await apiListProducts(env, url);
    if (path === "/api/v1/ask") return await apiAsk(env, url);
    if (path === "/api/v1/healthz") {
      const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM shops")
        .first<{ n: number }>();
      return jsonResponse({ ok: true, shops: row?.n ?? 0 }, 200, "no-store");
    }
    throw new ApiError(404, "not_found", "API route not found.");
  } catch (err) {
    if (err instanceof ApiError) {
      return apiErrorResponse(err.status, err.code, err.message);
    }
    console.error("[api] unhandled error", err);
    return apiErrorResponse(500, "internal_error", "Internal server error.");
  }
}

function notFound(): Response {
  return new Response(layout("404", `<p>Not found.</p><p><a href="/">← 回首頁</a></p>`), {
    status: 404,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

// ─────────── helpers ───────────

function html(s: string): Response {
  return new Response(s, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=60",
    },
  });
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}

function escapeAttr(s: string): string {
  return escapeHtml(s);
}

function escapeMultiline(s: string): string {
  return escapeHtml(s).replace(/\r?\n/g, "<br>");
}

function formatPrice(p: number | null): string {
  if (p == null) return "";
  return `<span class="price">$${p}</span>`;
}

function layout(title: string, body: string): string {
  return layoutHead(title) + body + layoutFooter();
}

function layoutHead(title: string): string {
  return /* html */ `<!doctype html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)} — ${SITE_TITLE}</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body { font: 15px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans TC", system-ui, sans-serif; margin: 0; padding: 0; }
  main { max-width: 880px; margin: 0 auto; padding: 1rem 1.2rem 4rem; }
  h1, h2, h3 { line-height: 1.25; margin: .8em 0 .4em; }
  h1 { font-size: 1.6rem; }
  h2 { font-size: 1.2rem; }
  h3 { font-size: 1.05rem; border-bottom: 1px solid color-mix(in srgb, currentColor 12%, transparent); padding-bottom: .25em; }
  a { color: #0a66c2; text-decoration: none; }
  a:hover { text-decoration: underline; }
  header.brand { padding: .9rem 1.2rem; border-bottom: 1px solid color-mix(in srgb, currentColor 10%, transparent); }
  header.brand a { color: inherit; font-weight: 600; }
  header.brand small { color: #666; margin-left: .6em; font-weight: normal; }
  form.search { display: flex; gap: .5rem; flex-wrap: wrap; margin-bottom: 1rem; }
  form.search input { flex: 1 1 14rem; padding: .55rem .7rem; border: 1px solid #ccc; border-radius: 6px; font-size: 1rem; }
  form.search input[name="area"] { flex: 0 1 14rem; }
  form.search button { padding: .55rem 1rem; border: 0; border-radius: 6px; background: #0a66c2; color: white; font-size: 1rem; cursor: pointer; }
  form.ask-on-home { background: linear-gradient(135deg, #eef5ff, #f3eeff); border: 1px solid #d6e2f5; border-radius: 10px; padding: 1rem 1.1rem; margin-bottom: 1rem; }
  form.ask-on-home label { font-weight: 600; display: block; margin-bottom: .5rem; }
  form.ask-on-home .ask-row { display: flex; gap: .5rem; }
  form.ask-on-home input { flex: 1; padding: .55rem .7rem; border: 1px solid #c8d6ed; border-radius: 6px; font-size: 1rem; background: white; }
  form.ask-on-home button { padding: .55rem 1.1rem; border: 0; border-radius: 6px; background: #6a3aff; color: white; font-size: 1rem; cursor: pointer; }
  form.ask-on-home .hint { color: #666; font-size: .85em; margin: .5rem 0 .25rem; }
  form.ask-on-home .examples { list-style: none; padding: 0; margin: .35rem 0 0; display: flex; flex-wrap: wrap; gap: .35rem; }
  form.ask-on-home .examples li { margin: 0; }
  form.ask-on-home .examples a { display: inline-block; background: rgba(255,255,255,.7); color: #4a2ab8; border: 1px solid #d5cbf7; padding: .15em .55em; border-radius: 999px; font-size: .82em; text-decoration: none; }
  form.ask-on-home .examples a:hover { background: white; border-color: #6a3aff; }
  form.ask-page { display: flex; gap: .5rem; margin-bottom: 1rem; }
  form.ask-page input { flex: 1; padding: .55rem .7rem; border: 1px solid #c8d6ed; border-radius: 6px; font-size: 1rem; }
  form.ask-page button { padding: .55rem 1.1rem; border: 0; border-radius: 6px; background: #6a3aff; color: white; font-size: 1rem; cursor: pointer; }
  .intent { background: #fafbfd; border: 1px solid #e6e9ef; border-radius: 8px; padding: .65rem .85rem; margin: .6rem 0 1rem; }
  .intent .label { color: #6a3aff; font-weight: 600; margin-right: .3em; }
  .intent .chips { margin-top: .35rem; display: flex; flex-wrap: wrap; gap: .35rem; }
  .intent .chip { background: #ece5ff; color: #4a2ab8; padding: .12em .55em; border-radius: 4px; font-size: .82em; }
  .intent .geo { color: #666; font-size: .82em; margin-top: .35rem; }
  .intent .geo-miss { color: #b56500; }
  .badge.dist { background: #e6f4ec; color: #1f7a3a; }
  .badge.src-gmaps { background: #e8efff; color: #2a4bbf; }
  .badge.rating { background: #fff7d1; color: #8a6500; }
  .dist-inline { color: #1f7a3a; font-weight: 600; }
  h3.gmaps-heading { margin-top: 1.6rem; font-size: 1.02em; color: #2a4bbf; }
  h3.gmaps-heading small { color: #6a7282; font-weight: normal; font-size: .9em; }
  ul.results.gmaps-list { margin-top: .35rem; }
  .searching { display: flex; align-items: center; gap: .6rem; padding: .8rem 1rem; background: #fafbfd; border: 1px solid #e6e9ef; border-radius: 8px; margin: .6rem 0 1rem; color: #555; }
  .searching .status { color: #888; font-size: .9em; }
  .spinner { display: inline-block; width: 14px; height: 14px; border: 2px solid #d6d9e0; border-top-color: #6a3aff; border-radius: 50%; animation: spin .8s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
  .timings { margin-top: 1.5rem; padding-top: .8rem; border-top: 1px dashed color-mix(in srgb, currentColor 15%, transparent); color: #888; font-size: .8em; }
  .timings code { background: color-mix(in srgb, currentColor 6%, transparent); padding: 0 .35em; border-radius: 3px; }
  @media (prefers-color-scheme: dark) {
    .intent .geo { color: #aab2c0; }
    .intent .geo-miss { color: #f3c463; }
    .badge.dist { background: #1f3a2a; color: #7ad58e; }
    .badge.src-gmaps { background: #1f2a4a; color: #9bb4ff; }
    .badge.rating { background: #4a3a14; color: #f3d063; }
    .dist-inline { color: #7ad58e; }
    h3.gmaps-heading { color: #9bb4ff; }
    h3.gmaps-heading small { color: #8a93a6; }
    .searching { background: #181c25; border-color: #2a2c33; color: #b9bfca; }
    .spinner { border-color: #2a2c33; border-top-color: #c6b6ff; }
    .timings { color: #8a93a6; }
  }
  ul.results.products li.product { display: grid; grid-template-columns: 56px 1fr auto; gap: .7rem; align-items: center; padding: .6rem 0; border-bottom: 1px solid color-mix(in srgb, currentColor 8%, transparent); }
  ul.results.products .thumb { width: 56px; height: 56px; object-fit: cover; border-radius: 6px; background: #eee; }
  ul.results.products .thumb-empty { display: inline-block; background: #f0f0f4; }
  ul.results.products .pname { font-weight: 600; }
  ul.results.products .pmeta { color: #555; font-size: .9em; margin-top: .15em; }
  ul.results.products .paddr { color: #888; font-size: .82em; }
  ul.results.products .pprice { font-weight: 700; color: #0a66c2; font-variant-numeric: tabular-nums; white-space: nowrap; }
  @media (prefers-color-scheme: dark) {
    form.ask-on-home { background: linear-gradient(135deg, #1a2235, #251c3a); border-color: #2e3346; }
    form.ask-on-home input { background: #0c0d11; color: inherit; border-color: #2e3346; }
    form.ask-on-home .hint { color: #aab2c0; }
    form.ask-on-home .examples a { background: rgba(15,16,24,.6); color: #c6b6ff; border-color: #3a2e63; }
    form.ask-on-home .examples a:hover { background: #1a1b25; border-color: #6a3aff; }
    .intent { background: #181c25; border-color: #2a2c33; }
    .intent .chip { background: #2d2552; color: #c6b6ff; }
    .intent .label { color: #c6b6ff; }
    ul.results.products .thumb-empty { background: #20242d; }
    ul.results.products .pmeta { color: #b0b7c5; }
    ul.results.products .paddr { color: #8a93a6; }
    ul.results.products .pprice { color: #7eb6ff; }
  }
  .meta { color: #666; font-size: .92em; }
  .empty { color: #888; padding: 2em 0; text-align: center; }
  ul.results { list-style: none; padding: 0; margin: 0; }
  ul.results li { padding: .7rem 0; border-bottom: 1px solid color-mix(in srgb, currentColor 8%, transparent); }
  ul.results li .name { font-size: 1.05rem; font-weight: 600; }
  ul.results li .addr { color: #555; font-size: .92em; }
  ul.results li .meta { font-size: .85em; }
  .badge { display: inline-block; background: #fff2cf; color: #a36b00; border-radius: 999px; padding: 0 .55em; font-size: .75em; margin-left: .3em; vertical-align: 1px; }
  @media (prefers-color-scheme: dark) {
    body { background: #15171c; color: #e7e9ee; }
    a { color: #7eb6ff; }
    form.search input { background: #0c0d11; color: inherit; border-color: #2a2c33; }
    .badge { background: #4a3b14; color: #f3c463; }
    header.brand { border-bottom-color: #2a2c33; }
    ul.results li { border-bottom-color: #2a2c33; }
  }
  .shop-head { margin-bottom: 1.2rem; }
  .subtitle { color: #555; margin-top: 0; }
  dl.facts { display: grid; grid-template-columns: max-content 1fr; gap: .25rem 1rem; margin: .6rem 0 0; }
  dl.facts dt { color: #666; font-size: .9em; padding-top: .15em; }
  dl.facts dd { margin: 0; }
  .tag { display: inline-block; background: #eef3fa; color: #244c7a; padding: .12em .55em; border-radius: 4px; font-size: .85em; margin: 0 .15em .15em 0; }
  @media (prefers-color-scheme: dark) {
    .tag { background: #1f2b3d; color: #9ec4ff; }
    .subtitle, dl.facts dt { color: #aab2c0; }
  }
  .notice { white-space: pre-wrap; font-size: .92em; color: #555; }
  @media (prefers-color-scheme: dark) { .notice { color: #b9bfca; } }
  .image-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: .5rem; }
  .image-grid img { width: 100%; height: 140px; object-fit: cover; border-radius: 8px; background: #eee; }
  section.cat { margin-top: 1.2rem; }
  ul.items { list-style: none; padding: 0; margin: 0; }
  ul.items li { display: grid; grid-template-columns: 48px 1fr auto; gap: .6rem; align-items: center; padding: .4rem 0; border-bottom: 1px solid color-mix(in srgb, currentColor 7%, transparent); }
  ul.items li:has(:not(.thumb)) { grid-template-columns: 48px 1fr auto; }
  ul.items li:not(:has(.thumb)) { grid-template-columns: 1fr auto; }
  ul.items .thumb { width: 48px; height: 48px; object-fit: cover; border-radius: 4px; }
  ul.items .pname { font-size: .95em; }
  ul.items .prices { text-align: right; font-variant-numeric: tabular-nums; color: #444; }
  ul.items .var { display: inline-block; margin-left: .6em; font-size: .9em; }
  .price { font-weight: 600; color: #0a66c2; }
  @media (prefers-color-scheme: dark) {
    ul.items .prices { color: #c4c8d2; }
    .price { color: #7eb6ff; }
  }
  footer { padding: 1.5rem 1.2rem 2.5rem; text-align: center; color: #888; font-size: .85em; }
  .back { font-size: .9em; color: #666; }
</style>
</head>
<body>
<header class="brand"><a href="/">${escapeHtml(SITE_TITLE)}</a><small>dinbendon.net 公開資料瀏覽</small></header>
<main>`;
}

function layoutFooter(): string {
  return /* html */ `</main>
<footer>data 來源於 dinbendon.net · <a href="${SOURCE_URL}">source</a></footer>
</body>
</html>`;
}
