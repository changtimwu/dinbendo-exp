import assert from "node:assert/strict";
import test from "node:test";

import worker from "../.test-dist/index.js";

const shopRow = {
  id: 201304,
  name: "炒飯超人",
  address: "台北市中正區範例路 1 號",
  tel_no: "02-1234-5678",
  owner_name: "範例老闆",
  last_modified_date: "2026-12-01",
  lat: 25.026,
  lng: 121.522,
  source: "dinbendon",
  rating: null,
  rating_count: null,
  gmaps_types_json: null,
  img_count: 2,
};

const productRow = {
  product_id: 10,
  product_api_id: 1000,
  variation_id: 20,
  variation_api_id: 2000,
  variation_name: "大份",
  shop_id: 201304,
  shop_name: "炒飯超人",
  address: "台北市中正區範例路 1 號",
  tel_no: "02-1234-5678",
  category: "主餐",
  product: "蝦仁炒飯",
  image_url: "/images/fried-rice.jpg",
  image_thumbnail_url: "/images/fried-rice-thumb.jpg",
  price: 90,
  lat: 25.026,
  lng: 121.522,
};

function makeEnv({ aiResponse } = {}) {
  const calls = [];

  const first = async (sql, bindings) => {
    calls.push({ method: "first", sql, bindings });
    if (sql.includes("FROM geocache")) {
      return { lat: 25.026, lng: 121.522, display_name: "古亭站" };
    }
    if (sql.includes("COUNT(*)")) return { n: 1 };
    if (sql.includes("FROM shops WHERE id")) {
      return {
        id: 201304,
        source: "dinbendon",
        external_id: null,
        name: "炒飯超人",
        description: null,
        url: null,
        tel_no: "02-1234-5678",
        fax_no: null,
        address: "台北市中正區範例路 1 號",
        lat: 25.026,
        lng: 121.522,
        last_modified_date: "2026-12-01",
        owner_name: "範例老闆",
        notice: null,
        public_notice: null,
        rating: null,
        rating_count: null,
        price_level: null,
        opening_hours_json: null,
        gmaps_types_json: null,
      };
    }
    return null;
  };

  const all = async (sql, bindings) => {
    calls.push({ method: "all", sql, bindings });
    const normalized = sql.trim();
    if (normalized.startsWith("SELECT area FROM shop_sent_areas")) {
      return { results: [{ area: "台北市中正區" }] };
    }
    if (normalized.startsWith("SELECT service_type FROM shop_service_types")) {
      return { results: [{ service_type: "中式" }] };
    }
    if (normalized.startsWith("SELECT id, name, position, defined FROM categories")) {
      return { results: [{ id: 1, name: "___UNDEFINED___", position: 0, defined: 0 }] };
    }
    if (sql.includes("SELECT p.id, p.api_id, p.category_id")) {
      return {
        results: [{
          id: 10,
          api_id: 1000,
          category_id: 1,
          name: "蝦仁炒飯",
          position: 0,
          image_url: "/images/fried-rice.jpg",
          image_thumbnail_url: "/images/fried-rice-thumb.jpg",
        }],
      };
    }
    if (normalized.startsWith("SELECT v.id, v.api_id, v.product_id")) {
      return {
        results: [{
          id: 20,
          api_id: 2000,
          product_id: 10,
          name: "大份",
          price: 90,
          position: 0,
        }],
      };
    }
    if (sql.includes("AS product_id")) return { results: [productRow] };
    if (sql.includes("SELECT s.id, s.name")) return { results: [shopRow] };
    return { results: [] };
  };

  const DB = {
    prepare(sql) {
      return {
        bindings: [],
        bind(...bindings) {
          this.bindings = bindings;
          return this;
        },
        first: function () { return first(sql, this.bindings); },
        all: function () { return all(sql, this.bindings); },
        run: async () => ({ success: true }),
      };
    },
  };

  const AI = {
    async run() {
      return {
        response: aiResponse ?? JSON.stringify({
          item_keywords: ["炒飯"],
          area: null,
          near_landmark: "古亭站",
          service_type: null,
          sort_by: "relevance",
          max_price: null,
          result_grain: "product",
          limit: 20,
          rationale: "古亭站附近的炒飯",
        }),
      };
    },
  };

  return { env: { DB, AI }, calls };
}

async function request(path, options, envOptions) {
  const { env, calls } = makeEnv(envOptions);
  const response = await worker.fetch(
    new Request(`https://dinbendon.itsi.xyz${path}`, options),
    env,
  );
  return { response, calls };
}

test("GET /api/v1/shops supports an area-only filter", async () => {
  const { response, calls } = await request(
    "/api/v1/shops?area=%E5%8F%B0%E5%8C%97%E5%B8%82%E5%85%A7%E6%B9%96%E5%8D%80&limit=20&offset=5",
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  const body = await response.json();
  assert.equal(body.data[0].name, "炒飯超人");
  assert.deepEqual(body.pagination, { limit: 20, offset: 5, total: 1, has_more: false });

  const listCall = calls.find((call) => call.method === "all");
  assert.deepEqual(listCall.bindings, ["台北市內湖區", 20, 5]);
  assert.match(listCall.sql, /a\.area = \?1/);
  assert.match(listCall.sql, /LIMIT \?2 OFFSET \?3/);
});

test("GET /api/v1/shops/:id returns a nested menu", async () => {
  const { response } = await request("/api/v1/shops/201304");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.data.delivery_areas, ["台北市中正區"]);
  assert.equal(body.data.categories[0].name, null);
  assert.equal(body.data.categories[0].products[0].name, "蝦仁炒飯");
  assert.equal(
    body.data.categories[0].products[0].image_url,
    "https://dinbendon.net/images/fried-rice.jpg",
  );
  assert.equal(body.data.categories[0].products[0].variations[0].price, 90);
});

test("GET /api/v1/products filters and serializes variations", async () => {
  const { response, calls } = await request(
    "/api/v1/products?keywords=%E7%82%92%E9%A3%AF,%E5%B0%8F%E7%B1%A0%E5%8C%85&max_price=100&sort=price_asc",
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.data[0].name, "蝦仁炒飯");
  assert.equal(body.data[0].variation.name, "大份");
  assert.equal(body.data[0].shop.id, 201304);

  const listCall = calls.find((call) => call.method === "all");
  assert.deepEqual(listCall.bindings, ["%炒飯%", "%小籠包%", 100, 50, 0]);
});

test("GET /api/v1/ask returns intent and product results", async () => {
  const { response } = await request(
    "/api/v1/ask?q=%E5%8F%A4%E4%BA%AD%E7%AB%99%E9%99%84%E8%BF%91%E7%9A%84%E7%82%92%E9%A3%AF",
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.data.intent.near_landmark, "古亭站");
  assert.equal(body.data.landmark.display_name, "古亭站");
  assert.equal(body.data.results[0].name, "蝦仁炒飯");
  assert.equal(body.data.results[0].distance_km, 0);
  assert.equal(body.data.nearby_gmaps_shops[0].id, 201304);
});

test("API validation and method errors are JSON", async () => {
  const invalid = await request("/api/v1/shops?limit=0");
  assert.equal(invalid.response.status, 400);
  assert.equal((await invalid.response.json()).error.code, "invalid_parameter");

  const missingAsk = await request("/api/v1/ask");
  assert.equal(missingAsk.response.status, 400);
  assert.equal((await missingAsk.response.json()).error.code, "missing_parameter");

  const unknown = await request("/api/v1/nope");
  assert.equal(unknown.response.status, 404);
  assert.equal((await unknown.response.json()).error.code, "not_found");

  const options = await request("/api/v1/shops", { method: "OPTIONS" });
  assert.equal(options.response.status, 204);
  assert.equal(options.response.headers.get("access-control-allow-methods"), "GET, OPTIONS");

  const post = await request("/api/v1/shops", { method: "POST" });
  assert.equal(post.response.status, 405);
  assert.equal(post.response.headers.get("allow"), "GET, OPTIONS");
});

test("GET /api/v1/ask maps model parse failures to 502", async () => {
  const { response } = await request(
    "/api/v1/ask?q=test",
    undefined,
    { aiResponse: "not json" },
  );
  assert.equal(response.status, 502);
  assert.equal((await response.json()).error.code, "ai_parse_failed");
});
