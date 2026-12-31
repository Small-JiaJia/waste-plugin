/**
 * 千星奇域（颂愿）抽卡记录工具
 *
 * 米哈游官方接口：/gacha_info/api/getBeyondGachaLog
 * - 卡池：1000 千星奇域·常驻颂愿、2000 千星奇域·活动颂愿
 * - 每页最多 5 条，频率限制较严（-110 visit too frequently）
 * - 记录字段：id/region/uid/schedule_id/item_type/item_id/item_name/rank_type/is_up/time/op_gacha_type
 *
 * 提瓦特小助手的 UIGF 导入只接受 v2.x 的常规祈愿列表，无法携带千星记录，
 * 因此千星记录只保存在本地（1000.json / 2000.json），不参与小助手上传。
 */
import fs from "node:fs";
import { writeRecordPools } from './recordFiles.js';

export const UGC_POOLS = [
  { type: "1000", typeName: "常驻颂愿" },
  { type: "2000", typeName: "活动颂愿" }
];

const PAGE_SIZE = 5;
/** 翻页间隔：实测约 900ms 不会触发频控 */
const PAGE_INTERVAL = 900;
const MAX_PAGES = 500;
const FETCH_TIMEOUT = 15000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 按时间倒序、id 倒序（与本地抽卡记录文件存放顺序一致） */
export function sortUgcRecords(list) {
  return [ ...(list || []) ].sort((a, b) => {
    let ta = String(a?.time || ""), tb = String(b?.time || "");
    if (ta !== tb) return ta < tb ? 1 : -1;
    let ia = String(a?.id || ""), ib = String(b?.id || "");
    if (ia.length !== ib.length) return ib.length - ia.length;
    return ia < ib ? 1 : (ia > ib ? -1 : 0);
  });
}

/** 合并本地与新拉取的千星记录，按 id 去重，新记录优先 */
export function mergeUgcRecords(oldList, newList) {
  let map = new Map();
  for (let r of [ ...(newList || []), ...(oldList || []) ]) {
    let id = String(r?.id || "");
    if (!id || map.has(id)) continue;
    map.set(id, r);
  }
  return sortUgcRecords([ ...map.values() ]);
}

export function normalizeBeyondRecord(r, poolType, uid) {
  if (!r || !r.id || !r.time || !r.item_type || !r.item_id) return null;
  let time = String(r.time);
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(time)) return null;
  if (r.uid && String(r.uid) !== String(uid)) return null;
  let itemName = String(r.item_name || r.name || "").trim();
  if (!itemName) return null;
  let opType = String(r.op_gacha_type || poolType || "");
  return {
    id: String(r.id),
    region: String(r.region || ""),
    uid: String(r.uid || uid),
    schedule_id: String(r.schedule_id || ""),
    item_type: String(r.item_type),
    item_id: String(r.item_id),
    item_name: itemName,
    rank_type: String(r.rank_type || ""),
    is_up: String(r.is_up ?? "0"),
    time,
    op_gacha_type: opType
  };
}

export function readUgcRecords(dir, type, { strict = false, uid } = {}) {
  let file = `${dir}/${type}.json`;
  if (!fs.existsSync(file)) return [];
  try {
    let arr = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!Array.isArray(arr)) throw new Error('invalid list');
    const records = arr.filter((r) => r && r.id && r.time && (r.item_name || r.name) &&
      (!uid || !r.uid || String(r.uid) === String(uid)));
    if (strict && records.length !== arr.length) throw new Error('invalid record');
    return records;
  } catch (err) {
    if (strict) throw new Error(`${type}.json 读取失败或记录异常`);
    return [];
  }
}

export function writeUgcRecords(dir, type, list) {
  writeRecordPools(dir, { [type]: list });
}

function getBeyondApiHost(region) {
  return [ "cn_gf01", "cn_qd01" ].includes(region)
    ? "https://public-operation-hk4e.mihoyo.com"
    : "https://public-operation-hk4e-sg.hoyoverse.com";
}

/** 请求单页千星记录，遇到频控自动退避重试 */
async function fetchBeyondPage(poolType, authkey, region, page, endId) {
  let params = new URLSearchParams({
    authkey_ver: "1",
    sign_type: "2",
    auth_appid: "webview_gacha",
    init_type: String(poolType),
    gacha_type: String(poolType),
    lang: "zh-cn",
    region,
    game_biz: region?.startsWith('os_') ? 'hk4e_global' : 'hk4e_cn',
    authkey,
    page: String(page),
    size: String(PAGE_SIZE),
    end_id: String(endId || "0")
  });
  let url = `${getBeyondApiHost(region)}/gacha_info/api/getBeyondGachaLog?${params}`;

  let last = null;
  for (let attempt = 1; attempt <= 6; attempt++) {
    let json = null;
    try {
      let res = await fetch(url, {
        headers: { "User-Agent": "Mozilla/5.0" },
        signal: AbortSignal.timeout(FETCH_TIMEOUT)
      });
      if (!res.ok) {
        last = { retcode: -1, message: `HTTP ${res.status}` };
      } else {
        json = await res.json();
      }
    } catch (err) {
      last = { retcode: -1, message: err?.message || "请求失败" };
    }

    if (json) {
      if (json.retcode === 0) return json;
      let frequently = json.retcode === -110 || /frequently/i.test(json.message || "");
      let retryable = frequently || json.retcode === -1;
      if (!retryable) return json;
      last = json;
      if (attempt < 6) await sleep((frequently ? 4000 : 2000) * attempt);
      continue;
    }

    if (attempt < 6) await sleep(2000 * attempt);
  }
  return last || { retcode: -110, message: "visit too frequently" };
}

function beyondErrorMessage(json) {
  let code = json?.retcode;
  let msg = String(json?.message || "").trim();
  if (code === -110 || /frequently/i.test(msg)) return "千星接口访问过于频繁，请稍后再试";
  if (code === -100 || code === -101) return "authkey 无效或已过期，请重新获取抽卡分析链接";
  if (msg) return `千星接口返回错误：${msg}`;
  return `千星接口返回错误（retcode:${code}）`;
}

/**
 * 仅探测第一页，用于判断账号是否存在千星记录（更新前保护）
 */
export async function probeBeyondPool(poolType, authkey, region, uid) {
  let json = await fetchBeyondPage(poolType, authkey, region, 1, "0");
  if (json?.retcode !== 0) {
    return { ok: false, retcode: json?.retcode, msg: beyondErrorMessage(json) };
  }
  const list = json?.data?.list;
  if (!Array.isArray(list)) return { ok: false, msg: '千星接口缺少记录列表' };
  const records = list.map((r) => normalizeBeyondRecord(r, poolType, uid));
  if (records.some(r => !r)) return { ok: false, msg: '千星记录格式或 UID 异常' };
  return { ok: true, hasRecord: records.length > 0, records };
}

/**
 * 拉取指定千星卡池的记录（自动翻页）
 * knownIds：本地已有记录 id 集合，翻到已知记录即停止，实现增量拉取
 */
export async function fetchBeyondGachaPool(poolType, authkey, region, uid, { knownIds } = {}) {
  if (!authkey) return { ok: false, msg: "缺少 authkey" };
  let page = 1;
  let endId = "0";
  let collected = [];
  let seen = new Set();

  while (page <= MAX_PAGES) {
    let json = await fetchBeyondPage(poolType, authkey, region, page, endId);
    if (json?.retcode !== 0) {
      return {
        ok: false,
        retcode: json?.retcode,
        msg: beyondErrorMessage(json),
        list: collected
      };
    }
    const raw = json?.data?.list;
    if (!Array.isArray(raw)) return { ok: false, msg: '千星接口缺少记录列表' };
    let reachedKnown = false;
    for (let r of raw) {
      let rec = normalizeBeyondRecord(r, poolType, uid);
      if (!rec) return { ok: false, msg: '千星记录格式或 UID 异常' };
      if (seen.has(rec.id)) continue;
      if (knownIds?.has?.(rec.id)) {
        reachedKnown = true;
        continue;
      }
      seen.add(rec.id);
      collected.push(rec);
    }
    if (reachedKnown) break;
    if (raw.length < PAGE_SIZE) break;
    let lastId = String(raw[raw.length - 1]?.id || "");
    if (!lastId) break;
    endId = lastId;
    page++;
    await sleep(PAGE_INTERVAL);
  }

  return { ok: true, list: collected, pages: page };
}

/**
 * 检测账号是否存在千星记录。
 * 返回 { exists:true, ... } / { unknown:true, msg } / { exists:false }
 */
export async function checkUgcAccount(dir, authkey, region, uid) {
  let localCounts = {};
  let localTotal = 0;
  for (let { type } of UGC_POOLS) {
    let count;
    try {
      count = readUgcRecords(dir, type, { strict: true, uid }).length;
    } catch (err) {
      return { unknown: true, msg: err.message, localCounts };
    }
    localCounts[type] = count;
    localTotal += count;
  }
  if (localTotal > 0) {
    return { exists: true, source: "local", localCounts, localTotal, remotePools: [] };
  }

  let remotePools = [];
  let apiError = "";
  for (let { type } of UGC_POOLS) {
    let probe = await probeBeyondPool(type, authkey, region, uid);
    if (!probe.ok) {
      apiError = probe.msg || "千星接口请求失败";
      continue;
    }
    if (probe.hasRecord) remotePools.push(type);
    await sleep(300);
  }
  if (remotePools.length) {
    return { exists: true, source: "remote", localCounts, localTotal, remotePools };
  }
  if (apiError) return { unknown: true, msg: apiError, localCounts };
  return { exists: false, localCounts, remotePools: [] };
}

/**
 * 从官方接口同步千星记录到本地：保留本地已有（可能已超过官方一年保留期）的记录并按 id 合并。
 */
export async function syncUgcToLocal(dir, authkey, region, uid) {
  let summary = [];
  for (let { type, typeName } of UGC_POOLS) {
    let local;
    try {
      local = readUgcRecords(dir, type, { strict: true, uid });
    } catch (err) {
      summary.push({ type, typeName, ok: false, msg: err.message, total: '未知' });
      continue;
    }
    let knownIds = new Set(local.map((r) => String(r.id)));
    let res = await fetchBeyondGachaPool(type, authkey, region, uid, { knownIds });
    if (!res.ok) {
      summary.push({
        type,
        typeName,
        ok: false,
        msg: res.msg,
        added: 0,
        total: local.length
      });
      continue;
    }
    let merged = mergeUgcRecords(local, res.list);
    try {
      if (res.list.length) writeUgcRecords(dir, type, merged);
    } catch {
      summary.push({ type, typeName, ok: false, msg: '本地写入失败', total: local.length });
      continue;
    }
    summary.push({
      type,
      typeName,
      ok: true,
      added: res.list.length,
      total: merged.length
    });
  }
  return { ok: summary.every((s) => s.ok), summary };
}
