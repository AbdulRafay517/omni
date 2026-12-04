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
		const body = await readFile(join(here, "fixtures", req.url.replace(/^\//, "").split("?")[0]));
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
let sw = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
const extUrl = (path) => new URL(path, sw.url()).href;

const openPages = [];
let pageSeq = 0;
async function newPage(fixture, { colorScheme = "light", reducedMotion = "no-preference" } = {}) {
	const page = await context.newPage();
	openPages.push(page);
	await page.emulateMedia({ colorScheme, reducedMotion });
	page.errors = [];
	page.on("pageerror", (e) => page.errors.push(e));
	await page.goto(`${url(fixture)}?p=${pageSeq++}`); // unique URL so openOmni targets exactly this tab
	await page.locator("#omni-extension").waitFor({ state: "attached", timeout: 5000 }); // wait for Omni to inject
	return page;
}

// Fire the shortcut's message without waiting for anything (what a fast typist experiences)
async function sendOpen(page) {
	await sw.evaluate(async (u) => {
		const [tab] = await chrome.tabs.query({ url: u });
		await chrome.tabs.sendMessage(tab.id, { request: "open-omni" });
	}, page.url());
}
const omniValue = (page) => page.evaluate(() => document.getElementById("omni-host").shadowRoot.querySelector("input").value);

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
	async theme_follows_system() {
		for (const [colorScheme, accent] of [["dark", "#4cc2ff"], ["light", "#005fb8"]]) {
			const page = await newPage("plain.html", { colorScheme });
			await openOmni(page);
			assert.equal((await style(page.locator("#omni-extension"), "--accent")).trim().toLowerCase(), accent, colorScheme);
		}
	},
	async fluent_shape() {
		const page = await newPage("plain.html");
		await openOmni(page);
		assert.equal(await style(page.locator("#omni"), "border-radius"), "8px");
		assert.match(await style(page.locator("#omni-extension input"), "font-family"), /^"Segoe UI Variable Text"/);
		assert.notEqual(await style(page.locator("#omni"), "backdrop-filter"), "none");
	},
	async motion() {
		const page = await newPage("plain.html");
		await openOmni(page);
		assert.equal(await style(page.locator("#omni"), "transition-duration"), "0.167s");
		const reduced = await newPage("plain.html", { reducedMotion: "reduce" });
		await openOmni(reduced);
		assert.equal(await style(reduced.locator("#omni"), "transition-duration"), "0s");
	},
	async no_inter() {
		const css = await readFile(join(ext, "content.css"), "utf8");
		assert.doesNotMatch(css, /font-family:\s*"?Inter/);
		await assert.rejects(readFile(join(ext, "assets", "Inter-Regular.ttf")));
	},
	async page_hotkeys_not_triggered() {
		const page = await newPage("hotkeys.html");
		await openOmni(page);
		await page.keyboard.type("kkk");
		await page.waitForTimeout(200);
		assert.equal(await page.evaluate(() => window.__hotkeys), 0, "typing in Omni must not fire the page's shortcuts");
	},
	async newtab_autoopens() {
		const page = await context.newPage();
		openPages.push(page);
		page.errors = [];
		page.on("pageerror", (e) => page.errors.push(e));
		await page.goto(extUrl("newtab.html"));
		await page.locator("#omni-extension input").waitFor({ state: "visible", timeout: 3000 });
		await page.waitForTimeout(300);
		assert.deepEqual(page.errors.map(String), []);
	},
	async type_right_after_open() {
		const page = await newPage("plain.html");
		await sendOpen(page);
		await page.waitForTimeout(30);
		await page.keyboard.type("Pin");
		assert.equal(await omniValue(page), "Pin");
		await page.waitForTimeout(300); // actions arrive after the keystrokes
		const names = await page.locator(".omni-item-name:visible").allTextContents();
		assert.ok(names.length && names.every((n) => n.toLowerCase().includes("pin")), `list not filtered: ${JSON.stringify(names)}`);
	},
	async focus_wins_over_page_stealer() {
		const page = await newPage("focus-stealer.html");
		await sendOpen(page);
		await page.waitForTimeout(400);
		await page.keyboard.type("abc");
		assert.equal(await omniValue(page), "abc");
		assert.equal(await page.locator("#page-input").inputValue(), "");
	},
	async esc_closes() {
		const page = await newPage("plain.html");
		await openOmni(page);
		await page.keyboard.press("Escape");
		await page.waitForTimeout(300);
		assert.match(await page.locator("#omni-extension").getAttribute("class"), /omni-closing/);
		await page.close();
	},
	async inject_into_open_tab() {
		// what onInstalled runs for every open tab after install/update
		const page = await newPage("plain.html");
		const target = page.url();
		const error = await sw.evaluate(async (u) => {
			const [tab] = await chrome.tabs.query({ url: u });
			try { injectIntoTab(tab); return null; } catch (e) { return String(e); }
		}, target);
		assert.equal(error, null);
		await page.waitForFunction(() => document.querySelectorAll("#omni-host").length === 2, null, { timeout: 3000 });
	},
};

if (process.argv.includes("--screens")) {
	const { mkdir } = await import("node:fs/promises");
	await mkdir(join(here, "out"), { recursive: true });
	for (const colorScheme of ["light", "dark"]) {
		const page = await newPage("busy.html", { colorScheme });
		await page.setViewportSize({ width: 1100, height: 720 });
		await openOmni(page);
		await page.keyboard.press("ArrowDown"); // show the selection pill
		await page.mouse.move(0, 0);
		await page.waitForTimeout(400);
		await page.screenshot({ path: join(here, "out", `${colorScheme}.png`) });
		console.log(`saved out/${colorScheme}.png`);
	}
	await context.close();
	server.close();
	process.exit(0);
}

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
