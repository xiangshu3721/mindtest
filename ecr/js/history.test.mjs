import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ecrOrderKey } from "./cloud-client.js";
import { ecrNickname } from "./cloud-payload.js";
import { scoreEcr } from "./score.js";

/**
 * 历史记录端到端（桩 DOM + 桩 fetch，不碰真服务端）：
 * 封面有「历史记录」入口 → 做完一次 → 记录存下来且 shareKey 与 cloud-kit 存链接的 key
 * 是同一个公式 → 云端链接落库后，历史面板里出现「分享结果」→ 回封面仍显示（1）。
 */

function makeStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  };
}

function makeNode(tag) {
  const node = {
    tagName: (tag || "div").toUpperCase(),
    children: [],
    style: {},
    dataset: {},
    className: "",
    id: "",
    _html: "",
    textContent: "",
    set innerHTML(v) { this._html = String(v); },
    get innerHTML() { return this._html; },
    appendChild(child) { this.children.push(child); return child; },
    removeChild(child) { this.children = this.children.filter((c) => c !== child); return child; },
    setAttribute() {},
    getAttribute() { return null; },
    addEventListener() {},
    removeEventListener() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    closest() { return null; },
    focus() {},
    remove() {},
    get isConnected() { return true; },
    get parentNode() { return null; },
  };
  return node;
}

async function boot(search) {
  const ls = makeStorage();
  const ss = makeStorage();
  const appHandlers = {};
  const slot = makeNode("div");
  const appEl = makeNode("div");
  appEl.addEventListener = (type, fn) => { appHandlers[type] = fn; };
  appEl.querySelector = (sel) => {
    if (sel === "[data-cloud-slot]") return slot;
    if (sel === "[data-autofocus]") return makeNode("button");
    return null;
  };
  const docHandlers = {};
  const doc = {
    _created: [],
    createElement(tag) { const n = makeNode(tag); this._created.push(n); return n; },
    querySelector(sel) { return sel === "#app" ? appEl : null; },
    querySelectorAll() { return []; },
    addEventListener(type, fn) { docHandlers[type] = fn; },
    head: makeNode("head"),
    body: makeNode("body"),
    documentElement: makeNode("html"),
  };
  globalThis.window = globalThis;
  globalThis.document = doc;
  globalThis.localStorage = ls;
  globalThis.sessionStorage = ss;
  globalThis.location = {
    search,
    hostname: "example.test",
    origin: "https://example.test",
    host: "example.test",
    pathname: "/ecr/",
  };
  // navigator 用 Node 自带的即可（没有 clipboard，走 textarea 兜底）。
  globalThis.scrollTo = () => {};
  globalThis.fetch = async () => ({ status: 200, json: async () => ({ reportId: "rpt_abcdefghijk" }) });
  await import("./result-kit.js");
  const appMod = await import("./app.js");
  return { ls, ss, appEl, slot, appHandlers, doc, docHandlers, appMod };
}

const tick = (ms = 200) => new Promise((resolve) => setTimeout(resolve, ms));

test("复制的 result-kit 与 mindtest-web 原件逐字节一致", () => {
  const a = readFileSync(new URL("./result-kit.js", import.meta.url));
  const b = readFileSync(new URL("../../../mindtest-web/js/result-kit.js", import.meta.url));
  assert.equal(a.toString(), b.toString());
});

test("做完一次：封面与结果页都有历史记录入口，记录的 key 与云端链接的 key 一致", async () => {
  const { ls, appEl, slot, appHandlers, doc, docHandlers, appMod } = await boot("?debug");

  // 封面：没有记录时也显示入口
  assert.match(appEl.innerHTML, /历史记录/);
  assert.match(appEl.innerHTML, /开始测评/);

  // 用调试钩子做一份安全型作答并进结果页
  globalThis.window.__ecr.fill("secure");
  await tick();

  // 1) 记录存下来了，shareKey 与 cloud-kit 的公式一致
  const stored = JSON.parse(ls.getItem("rk.v1.ecr"));
  assert.equal(stored.items.length, 1);
  const rec = stored.items[0];
  const answers = rec.d.answers;
  assert.equal(rec.shareKey, ecrOrderKey(ecrNickname("预览"), answers));
  assert.equal(rec.s.headline.length > 0, true);
  assert.match(rec.s.sub, /回避 [\d.]+ · 焦虑 [\d.]+/);

  // 2) 摘要函数：标题与数字来自真实计分
  const summary = appMod.ecrHistorySummary(scoreEcr(answers), "预览");
  assert.equal(summary.headline, rec.s.headline);
  assert.match(summary.sub, new RegExp(`回避 ${scoreEcr(answers).avoidance.mean}`));

  // 3) 云端链接落库后，历史面板里出现「分享结果」
  const links = JSON.parse(ls.getItem("rk.cloud.links.v1"));
  const link = links.items[rec.shareKey];
  assert.equal(link.status, "active");
  // 链接里的编号是客户端自己生成的提交编号（不是桩返回的那个），只要格式对、与存下的 reportId 一致
  assert.match(link.reportId, /^rpt_[A-Za-z0-9_-]{11}$/);
  assert.match(link.reportUrl, /^https:\/\/xiangshu3721\.github\.io\/mindtest-web\/r\/#/);
  assert.ok(link.reportUrl.includes(`${link.reportId.replace(/^rpt_/, "")}.`));
  globalThis.window.ResultKit.showHistory();
  const overlay = doc._created.find((n) => n.className === "rk-ov");
  assert.ok(overlay, "历史面板应已打开");
  assert.match(overlay.innerHTML, /分享结果/);
  assert.match(overlay.innerHTML, new RegExp(rec.s.headline));
  // 详情里有署名（who）和分享按钮：点列表项打开详情
  docHandlers.click({
    target: { closest: (sel) => (sel === "[data-rk-open]" ? { getAttribute: () => rec.id } : null) },
  });
  assert.match(overlay.innerHTML, /预览/);
  assert.match(overlay.innerHTML, /分享结果/);

  // 4) 结果页：分享按钮与历史条都在
  assert.match(slot.innerHTML, /分享结果/);
  assert.match(appEl.innerHTML, /历史记录（1）/);

  // 5) 回封面：历史记录（1）仍在
  appHandlers.click({
    target: { closest: (sel) => (sel === "[data-action]" ? { dataset: { action: "restart" }, disabled: false } : null) },
  });
  assert.match(appEl.innerHTML, /历史记录（1）/);
});

test("key 推导：昵称带空格、超长时，与 cloud-kit 用的仍是同一个 key", async () => {
  const { appMod } = await boot("?debug");
  const answers = Array(36).fill(4);
  const key = appMod.ecrHistoryKey("  阿文文文文文文文文文文文  ", answers);
  assert.equal(key, ecrOrderKey(ecrNickname("  阿文文文文文文文文文文文  "), answers));
  assert.equal(ecrNickname("  阿文文文文文文文文文文文  ").length, 12);
});
