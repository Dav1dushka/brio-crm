import { test } from "node:test";
import assert from "node:assert/strict";
import "./setup";
import { between, date, localInput, money, nextSlot } from "../src/lib";
import { parseCsv } from "../src/api/demo";

test("between() puts a dragged card between its neighbours", () => {
  assert.equal(between(undefined, undefined), 0);
  assert.equal(between(undefined, 5000), 4000);
  assert.equal(between(5000, undefined), 6000);
  assert.equal(between(1000, 2000), 1500);
  const p = between(1000, between(1000, 2000));
  assert.ok(p > 1000 && p < 1500);
});

test("money() formats cents, compact for big numbers", () => {
  assert.equal(money(540_000), "€5,400");
  assert.equal(money(12_345), "€123.45");
  assert.equal(money(13_440_000, "EUR", true), "€134k");
});

test("date() and localInput() use the local calendar day", () => {
  assert.equal(date("2026-09-03"), "3 Sep 2026");
  assert.equal(date(null), "—");
  assert.equal(localInput(new Date(2026, 0, 5, 9, 7)), "2026-01-05T09:07");
});

test("nextSlot() never suggests a time that has already passed", () => {
  assert.equal(nextSlot(false, new Date(2026, 4, 10, 9, 30)), "2026-05-10T15:00");
  assert.equal(nextSlot(false, new Date(2026, 4, 10, 17, 20)), "2026-05-10T18:00");
  assert.equal(nextSlot(false, new Date(2026, 4, 31, 23, 10)), "2026-06-01T10:00");
  assert.equal(nextSlot(true, new Date(2026, 4, 10, 9, 0)), "2026-05-11T10:00");
});

test("parseCsv() handles quotes, commas, newlines in cells and CRLF", () => {
  const rows = parseCsv('first_name,last_name,note\r\nAnna,"Ferri, Jr.","said ""hi""\nthen left"\r\nPaolo,Greco,\n');
  assert.deepEqual(rows, [
    ["first_name", "last_name", "note"],
    ["Anna", "Ferri, Jr.", 'said "hi"\nthen left'],
    ["Paolo", "Greco", ""],
  ]);
});
