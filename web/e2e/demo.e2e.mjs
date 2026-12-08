// End-to-end run of the demo build in Chrome: two people in two tabs, the way a real team would use it.
// npm run build:demo && npx serve dist -l 5199   (any static server)
// npx playwright install chromium && node e2e/demo.e2e.mjs [url]
import { chromium } from "playwright";
const base = process.argv[2] ?? "http://localhost:5199/";
const out = process.env.SHOTS ?? "e2e/shots";
await import("node:fs").then((fs) => fs.mkdirSync(out, { recursive: true }));
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
const watch = (p, n) => { p.on("pageerror", (e) => errors.push(`${n}: ${e.message}`)); p.on("console", (m) => m.type() === "error" && errors.push(`${n} console: ${m.text()}`)); };
const step = (s) => console.log("✓", s);

const a = await ctx.newPage(); watch(a, "elena");
await a.goto(base); await a.evaluate(() => localStorage.clear()); await a.reload();
await a.click(".demo-user >> nth=0"); await a.waitForSelector(".kpi.hero");
step("Elena signs in, dashboard loads");

// drag the first Lead card to Qualified
await a.click('.sidebar a:has-text("Pipeline")'); await a.waitForSelector(".deal-card");
const lead = a.locator('[aria-label="Lead column"] .deal-card').first();
const title = (await lead.locator("strong, h3, .title").first().textContent().catch(() => null)) ?? (await lead.textContent());
const qualifiedBefore = await a.locator('[aria-label="Qualified column"] .deal-card').count();
await lead.dragTo(a.locator('[aria-label="Qualified column"]'));
await a.waitForFunction((n) => document.querySelectorAll('[aria-label="Qualified column"] .deal-card').length === n + 1, qualifiedBefore);
step(`drag & drop moved a deal Lead → Qualified (${title.trim().slice(0, 30)})`);

// second tab: Marco sees the board; both open the same deal
const b = await ctx.newPage(); watch(b, "marco-tab");
await b.goto(base + "#pipeline"); await b.waitForSelector(".deal-card");
const card = a.locator('[aria-label="Negotiation column"] .deal-card').first();
await card.click(); await a.waitForSelector(".drawer .stage-steps");
const dealHash = await a.evaluate(() => location.hash);
await b.evaluate((h) => { location.hash = h; }, dealHash); await b.waitForSelector(".drawer .stage-steps");
await a.screenshot({ path: `${out}/deal-drawer.png` });
// Elena starts editing (dirty), the other tab saves first
await a.fill('.drawer label:has-text("Value") input', "77000");
await b.fill('.drawer label:has-text("Title") input', "Renamed in the other tab");
await b.click('.drawer button:has-text("Save changes")'); await b.waitForSelector('.drawer button:has-text("Saved")');
await a.click('.drawer button:has-text("Save changes")');
await a.waitForSelector(".conflict");
await a.screenshot({ path: `${out}/conflict.png` });
const conflictText = await a.textContent(".conflict");
if (!conflictText.includes("Renamed in the other tab")) throw new Error("conflict banner doesn't show the other change: " + conflictText);
await a.click('.conflict button.primary');
await a.waitForSelector(".conflict", { state: "detached" });
const v = await a.inputValue('.drawer label:has-text("Value") input');
const t = await a.inputValue('.drawer label:has-text("Title") input');
if (t !== "Renamed in the other tab" || v !== "77000") throw new Error(`merge lost a change: ${t} / ${v}`);
await a.waitForSelector('.drawer button:has-text("Saved")');
step(`409 conflict shown and merged (their title "${t}", my value ${v})`);

// add an activity in the drawer
await a.fill('.quick-add input[placeholder]', "Send the signed contract");
await a.click('.quick-add button.primary, .quick-add button:has-text("Add")');
await a.waitForSelector('.activity-list li:has-text("Send the signed contract")');
step("activity added from the deal drawer");
await a.keyboard.press("Escape");
await a.waitForSelector(".drawer", { state: "detached" });

// live: the other tab moves a deal, Elena's board follows without reload
await b.keyboard.press("Escape").catch(() => {});
await b.evaluate(() => { location.hash = "pipeline"; }); await b.waitForSelector(".deal-card");
await a.waitForSelector('[aria-label="Won column"] .deal-card');
const wonBefore = await a.locator('[aria-label="Won column"] .deal-card').count();
await b.locator('[aria-label="Negotiation column"] .deal-card').first().dragTo(b.locator('[aria-label="Won column"]'));
await a.waitForFunction((n) => document.querySelectorAll('[aria-label="Won column"] .deal-card').length === n + 1, wonBefore, { timeout: 5000 });
step("a move in the other tab appears live on Elena's board");
await a.screenshot({ path: `${out}/pipeline-live.png` });

// search palette
await a.keyboard.press("Control+k"); await a.waitForSelector(".palette input");
await a.keyboard.type("kyiv"); await a.waitForSelector('.palette li:has-text("Kyiv Coffee Lab")');
await a.screenshot({ path: `${out}/search.png` });
await a.keyboard.press("Enter"); await a.waitForSelector('.drawer:has-text("Kyiv Coffee Lab")');
await a.screenshot({ path: `${out}/company.png` });
step("Ctrl+K search opens the company");
await a.keyboard.press("Escape");

// tasks
await a.click('.sidebar a:has-text("Tasks")'); await a.waitForSelector(".task-add");
await a.fill('.task-add input[aria-label="Subject"]', "Prepare Q1 plan");
await a.click('.task-add button.primary');
await a.waitForSelector('.task-list li:has-text("Prepare Q1 plan")');
await a.locator('.task-list li:has-text("Prepare Q1 plan") input[type="checkbox"]').check();
step("task added and ticked off");

// team invite
await a.click('.sidebar a:has-text("Team")'); await a.waitForSelector("table");
await a.fill('input[placeholder="name@company.com"]', "nadia@aurora.example");
await a.click('button:has-text("Create invite link")'); await a.waitForSelector(".invite-link code");
const link = await a.textContent(".invite-link code");
step("invite link created: " + link.slice(0, 60));
await a.screenshot({ path: `${out}/team.png`, fullPage: true });

// contacts import
await a.click('.sidebar a:has-text("Contacts")'); await a.waitForSelector("table");
await a.click('button:has-text("Import CSV")'); await a.waitForSelector("textarea");
await a.fill("textarea", "first_name,last_name,email,company\nNadia,Kovalenko,nadia@aurora.example,Helios Solar\n,Missing,x@y.example,\n");
await a.click('.modal button.primary'); await a.waitForSelector(".import-result");
await a.screenshot({ path: `${out}/import.png` });
step("CSV import: " + (await a.textContent(".import-result")).replace(/\s+/g, " ").slice(0, 80));
await a.keyboard.press("Escape");

// audit log has the story
await a.click('.sidebar a:has-text("Audit log")'); await a.waitForSelector(".audit li");
await a.screenshot({ path: `${out}/audit.png` });
step("audit log: " + (await a.locator(".audit li").first().textContent()).replace(/\s+/g, " ").slice(0, 80));

// Sofia (rep) can't edit someone else's deal
await b.close();
const r = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage(); watch(r, "sofia");
await r.goto(base); await r.click(".demo-user >> nth=2"); await r.waitForSelector(".kpi");
await r.evaluate(() => { location.hash = "pipeline"; }); await r.waitForSelector(".deal-card");
const locked = r.locator('.deal-card:not([draggable="true"])').first();
await locked.click(); await r.waitForSelector(".drawer .deal-layout");
const note = await r.textContent(".drawer");
if (!/can edit this deal/.test(note)) throw new Error("rep can edit a foreign deal");
if (await r.locator('.sidebar a:has-text("Audit log")').count()) throw new Error("rep sees the audit log");
step("Sofia (rep) sees other deals read-only and no audit log");

// keyboard: Alt+→ moves a focused card one stage on
await a.bringToFront();
await a.click('.sidebar a:has-text("Pipeline")'); await a.waitForSelector('[aria-label="Lead column"] .deal-card');
const leadCount = await a.locator('[aria-label="Lead column"] .deal-card').count();
await a.locator('[aria-label="Lead column"] .deal-card').first().focus();
await a.keyboard.press("Alt+ArrowRight");
await a.waitForFunction((n) => document.querySelectorAll('[aria-label="Lead column"] .deal-card').length === n - 1, leadCount);
step("keyboard: Alt+→ moved a card to the next stage");

// phone layout
const m = await (await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })).newPage(); watch(m, "phone");
await m.goto(base); await m.click(".demo-user >> nth=1"); await m.waitForSelector(".kpi");
await m.screenshot({ path: `${out}/phone-dashboard.png`, fullPage: true });
const overflow = await m.evaluate(() => document.documentElement.scrollWidth - innerWidth);
await m.evaluate(() => { location.hash = "pipeline"; }); await m.waitForSelector(".move-select");
const proposalBefore = await m.locator('[aria-label="Proposal column"] .deal-card').count();
const proposalId = await m.locator('[aria-label="Proposal column"]').evaluate((el) => el.getAttribute("aria-label"));
const firstSelect = m.locator('[aria-label="Lead column"] .move-select').first();
const target = await firstSelect.locator("option", { hasText: "Move to Proposal" }).getAttribute("value");
await firstSelect.selectOption(target);
await m.waitForFunction((n) => document.querySelectorAll('[aria-label="Proposal column"] .deal-card').length === n + 1, proposalBefore);
await m.screenshot({ path: `${out}/phone-pipeline.png` });
step(`phone: a card moved by its stage picker (${proposalId})`);
step(`phone layout, horizontal overflow ${overflow}px`);

await browser.close();
if (errors.length) { console.error("console errors:\n" + errors.join("\n")); process.exit(1); }
console.log("all good, no console errors");
