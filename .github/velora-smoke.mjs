import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { zipSync, strToU8 } from "fflate";
import { preview } from "vite";
import { frontendDigest, publicSourceTree } from "./velora-frontend.mjs";

const {separateLinks, displayTitle} = await import("../src/features/gallery/resourceLinks.ts");
const mixed = separateLinks("https://x.com/example/status/123?s=20 参考右侧按钮", ["https://twitter.com/example/status/123"]);
assert.equal(mixed.urls.length,1);
assert.equal(mixed.brief,"参考右侧按钮");
assert.equal(displayTitle("x.com",mixed.urls),"");

const load = createRequire(resolve(process.env.VELORA_SMOKE_TOOLS || "tests", "package.json"));
const { chromium, expect } = load("@playwright/test");
const [frontend = "dist", receipt] = process.argv.slice(2);
const directory = resolve(frontend);
const source = receipt && publicSourceTree();
const digest = frontendDigest(directory);
const server = await preview({ configFile: false, logLevel: "error",
  preview: { host:"127.0.0.1", port:0 }, build: { outDir:directory } });
let browser;
try {
  browser = await chromium.launch({ channel: "msedge" });
  const page = await browser.newPage({ reducedMotion:"reduce", viewport:{ width:1100, height:690 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    const items = Array.from({ length:1000 }, (_, i) => ({
      id: String(i), revision:"1", versionKey:null, name:"Study " + i, kind:"组件",
      technology:["HTML"], tags:["山水"], lastEdited:"", status:"待核验", favorite:false,
      rating:null, license:"", notionUrl:"", originalUrl:null
    }));
    window.isTauri = true;
    window.__TAURI_INTERNALS__ = {
      metadata:{ currentWindow:{ label:"main" } }, transformCallback:() => 1,
      async invoke(cmd,args) {
        if (cmd === "read_library") return { items };
        if (cmd === "read_setting") return localStorage.getItem(args.key);
        if (cmd === "save_setting") { localStorage.setItem(args.key,args.value); return; }
        if (cmd === "read_asset_details") return [];
        if (cmd === "read_continuity") return {base:null,personal:{text:"",revision:null,enabled:false},project:null};
        if (cmd === "read_package") return JSON.parse(sessionStorage.getItem("pack"));
        if (cmd === "save_record" && args.files) {
          sessionStorage.setItem("pack", JSON.stringify(args.files));
          const entry = { ...args.entry, versionKey:"imported", revision:"1" };
          items.unshift(entry);
          return entry;
        }
        if (cmd === "save_record") {
          const entry = { ...args.entry, revision:"2" };
          items[Number(entry.id)] = entry;
          return entry;
        }
        if (cmd.endsWith("|listen")) return 1;
        return null;
      }
    };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  });
  await page.goto(server.resolvedUrls.local[0]);
  await expect(page).toHaveTitle("Velora");
  await expect(page.locator(".studio-titlebar button")).toHaveCount(3);
  await page.locator("[data-enter-gallery]").click();
  await expect(page.getByRole("heading",{name:"Study 0",exact:true})).toBeVisible();
  const count = await page.locator("article.asset-card").count();
  assert(count > 0 && count < 80, "Offscreen records must not all be mounted: " + count);
  const button = name => page.getByRole("button", { name, exact:true });
  const escape = () => page.keyboard.press("Escape");
  const filters = button("筛选和排序");
  await filters.click();
  await button("列表").click();
  await escape();
  const cards = page.locator("article.asset-card");
  for (const width of [920, 1380]) {
    await page.setViewportSize({ width, height:580 });
    await expect.poll(() => cards.evaluateAll(([a,b]) => {
      const first = a.getBoundingClientRect(), second = b.getBoundingClientRect();
      return first.left === second.left && first.bottom <= second.top;
    }), { message: "List cards must occupy separate rows after a layout change" }).toBe(true);
    await cards.first().getByLabel("更多操作").click();
    await expect(page.getByRole("menu")).toBeVisible();
    await escape();
    await expect(page.getByRole("menu")).toBeHidden();
  }
  await cards.first().locator("h3").press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("dialog").getByRole("heading", {name:"Study 1", exact:true})).toBeVisible();
  await escape();
  await expect(cards.nth(1).locator("h3")).toBeFocused();
  for (const i of [0, 1]) await cards.nth(i).locator("h3").click({ modifiers:["Control"] });
  await filters.click();
  await button("排序").click();
  await escape();
  await expect(button("排序")).toBeFocused();
  await escape();
  await expect(filters).toBeFocused();
  await expect(button("整理 2 项")).toBeVisible();
  await escape();
  const collect = button("收集素材");
  await collect.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await escape();
  await expect(collect).toBeFocused();
  await page.keyboard.press("Control+k");
  await page.locator(".gallery-search input").fill("山水 999");
  const card = page.locator("article.asset-card");
  await expect(card).toHaveCount(1);
  await expect(card.locator("h3")).toHaveText("Study 999");
  await card.getByLabel("收藏",{exact:true}).click();
  await expect(card.getByLabel("取消收藏")).toBeVisible();
  await card.click();
  await expect(page.locator(".detail-lightbox[open]")).toBeVisible();
  assert.equal(await page.locator(".cover-zoom[open]").count(),0);
  await page.keyboard.press("Escape");
  await expect(page.locator(".detail-lightbox[open]")).toHaveCount(0);
  await page.locator(".gallery-search input").fill("");
  await collect.click();
  const dialog = page.getByRole("dialog", { name:"收集素材" });
  await dialog.getByRole("button", { name:"文件", exact:true }).click();
  await dialog.getByLabel("收集文件", { exact:true }).setInputFiles({
    name:"示例.zip", mimeType:"application/zip",
    buffer:Buffer.from(zipSync({
      "示例/index.html":strToU8('<!doctype html><style media="print">body{color:red}</style><img srcset="图片/示例.svg 1x">'),
      "示例/图片/示例.svg":strToU8('<svg xmlns="http://www.w3.org/2000/svg" width="42" height="24"/>'),
    })),
  });
  await dialog.getByRole("textbox", { name:"名称" }).fill("离线示例");
  await dialog.getByRole("button", { name:"保存到画廊" }).click();
  await page.getByRole("heading", { name:"离线示例", exact:true }).click({ button:"right" });
  await page.getByRole("menuitem", { name:"查看代码" }).click();
  const code = page.getByRole("dialog", { name:"组件代码" }).locator("pre");
  await expect(code).toContainText('<style media="print">');
  await expect(code).toContainText('srcset="data:image/svg+xml;base64,');
  await escape();
  await button("同步设置").click();
  await expect(page.getByRole("group", { name:"本机备份" })).toBeVisible();
  await escape();
  await button("Agent").click();
  await expect(button("先设置模型")).toBeVisible();
  await button("选择模型").click();
  await expect(page.getByRole("dialog", { name:"设置" }).getByLabel("API 地址")).toBeVisible();
  await button("返回").click();
  await expect(button("先设置模型")).toBeVisible();
  assert.deepEqual(errors,[]);
  assert.equal(frontendDigest(directory), digest, "Frontend changed during the Edge check");
  if (receipt) {
    assert.equal(publicSourceTree(), source, "Public sources changed during the Edge check");
    await writeFile(receipt, JSON.stringify({ check:"edge-smoke", directory, source, digest }), { flag:"wx" });
  }
  console.log("Velora gallery smoke passed. Mounted",count,"of 1000 cards.");
} finally {
  await browser?.close();
  await server.close();
}
