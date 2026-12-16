import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { preview } from "vite";

const {separateLinks, displayTitle} = await import("../src/features/gallery/resourceLinks.ts");
const mixed = separateLinks("https://x.com/example/status/123?s=20 参考右侧按钮", ["https://twitter.com/example/status/123"]);
assert.equal(mixed.urls.length,1);
assert.equal(mixed.brief,"参考右侧按钮");
assert.equal(displayTitle("x.com",mixed.urls),"");

const load = createRequire(resolve(process.env.VELORA_SMOKE_TOOLS || "tests", "package.json"));
const { chromium, expect } = load("@playwright/test");
const server = await preview({ configFile: false, logLevel: "error",
  preview: { host:"127.0.0.1", port:0 }, build: { outDir:process.argv[2] || "dist" } });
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
  assert.deepEqual(errors,[]);
  console.log("Velora gallery smoke passed. Mounted",count,"of 1000 cards.");
} finally {
  await browser?.close();
  await server.close();
}
