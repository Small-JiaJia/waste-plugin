/**
 * 提瓦特小助手抽卡记录
 * 存放路径：plugins/waste-plugin/apps/提瓦特小助手抽卡记录.js
 *
 * 指令：
 * - #更新提瓦特小助手抽卡记录 [链接]：把本地抽卡记录更新到提瓦特小助手云端
 * - #下载提瓦特小助手抽卡记录 [链接]：从提瓦特小助手下载并覆盖本地抽卡记录（并同步千星奇域记录）
 * - #删除抽卡记录：删除本地抽卡记录
 *
 * 千星奇域（常驻颂愿 1000 / 活动颂愿 2000）：
 * - 小助手 UIGF 导入只接受 v2.x 常规列表，无法携带千星；上传会清空云端千星，因此检测到千星时会取消更新
 * - 下载时通过官方 getBeyondGachaLog 接口拉取千星记录，按 1000.json / 2000.json 合并保存到本地
 *
 * 依赖：genshin 插件（GachaLog/gsCfg/MysInfo）、miao-plugin（Weapon/Data）、node-fetch、moment
 */
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { writeRecordPools } from '../model/recordFiles.js';
import moment from "moment";
import fetch from "node-fetch";
import YAML from "yaml";
import plugin from '../../../lib/plugins/plugin.js';
import gsCfg from "../../genshin/model/gsCfg.js";
import GachaLog from "../../genshin/model/gachaLog.js";
import { Weapon } from "../../miao-plugin/models/index.js";
import { Data } from "../../miao-plugin/components/index.js";
import MysInfo from "../../genshin/model/mys/mysInfo.js";
import { UGC_POOLS, checkUgcAccount, syncUgcToLocal } from "../model/beyondGacha.js";
const _path = process.cwd()

export class ImportGcLog extends plugin {
  constructor() {
    super({
      name: "提瓦特小助手抽卡记录",
      dsc: "更新/下载提瓦特小助手抽卡记录",
      event: "message",
      priority: -9999910,
      rule: [
        {
          // #下载提瓦特小助手抽卡记录 [链接]：用小助手记录覆盖本地
          reg: "^#?(下载|覆盖)提瓦特小助手(抽卡|祈愿)?(记录|历史)\\s*(https.*)?$",
          fnc: "downloadGcLog"
        },
        {
          // #更新提瓦特小助手抽卡记录 [链接]：把本地记录更新到提瓦特小助手
          reg: "^#?更新提瓦特小助手(抽卡|祈愿)?(记录|历史)\\s*(https.*)?$",
          fnc: "updateGcLog"
        },
        {
          reg: "^#删除抽卡记录",
          fnc: "delLog"
        }
      ]
    });

    this.pool = [
      { type: 301, typeName: "角色活动" },
      { type: 302, typeName: "武器活动" },
      { type: 500, typeName: "集录" },
      { type: 200, typeName: "常驻" }
    ];

    this.typeName = {
      301: "角色",
      302: "武器",
      500: "集录",
      200: "常驻"
    };

    this.ugcTypeName = {
      1000: "常驻颂愿",
      2000: "活动颂愿"
    };
  }

  /** #更新提瓦特小助手抽卡记录：把本地抽卡记录打包成 UIGF v2.3 更新到提瓦特小助手云端 */
  async updateGcLog(e) {
    if (!e.user_id) return true;

    let authkey, region, uid;
    let urlRet = /https?:\/\/\S+/.exec(e.msg);
    if (urlRet) {
      /** 带抽卡分析链接：先校验链接并取回 uid/region */
      let gacha = new GachaLog(e);
      let param = gacha.dealUrl(urlRet[0]);
      if (!param) {
        e.reply("链接错误");
        return true;
      }
      if (!await gacha.checkUrl(param)) return true;
      uid = gacha.uid;
      authkey = param.authkey;
      region = param.region;
      e.uid = uid;
    } else {
      uid = await resolveUid(e);
      if (!uid) {
        e.reply("未找到绑定 UID，请私聊发送\n#更新提瓦特小助手抽卡记录 + 抽卡分析链接");
        return true;
      }
      e.uid = uid;
      let gacha = new GachaLog(e);
      gacha.uid = uid;
      region = gacha.getServer();
      e.region = region;

      /** 再自动用本地插件（genshin 缓存 / xiaoyao-cvs-plugin 已绑定 stoken）获取 authkey */
      if (!authkey) {
        let res = await resolveAuthKey(e, uid, region);
        if (res.ok) {
          authkey = res.authkey;
        } else {
          let tip = res.msg ? `UID:${uid}，${res.msg}` : `UID:${uid}，未获取到有效 authkey`;
          tip += "\n请私聊发送\n#更新提瓦特小助手抽卡记录 + 抽卡分析链接\n或先发送【#扫码绑定】让逍遥插件绑定 stoken 后重试";
          e.reply(tip);
          return true;
        }
      }
    }

    /**
     * 可选兼容逍遥抽卡归档：读本地前先把 archive 并集并入当前身份目录，
     * 让上传包含归档里的完整历史。特性探测失败/旧版 xiaoyao 没有该模块时静默跳过。
     */
    try {
      const archiveMod = `${_path}/plugins/xiaoyao-cvs-plugin/model/gachaArchive.js`;
      if (fs.existsSync(archiveMod)) {
        const mod = await import(pathToFileURL(archiveMod).href);
        if (typeof mod.ensureArchiveSynced === "function") {
          const synced = await mod.ensureArchiveSynced({ user_id: e.user_id, uid, game: "gs" });
          if (synced && synced.ok === false) {
            globalThis.logger?.debug?.(`[waste-plugin][提瓦特小助手] 抽卡归档未同步：${synced.reason || "unknown"}`);
          }
        }
      }
    } catch (err) {
      globalThis.logger?.warn?.(`[waste-plugin][提瓦特小助手] 可选抽卡归档同步失败：${err?.message || err}`);
    }

    /** 读取本地抽卡记录 */
    let dir = `${_path}/data/gachaJson/${e.user_id}/${uid}`;
    if (!fs.existsSync(dir)) {
      e.reply(`本地暂无 UID:${uid} 的抽卡记录`);
      return true;
    }

    let map = new Map();
    let countMap = { 301: 0, 302: 0, 500: 0, 200: 0 };
    for (let type of [ "301", "302", "500", "200" ]) {
      let file = `${dir}/${type}.json`;
      if (!fs.existsSync(file)) continue;
      let arr;
      try {
        arr = JSON.parse(fs.readFileSync(file, "utf8"));
      } catch {
        e.reply(`本地 ${type}.json 无法读取，本次更新已取消`);
        return true;
      }
      if (!Array.isArray(arr) || arr.some(r => !r?.id || !r.name || !r.time || !r.item_type || !r.rank_type ||
        !matchesUid(r.uid, uid) || normalizeRemoteRecord({ ...r, gacha_type: r.gacha_type || type })?.uigf_gacha_type !== type)) {
        e.reply(`本地 ${type}.json 记录格式或 UID 异常，本次更新已取消`);
        return true;
      }
      for (let r of arr) {
        let id = String(r.id);
        if (map.has(id)) continue;
        map.set(id, {
          uigf_gacha_type: type,
          gacha_type: String(r.gacha_type || type),
          item_id: String(r.item_id || ""),
          count: String(r.count || "1"),
          time: r.time,
          name: r.name,
          item_type: r.item_type,
          rank_type: String(r.rank_type || ""),
          id
        });
        countMap[type]++;
      }
    }

    let localList = [ ...map.values() ].sort((a, b) => {
      if (a.time !== b.time) return a.time < b.time ? -1 : 1;
      if (a.id.length !== b.id.length) return a.id.length - b.id.length;
      return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0);
    });
    if (!localList.length) {
      e.reply(`本地暂无 UID:${uid} 的抽卡记录`);
      return true;
    }
    let localCount = localList.length;
    let localEarliest = localList[0].time;

    /**
     * 千星记录保护：
     * 小助手 uigf.php 只接受 UIGF v2.x 常规祈愿列表（v4.2 会被拒绝、附加 hk4e_ugc 会被丢弃），
     * 上传会覆盖并清空小助手云端已保存的千星记录，因此检测到千星时取消本次更新。
     * 小助手也不提供读取云端千星的接口，只能结合本地千星文件与官方颂愿接口判断。
     */
    let ugcCheck = await checkUgcAccount(dir, authkey, region, uid);
    if (ugcCheck.exists) {
      let localDetail = UGC_POOLS.map((p) => `${p.typeName}${ugcCheck.localCounts?.[p.type] || 0}条`).join("、");
      let lines = [ `UID:${uid} 检测到千星奇域抽卡记录（本地：${localDetail}` +
        (ugcCheck.remotePools?.length
          ? `；官方接口可查询到：${ugcCheck.remotePools.map((t) => this.ugcTypeName[t] || t).join("、")}`
          : "") +
        "）。" ];
      lines.push("提瓦特小助手 UIGF 导入仅支持 UIGF v2.x 常规祈愿记录，无法携带千星奇域记录；上传会覆盖并清空小助手云端已保存的千星记录。");
      lines.push("为避免云端千星记录被清空，本次更新已取消。");
      lines.push("如需把千星记录保存到本地，请先发送【#下载提瓦特小助手抽卡记录】。");
      e.reply(lines.join("\n"), false, { at: true });
      return true;
    }
    if (ugcCheck.unknown) {
      e.reply([
        `UID:${uid} 无法确认是否存在千星奇域抽卡记录（${ugcCheck.msg}）。`,
        "上传 UIGF v2.3 可能覆盖并清空小助手云端千星记录，为避免误清空，本次更新已取消，请稍后重试。"
      ].join("\n"), false, { at: true });
      return true;
    }

    /** 读取提瓦特小助手现有记录，与本地按 id 取并集：避免本地较新时覆盖掉小助手的老记录 */
    let remoteRes = await fetchAssistantGacha(uid, authkey, region);
    if (!remoteRes.ok) {
      e.reply(`UID:${uid} 更新提瓦特小助手失败：${remoteRes.msg}\n为避免覆盖丢失小助手原有记录，本次更新已取消`);
      return true;
    }
    let remoteCount = 0;
    let remoteOnly = 0;
    let remoteEarliest = "";
    for (let rec of remoteRes.list) {
      remoteCount++;
      if (!remoteEarliest || rec.time < remoteEarliest) remoteEarliest = rec.time;
      if (map.has(rec.id)) continue;
      map.set(rec.id, normalizeRemoteRecord(rec));
      countMap[rec.uigf_gacha_type]++;
      remoteOnly++;
    }

    let head = `UID:${uid} 抽卡记录对比：\n本地记录：${localCount}条，最早 ${localEarliest}`;
    if (remoteCount) {
      head += `\n小助手现有：${remoteCount}条，最早 ${remoteEarliest}`;
      if (remoteEarliest < localEarliest) head += `\n小助手存在更早记录，已一并合并后更新`;
      else if (localEarliest < remoteEarliest) head += `\n本地记录更早，以本地记录为主`;
      else head += `\n两边最早记录一致`;
      if (remoteOnly) head += `，合并小助手独有记录${remoteOnly}条`;
      if (remoteEarliest < localEarliest) {
        head += `\n说明：原神游戏内抽卡记录仅保留约一年，本地记录缺少更早的历史记录属于正常现象`;
        if (remoteOnly) head += `\n本次更新已保留小助手更早的${remoteOnly}条独有记录，不会丢失老记录`;
      }
    } else {
      head += `\n小助手暂无记录`;
    }

    let list = [ ...map.values() ].sort((a, b) => {
      if (a.time !== b.time) return a.time < b.time ? -1 : 1;
      if (a.id.length !== b.id.length) return a.id.length - b.id.length;
      return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0);
    });

    /** 组装 UIGF v2.3 */
    let uigf = {
      info: {
        uid: String(uid),
        lang: "zh-cn",
        export_time: moment().format("YYYY-MM-DD HH:mm:ss"),
        export_timestamp: Number(moment().format("X")),
        export_app: "Miao-Yunzai",
        export_app_version: "1.0",
        region_time_zone: getRegionTimeZone(region),
        uigf_version: "v2.3"
      },
      list
    };
    let jsonStr = JSON.stringify(uigf);
    if (Buffer.byteLength(jsonStr, "utf8") > 5 * 1024 * 1024) {
      e.reply(`UID:${uid} 本地抽卡记录共${list.length}条，超过小助手 5MB 限制，无法更新`);
      return true;
    }

    /** 免责声明 + 确认后再上传，避免误操作纠纷 */
    e.gcAction = "update";
    e.gcUid = uid;
    e.gcAuthkey = authkey;
    e.gcRegion = region;
    e.gcUpload = { jsonStr, head, total: list.length, countMap };
    await e.reply([
      head,
      "",
      "免责声明：本功能通过非官方接口修改提瓦特小助手云端抽卡记录，可能出现同步异常、覆盖或记录丢失等风险，请自行确认并承担使用后果。",
      "确认更新请回复【确认/确定】，取消请回复【取消】"
    ].join("\n"), false, { at: true });
    this.setContext("confirm");
    return true;
  }

  /** 用户确认后真正上传本地+小助手合并后的记录 */
  async _uploadUpdate(confirm) {
    let e = this.e;
    let uid = confirm.gcUid;
    let authkey = confirm.gcAuthkey;
    let region = confirm.gcRegion;
    let { jsonStr, head, total, countMap } = confirm.gcUpload;

    let form = new FormData();
    form.append("upload", new Blob([ jsonStr ], { type: "application/json" }), `UIGF_${uid}.json`);
    form.append("gachaurl", buildAnalyseUrl(authkey, region));
    form.append("importType", "uigf");

    let html;
    try {
      let res = await fetch("https://www.lelaer.com/uigf.php", {
        method: "POST",
        body: form,
        signal: AbortSignal.timeout(60000)
      });
      if (!res.ok) {
        e.reply(`UID:${uid} 更新提瓦特小助手失败：HTTP ${res.status}`);
        return true;
      }
      html = await res.text();
    } catch {
      e.reply(`UID:${uid} 更新提瓦特小助手失败：接口无法访问或请求超时`);
      return true;
    }

    const receipts = [...html.matchAll(/<font\b([^>]*)>([\s\S]*?)<\/font>/gi)];
    const tips = receipts.map(m => m[2].replace(/<[^>]+>/g, '').trim());
    if (receipts.some(m => /color\s*[:=]\s*['"]?(red|#f00|#ff0000)\b/i.test(m[1])) ||
        tips.some(t => /失败|错误|[未不].*成功|异常|拒绝/.test(t))) {
      e.reply(`UID:${uid} 更新提瓦特小助手失败，请核对云端记录。`, false, { at: true });
      return true;
    }
    if (!tips.some(t => /^(?:(?:抽卡)?记录|数据)?(?:导入|更新|上传|同步|保存|写入)\s*成功(?:[！!。,:，：\s]|$)|^成功[！!。]?$/.test(t))) {
      e.reply(`UID:${uid} 未收到明确的成功回执，请先核对小助手云端记录，勿重复上传。`, false, { at: true });
      return true;
    }

    let msg = `${head}\n本地抽卡记录已更新到提瓦特小助手云端\n共${total}条：角色${countMap[301]} / 武器${countMap[302]} / 集录${countMap[500]} / 常驻${countMap[200]}`;
    msg += `\n提示：更新已写入云端，在小程序内从历史记录进入即可看到最新记录，无需手动同步；仅在小程序内修改/新增记录后，才需点右上角「同步云端」`;
    await e.reply(msg, false, { at: true });
    return true;
  }

  async downloadGcLog(e) {
    if (!e.user_id) return true;
    const cmd = "#下载提瓦特小助手抽卡记录";
    const urlMatch = /https.*/.exec(e.msg);
    const uid = await resolveUid(e);
    let authkey, region;

    if (urlMatch) {
      let gacha = new GachaLog(e);
      let param = gacha.dealUrl(urlMatch[0]);
      if (!param) {
        e.reply("链接错误");
        return true;
      }
      if (!await gacha.checkUrl(param)) return true;
      e.uid = gacha.uid || uid;
      e.region = param.region;
      e.authkey = param.authkey;
      authkey = param.authkey;
    } else {
      if (!uid) {
        e.reply(`未找到绑定 UID，请先【#绑定uid】或私聊发送\n${cmd} + 抽卡分析链接`);
        return true;
      }
      e.uid = uid;
      region = getServer(uid);
      e.region = region;
      /** 自动取 authkey：redis 缓存（genshin）> xiaoyao-cvs-plugin 已绑定 stoken */
      let res = await resolveAuthKey(e, uid, region);
      if (!res.ok) {
        let tip = res.msg ? `UID:${uid}，${res.msg}` : `UID:${uid}，未获取到有效 authkey`;
        tip += `\n请私聊发送\n${cmd} + 抽卡分析链接`;
        e.reply(tip);
        this.setContext("logUrl");
        return true;
      }
      authkey = res.authkey;
      e.authkey = authkey;
    }

    if (authkey) {
      e.reply(downloadWarning(e.uid));
      this.setContext("confirm");
    }
    return true;
  }

  async confirm() {
    const confirm = this.getContext('confirm');
    this.finish("confirm");
    const userInput = String(this.e.msg || '').trim();
    if (userInput === '取消') return this.reply('已取消操作');
    if (!confirm || this.e.at || this.e.img || !['确认', '确定'].includes(userInput) ||
        confirm.group_id !== this.e.group_id) {
      return this.reply('操作错误已取消');
    }

    if (confirm.gcAction === "update") {
      this.reply("开始更新提瓦特小助手抽卡记录，请稍后...");
      this.e.uid = confirm.gcUid;
      await this._uploadUpdate(confirm);
      return;
    }

    this.reply("开始用【提瓦特小助手】抽卡记录覆盖本地记录，并同步千星奇域记录，请稍后...");
    this.e.authkey = confirm.authkey;
    this.e.uid = confirm.uid;
    await this._getGcLog(confirm);
  }

  async logUrl() {
    /** 上下文 hook 传入的是旧事件对象，当前消息和回复以 this.e 为准 */
    const current = this.e;
    const stored = this.getContext("logUrl");

    if (!current.uid) {
      current.uid = current?.runtime?.user?._regUid || stored?.uid || await resolveUid(current);
    }
    let gacha = new GachaLog(current);
    gacha.uid = current.uid;
    let param = gacha.dealUrl(current.msg);
    /** dealUrl / checkUrl 失败时已自行回复具体原因，这里保留上下文以便重新发送链接 */
    if (!param) return;
    if (!await gacha.checkUrl(param)) return;
    this.finish("logUrl");
    current.uid = gacha.uid || current.uid;
    current.authkey = param.authkey;
    current.region = param.region;
    current.reply(downloadWarning(current.uid));
    this.setContext("confirm");
  }

  async _getGcLog(e) {
    if (!e.authkey) return true;
    if (!e.uid) {
      e.uid = await resolveUid(e);
    }
    let region = e.region || getServer(e.uid);
    let dir = `${_path}/data/gachaJson/${e.user_id}/${e.uid}`;
    let res = await fetchAssistantGacha(e.uid, e.authkey, region);
    if (!res.ok) {
      e.reply(`UID:${e.uid}${res.msg}`);
      return true;
    }
    let list = res.list;
    if (!list.length) {
      /** 常规记录为空时仍同步千星记录，避免只有千星记录的账号无法下载 */
      await e.reply(`UID:${e.uid}提瓦特小助手常规抽卡记录为空，保留本地常规记录，仅同步千星奇域记录...`, false, { at: true });
      let ugc = await syncUgcToLocal(dir, e.authkey, region, e.uid);
      await e.reply(ugcSummaryText(e.uid, ugc), false, { at: true });
      return true;
    }
    let data;
    try {
      data = await dealJson(list);
    } catch {
      await e.reply('抽卡记录解析失败，已取消覆盖。');
      return true;
    }
    const pools = {};
    let msg = `UID:${e.uid}\n已用提瓦特小助手抽卡记录覆盖本地记录`;
    for (let type of [ "301", "302", "200" ]) {
      if (!this.typeName[type]) continue;
      /** 小助手为空的卡池也写空数组，确保本地不留旧数据 */
      let finalJson = mergeJson([], data[type] || []);
      pools[type] = finalJson;
      msg += `\n${this.typeName[type]}记录：覆盖为${finalJson.length}条`;
    }
    /** 小助手不提供集录（500）数据，无返回时保留本地集录记录，避免被空数组清空 */
    if (data[500]?.length) {
      let final500 = mergeJson([], data[500]);
      pools[500] = final500;
      msg += `\n${this.typeName[500]}记录：覆盖为${final500.length}条`;
    } else {
      let local500 = readLocalJson(dir, "500");
      msg += `\n${this.typeName[500]}记录：小助手不提供，保留本地${local500.length}条`;
    }

    try {
      writeRecordPools(dir, pools);
    } catch {
      await e.reply(`UID:${e.uid} 本地写入失败，请检查各池记录和磁盘权限。`);
      return true;
    }

    /** 千星奇域记录：小助手不返回，改为从官方颂愿接口同步并合并到本地 */
    await e.reply(`${msg}\n正在同步千星奇域颂愿记录（常驻颂愿/活动颂愿，首次记录较多时约需1~2分钟），请稍候...`, false, { at: true });
    let ugc = await syncUgcToLocal(dir, e.authkey, region, e.uid);
    await e.reply(ugcSummaryText(e.uid, ugc), false, { at: true });
    return true;
  }

  async delLog(e) {
    e.reply("此功能仅限原神抽卡记录错乱或\n本地抽卡记录小于一年的玩家使用\n使用此功能后再使用【#更新抽卡记录】\n可更新一年内抽卡记录\n确认请回复【确认】，取消请回复【取消】");
    this.setContext("delGachaLog");
  }

  async delGachaLog() {
    let input = String(this.e.msg || "").trim();
    /** 输入不是确认/取消时保留上下文，方便重新回复，不会误清空等待状态 */
    if (input !== "确认" && input !== "取消") {
      this.e.reply("请输入确认或取消来执行相应操作");
      return;
    }
    this.finish("delGachaLog");

    if (input === "取消") {
      this.e.reply("已取消删除抽卡记录");
      return;
    }

    let uid = await MysInfo.getUid(this.e);
    /** 未绑定 UID 时 MysInfo 已自行回复绑定提示 */
    if (!uid) return;

    let dirPath = `${process.cwd()}/data/gachaJson/${this.e.user_id}/${uid}`;
    if (!fs.existsSync(dirPath)) {
      this.e.reply(`本地暂无UID:${uid}原神抽卡记录`);
      return;
    }

    try {
      fs.rmSync(dirPath, { recursive: true, force: true });
      this.e.reply(`UID:${uid}，删除抽卡记录成功`);
    } catch (error) {
      console.error('Error deleting:', error);
      this.e.reply(`删除抽卡记录时发生错误：${error}`);
    }
  }

}

function downloadWarning(uid) {
  return [
    "警告：即将用【提瓦特小助手】的记录覆盖本地抽卡记录",
    "角色/武器/常驻：以小助手云端为准，本地独有记录会被清空",
    "集录：云端未返回时保留本地集录记录，有返回时以云端为准",
    "千星奇域（常驻/活动颂愿）：从官方颂愿记录同步并合并到本地，记录较多时约需1~2分钟",
    `UID:${uid}`,
    "免责声明：本功能通过非官方接口覆盖本地抽卡记录，可能造成本地记录丢失，请确认后使用，后果自负。",
    "确认请回复【确认/确定】",
    "取消请回复【取消】",
  ].join("\n");
}

function ugcSummaryText(uid, ugc) {
  let msg = `UID:${uid} 千星奇域记录同步结果：`;
  for (let item of ugc.summary) {
    if (item.ok) {
      msg += `\n${item.typeName}：本地共${item.total}条（新增${item.added}条）`;
    } else {
      msg += `\n${item.typeName}：获取失败（${item.msg}），保留本地${item.total}条`;
    }
  }
  return msg;
}

function readLocalJson(dir, type) {
  let file = `${dir}/${type}.json`;
  if (!fs.existsSync(file)) return [];
  try {
    let arr = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(arr) ? arr : [];
  } catch (err) {
    console.error(err);
    return [];
  }
}

function getServer(uid) {
  switch (String(uid).slice(0, -8)) {
    case "1":
    case "2":
      return "cn_gf01"; // 官服
    case "5":
      return "cn_qd01"; // B服
    case "6":
      return "os_usa"; // 美服
    case "7":
      return "os_euro"; // 欧服
    case "8":
    case "18":
      return "os_asia"; // 亚服
    case "9":
      return "os_cht"; // 港澳台服
  }
  return "cn_gf01";
}

async function dealJson(list) {
  let data = { 301: [], 302: [], 500: [], 200: [] };
  let fiveRoleList = gsCfg.getdefSet("role", "other").five;
  let fourRoleList = gsCfg.getdefSet("role", "other").four;
  for (const rec of list) {
    if (!rec.rank_type) {
      if (rec.item_type === "角色") {
        let roleId = gsCfg.roleNameToID(rec.name);
        // 判断是否是5星
        if (roleId) {
          roleId = Number(roleId);
          if (fiveRoleList.includes(roleId)) {
            rec.rank_type = "5";
          } else if (fourRoleList.includes(roleId)) {
            rec.rank_type = "4";
          } else {
            rec.rank_type = "3";
          }
        }
      } else if (rec.item_type === "武器") {
        let weapon = await Weapon.get(rec.name, "gs");
        const weapons = Data.getData(weapon, "id,name,star");
        if (weapons && weapons.star) {
          rec.rank_type = String(weapons.star);
        }
      }
    }
    data[rec.uigf_gacha_type].push(rec);
  }

  return data;
}

function mergeJson(json, jsonNew) {
  function unique(arr) {
    const res = new Set();
    return arr.filter((a) => {
      let id = String(a?.id ?? "");
      if (!id || res.has(id)) return false;
      res.add(id);
      return true;
    });
  }
  /** 本地记录按时间倒序存放（新的在前）；id 为 19 位数字字符串，不能用 Number 比较 */
  return unique(json.concat(jsonNew)).sort((a, b) => {
    let ta = String(a?.time || ""), tb = String(b?.time || "");
    if (ta !== tb) return ta < tb ? 1 : -1;
    let ia = String(a?.id || ""), ib = String(b?.id || "");
    if (ia.length !== ib.length) return ib.length - ia.length;
    return ia < ib ? 1 : (ia > ib ? -1 : 0);
  });
}

/** 调用提瓦特小助手 outputGacha.php 读取云端抽卡记录 */
async function fetchAssistantGacha(uid, authkey, region) {
  let gachaURL = encodeURIComponent(buildAnalyseUrl(authkey, region));
  let url = "https://www.lelaer.com/outputGacha.php";
  let body = `uid=${uid}&gachaurl=${gachaURL}&lang=zh-Hans`;
  let param = {
    headers: {
      Host: "www.lelaer.com",
      "Content-Type": "application/x-www-form-urlencoded"
    },
    /** node-fetch v3 不再支持 timeout 选项，改用 AbortSignal 控制超时 */
    signal: AbortSignal.timeout(10000),
    method: "post",
    body
  };
  let json;
  try {
    let response = await fetch(url, param);
    if (!response.ok) {
      return { ok: false, msg: `提瓦特小助手接口返回错误 HTTP ${response.status}` };
    }
    json = await response.json();
  } catch {
    return { ok: false, msg: "提瓦特小助手接口无法访问或请求超时" };
  }
  if (!Array.isArray(json?.list)) {
    return { ok: false, msg: '小助手未返回有效的记录列表，已取消操作' };
  }
  if (!matchesUid(json.uid, uid) || !matchesUid(json.info?.uid, uid)) {
    return { ok: false, msg: '小助手返回的 UID 不匹配，已取消操作' };
  }
  const list = [];
  for (const raw of json.list) {
    const rec = normalizeRemoteRecord(raw);
    if (!rec || !matchesUid(raw.uid, uid)) {
      return { ok: false, msg: '小助手记录格式异常或 UID 不匹配，已取消操作' };
    }
    list.push({ ...raw, ...rec });
  }
  return { ok: true, list };
}

// Some UIGF exports carry the UID only in info, not on individual rows.
function matchesUid(value, uid) {
  return value == null || value === '' || String(value) === String(uid);
}

/** 将小助手返回的记录规范成与本地一致的 UIGF 条目，按 id 与本地记录对齐 */
function normalizeRemoteRecord(r) {
  if (!r || !r.id || !r.name || !r.time || !r.item_type ||
      (typeof r.id === 'number' && !Number.isSafeInteger(r.id))) return null;
  const gt = String(r.gacha_type || r.uigf_gacha_type || '');
  const type = gt === '400' ? '301' : gt;
  const declared = String(r.uigf_gacha_type || type);
  if (!['301', '302', '500', '200'].includes(type) ||
      (declared === '400' ? '301' : declared) !== type) return null;
  return {
    uigf_gacha_type: type,
    gacha_type: gt,
    item_id: String(r.item_id || ""),
    count: String(r.count || "1"),
    time: r.time,
    name: r.name,
    item_type: r.item_type,
    rank_type: String(r.rank_type || ""),
    id: String(r.id)
  };
}

/** 构造带 authkey 的抽卡分析链接（用于小助手验证 UID 归属） */
function buildAnalyseUrl(authkey, region) {
  let host = [ "cn_gf01", "cn_qd01" ].includes(region)
    ? "https://public-operation-hk4e.mihoyo.com"
    : "https://public-operation-hk4e-sg.hoyoverse.com";
  let timestamp = Math.floor(Date.now() / 1000);
  const biz = region?.startsWith('os_') ? 'hk4e_global' : 'hk4e_cn';
  return `${host}/gacha_info/api/getGachaLog?authkey_ver=1&sign_type=2&auth_appid=webview_gacha&init_type=301&gacha_id=fecafa7b6560db5f3182222395d88aaa6aaac1bc&timestamp=${timestamp}&lang=zh-cn&device_type=mobile&plat_type=ios&region=${region}&authkey=${encodeURIComponent(authkey)}&game_biz=${biz}&gacha_type=301&page=1&size=5&end_id=0`;
}

/** 自动获取 authkey：redis 缓存（genshin 曾获取过）> xiaoyao-cvs-plugin 已绑定 stoken */
async function resolveAuthKey(e, uid, region) {
  let gacha = new GachaLog(e);
  gacha.uid = uid;
  let cached = await redis.get(`${gacha.urlKey}${uid}`);
  if (cached) {
    let check = await checkAuthKey(gacha, cached, region, uid);
    if (check.ok) return { ok: true, authkey: cached };
  }
  return await getXiaoyaoAuthKey(e, gacha, uid, region);
}

/**
 * 调用 xiaoyao-cvs-plugin 的已绑定 stoken 换取抽卡 authkey，
 * 并校验该 authkey 确实属于当前 UID。
 */
async function getXiaoyaoAuthKey(e, gacha, uid, region) {
  if (!fs.existsSync(`${_path}/plugins/xiaoyao-cvs-plugin`)) return { ok: false };
  try {
    const User = (await import("../../xiaoyao-cvs-plugin/model/user.js")).default;
    e.uid = uid;
    e.region = region;
    let user = new User(e);
    await user.cookie(e);
    /** cookie() 可能按绑定信息改写 e.uid，这里恢复成本次处理的 UID */
    e.uid = uid;
    e.region = region;
    let authkeyrow = await user.getData("authKey", { auth_appid: "webview_gacha" }, false);
    let authkey = authkeyrow?.data?.authkey;
    if (!authkey) {
      let msg = String(authkeyrow?.message || "接口无响应");
      let localSk = user.getStoken?.(e.user_id) || {};
      let tip;
      if (!localSk?.stoken) {
        tip = "本地没有该 UID 的 stoken，请先发送【#扫码绑定】";
      } else if (/登录状态失效|登录失效|stoken/i.test(msg)) {
        tip = "逍遥插件登录状态已失效，请先发送【#扫码绑定】重新绑定";
      } else {
        tip = `authkey获取失败：${msg}`;
      }
      return { ok: false, msg: tip };
    }
    let check = await checkAuthKey(gacha, authkey, region, uid);
    if (!check.ok) {
      return { ok: false, msg: check.msg || "逍遥插件获取的 authkey 无效或与当前 UID 不匹配" };
    }
    return { ok: true, authkey };
  } catch (err) {
    console.error(err);
    return { ok: false, msg: "调用逍遥插件获取 authkey 出错，请查看日志" };
  }
}

/** 校验 authkey 是否有效以及是否属于当前 UID */
async function checkAuthKey(gacha, authkey, region, uid) {
  let res = null;
  try {
    res = await gacha.logApi({ gacha_type: 301, authkey, region, size: 5 });
  } catch (err) {
    console.error(err);
  }
  if (!res || res.retcode !== 0) {
    if (res?.retcode === -101 || res?.retcode === -100 || res?.retcode === 400) {
      return { ok: false };
    }
    return { ok: false, msg: res?.message || "authkey 校验失败" };
  }
  let apiUid = res?.data?.list?.[0]?.uid;
  if (apiUid && String(apiUid) !== String(uid)) {
    return { ok: false, msg: "authkey 与当前 UID 不匹配" };
  }
  return { ok: true };
}

function getRegionTimeZone(region) {
  switch (region) {
    case "os_euro":
      return 1;
    case "os_usa":
      return -5;
    default:
      return 8;
  }
}

/**
 * 解析当前用户的原神 UID。
 * 优先级：消息/上下文自带 uid > redis 缓存 > genshin 用户库（NoteUser） > 逍遥插件 stoken 绑定。
 * 新版 genshin 的 UID 绑定存在 SQLite 里，redis 的 qq-uid 键可能不存在；
 * 仅看 redis 会把已绑定 UID / 已扫码的用户误判成「未绑定 UID」。
 */
async function resolveUid(e) {
  if (e.uid) return String(e.uid);
  if (e?.runtime?.user?._regUid) return String(e.runtime.user._regUid);

  let uid = await redis.get(`Yz:genshin:mys:qq-uid:${e.user_id}`);
  if (uid) return String(uid);

  /** genshin 用户库绑定（NoteUser）：会顺带把 e.user 挂上，后续逍遥插件也能用 */
  try {
    const NoteUser = (await import("../../genshin/model/mys/NoteUser.js")).default;
    let user = await NoteUser.create(e);
    uid = user?.getUid?.("gs") || e?.user?.getUid?.("gs");
    if (uid) return String(uid);
  } catch (err) {
    console.error(err);
  }

  /** 兜底：从逍遥插件 stoken 绑定 yaml 里找原神 UID（region 为原神服务器） */
  uid = getXiaoyaoGsUid(e.user_id);
  if (uid) return String(uid);
  return undefined;
}

function getXiaoyaoGsUid(userId) {
  if (!userId) return "";
  let file = `${_path}/plugins/xiaoyao-cvs-plugin/data/yaml/${userId}.yaml`;
  if (!fs.existsSync(file)) return "";
  try {
    let data = YAML.parse(fs.readFileSync(file, "utf8")) || {};
    let regions = [ "cn_gf01", "cn_qd01", "os_usa", "os_euro", "os_asia", "os_cht" ];
    for (let item of Object.values(data)) {
      if (item?.uid && regions.includes(item.region)) return String(item.uid);
    }
  } catch (err) {
    console.error(err);
  }
  return "";
}
