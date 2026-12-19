import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  normalizeBeyondRecord,
  sortUgcRecords,
  mergeUgcRecords,
  readUgcRecords,
  writeUgcRecords,
  fetchBeyondGachaPool,
  checkUgcAccount
} from "./beyondGacha.js";

function makeRecord(id, time, extra = {}) {
  return {
    id: String(id),
    region: "cn_gf01",
    uid: "222684130",
    schedule_id: "66",
    item_type: "装扮形录",
    item_id: "275384",
    item_name: `物品${id}`,
    rank_type: "4",
    is_up: "0",
    time,
    op_gacha_type: "1000",
    ...extra
  };
}

test("normalizeBeyondRecord 保留千星字段并过滤无效记录", () => {
  let rec = normalizeBeyondRecord(makeRecord("1797423000000122430", "2026-12-16 20:34:21"), "1000", "222684130");
  assert.equal(rec.id, "1797423000000122430");
  assert.equal(rec.item_name, "物品1797423000000122430");
  assert.equal(rec.op_gacha_type, "1000");
  assert.equal(rec.time, "2026-12-16 20:34:21");

  assert.equal(normalizeBeyondRecord(makeRecord("1", "2026-12-16 20:34:21", { uid: "100" }), "1000", "222684130"), null);
  assert.equal(normalizeBeyondRecord(makeRecord("1", "2026/12/16"), "1000", "222684130"), null);
  assert.equal(normalizeBeyondRecord({ ...makeRecord("1", "2026-12-16 20:34:21"), item_id: "" }, "1000", "222684130"), null);
});

test("mergeUgcRecords 按 id 去重并保持时间/id 倒序，新记录优先", () => {
  let old = [
    makeRecord("100", "2026-01-01 10:00:00", { item_name: "旧" }),
    makeRecord("99", "2025-12-31 10:00:00")
  ];
  let fresh = [
    makeRecord("101", "2026-01-02 10:00:00"),
    makeRecord("100", "2026-01-01 10:00:00", { item_name: "新" })
  ];
  let merged = mergeUgcRecords(old, fresh);
  assert.deepEqual(merged.map((r) => r.id), [ "101", "100", "99" ]);
  assert.equal(merged.find((r) => r.id === "100").item_name, "新");
  assert.equal(sortUgcRecords(merged)[0].id, "101");
});

test("千星记录本地文件读写往返", () => {
  let dir = fs.mkdtempSync(path.join(os.tmpdir(), "waste-ugc-"));
  try {
    let list = [
      makeRecord("1001", "2026-01-02 10:00:00"),
      makeRecord("1000", "2026-01-01 10:00:00")
    ];
    writeUgcRecords(dir, "1000", list);
    let loaded = readUgcRecords(dir, "1000");
    assert.deepEqual(loaded, list);
    assert.deepEqual(readUgcRecords(dir, "2000"), []);
    fs.writeFileSync(path.join(dir, "2000.json"), "{broken");
    assert.deepEqual(readUgcRecords(dir, "2000"), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("fetchBeyondGachaPool 翻页、请求路径与已知 id 停止", async () => {
  let originalFetch = globalThis.fetch;
  let calls = [];
  let pageData = {
    "1": [ 10, 9, 8, 7, 6 ].map((id) => makeRecord(id, `2026-01-${String(id).padStart(2, "0")} 10:00:00`)),
    "2": [ 5, 4 ].map((id) => makeRecord(id, `2026-01-0${id} 10:00:00`))
  };
  globalThis.fetch = async (url) => {
    let u = new URL(url);
    let page = u.searchParams.get("page");
    calls.push({ page, type: u.searchParams.get("init_type"), size: u.searchParams.get("size"), path: u.pathname });
    let list = pageData[page] || [];
    if (page === "2" && list.length) {
      list = list.map((r) => ({ ...r, op_gacha_type: "20011" }));
    }
    return { ok: true, json: async () => ({ retcode: 0, data: { list } }) };
  };
  try {
    let res = await fetchBeyondGachaPool("2000", "test-authkey", "cn_gf01", "222684130");
    assert.equal(res.ok, true);
    assert.equal(res.list.length, 7);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].path, "/gacha_info/api/getBeyondGachaLog");
    assert.equal(calls[0].type, "2000");
    assert.equal(calls[0].size, "5");
    assert.equal(res.list.find((r) => r.id === "5").op_gacha_type, "20011");

    calls = [];
    let inc = await fetchBeyondGachaPool("1000", "test-authkey", "cn_gf01", "222684130", { knownIds: new Set([ "8", "7", "6" ]) });
    assert.equal(inc.ok, true);
    assert.deepEqual(inc.list.map((r) => r.id), [ "10", "9" ]);
    assert.equal(calls.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("checkUgcAccount 本地已有千星记录时直接判定存在且不请求接口", async () => {
  let dir = fs.mkdtempSync(path.join(os.tmpdir(), "waste-ugc-"));
  let originalFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => {
    called = true;
    throw new Error("should not fetch");
  };
  try {
    writeUgcRecords(dir, "2000", [ makeRecord("2001", "2026-01-01 10:00:00", { op_gacha_type: "20021" }) ]);
    let res = await checkUgcAccount(dir, "test", "cn_gf01", "222684130");
    assert.equal(res.exists, true);
    assert.equal(res.source, "local");
    assert.equal(res.localCounts["2000"], 1);
    assert.equal(called, false);
  } finally {
    globalThis.fetch = originalFetch;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
