import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { chromium } from "playwright";

const here = fileURLToPath(new URL(".", import.meta.url));
const ext = join(here, "..", "src");

// Content scripts don't run on file:// by default, so serve fixtures over http.
const server = createServer(async (req, res) => {
	try {
		const body = await readFile(join(here, "fixtures", req.url.replace(/^\//, "")));
		res.writeHead(200, { "content-type": "text/html" }).end(body);
	} catch {
		res.writeHead(404).end();
	}
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = (f) => `http://127.0.0.1:${server.address().port}/${f}`;

const context = await chromium.launchPersistentContext("", {
	channel: "chromium",
	args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
});
const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));

const openPages = [];
async function newPage(fixture, { colorScheme = "light", reducedMotion = "no-preference" } = {}) {
	const page = await context.newPage();
	openPages.push(page);
	await page.emulateMedia({ colorScheme, reducedMotion });
	page.errors = [];
	page.on("pageerror", (e) => page.errors.push(e));
	await page.goto(url(fixture));
	await page.locator("#omni-extension").waitFor({ state: "attached", timeout: 5000 }); // wait for Omni to inject
	return page;
}

export async function openOmni(page) {
	const target = page.url();
	await sw.evaluate(async (u) => {
		const [tab] = await chrome.tabs.query({ url: u });
		await chrome.tabs.sendMessage(tab.id, { request: "open-omni" });
	}, target);
	await page.locator("#omni-host").waitFor({ state: "attached", timeout: 3000 });
	await page.locator("#omni-extension input").waitFor({ state: "visible", timeout: 3000 });
	// Omni focuses its input 100 ms after showing it; typing earlier would go to the page
	await page.waitForFunction(() => document.getElementById("omni-host").shadowRoot.activeElement?.tagName === "INPUT", null, { timeout: 3000 });
}

const style = (loc, prop) => loc.evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), prop);

const tests = {
	async isolation_hostile_css() {
		const page = await newPage("hostile.html");
		await openOmni(page);
		await assert.doesNotReject(page.locator("#omni").waitFor({ state: "visible", timeout: 2000 }));
		assert.ok(!(await style(page.locator("#omni-extension input"), "font-family")).includes("Comic Sans"));
		assert.notEqual(await style(page.locator(".omni-item-name").first(), "color"), "rgb(255, 0, 0)");
		await page.close();
	},
	async no_style_leak() {
		const manifest = JSON.parse(await readFile(join(ext, "manifest.json"), "utf8"));
		assert.ok(manifest.content_scripts.every((cs) => !cs.css), "content.css must not be injected into pages");
	},
	async delegation_works() {
		const page = await newPage("plain.html");
		await openOmni(page);
		await page.keyboard.type("Pin");
		await page.waitForTimeout(300);
		const names = await page.locator(".omni-item-name:visible").allTextContents();
		assert.ok(names.some((n) => n.includes("Pin")), `no Pin row in ${JSON.stringify(names)}`);
		const active = page.locator(".omni-item-active").first();
		await active.hover();
		await active.click();
		await page.waitForTimeout(300);
		assert.deepEqual(page.errors.map(String), []);
		await page.close();
	},
	async title_is_text() {
		await newPage("evil-title.html");
		const page = await newPage("plain.html");
		await openOmni(page);
		const names = await page.locator(".omni-item-name").allTextContents();
		assert.ok(names.some((n) => n.includes("<img src=x")), "evil title should render as literal text");
		assert.equal(await page.evaluate(() => window.__pwned), undefined);
		const handlers = await page.evaluate(() => document.getElementById("omni-host").shadowRoot.querySelectorAll("[onerror],[onload]").length);
		assert.equal(handlers, 0, "no inline event-handler attributes in Omni rows");
	},
	async esc_closes() {
		const page = await newPage("plain.html");
		await openOmni(page);
		await page.keyboard.press("Escape");
		await page.waitForTimeout(300);
		assert.match(await page.locator("#omni-extension").getAttribute("class"), /omni-closing/);
		await page.close();
	},
};

const only = process.argv.slice(2).filter((a) => !a.startsWith("--"));
let failed = 0;
for (const [name, fn] of Object.entries(tests)) {
	if (only.length && !only.includes(name)) continue;
	try {
		await fn();
		console.log(`PASS ${name}`);
	} catch (e) {
		failed++;
		console.log(`FAIL ${name}: ${process.env.VERBOSE ? e.stack : e.message.split("\n")[0]}`);
	} finally {
		await Promise.all(openPages.splice(0).map((p) => p.close()));
	}
}
await context.close();
server.close();
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
