import { describe, it, expect } from "vitest";
import { findUnpairedClasses, isUnpaired } from "../../../scripts/check-dark-pairs.mjs";

/**
 * WEB-UX-082 AC4. scripts/check-dark-pairs.mjs ratchets public className
 * strings that set text-gray-700/800/900 or bg-white with no dark: pair. Every
 * case that is let through sits beside one that is flagged, so a scanner that
 * stopped matching anything would fail here rather than pass quietly.
 */
const scan = (source: string): number[] => findUnpairedClasses(source, "fixture.tsx");

describe("findUnpairedClasses", () => {
  it("flags the restaurant-detail heading that measured 1.07:1 in dark mode", () => {
    expect(scan(`<h2 className="text-2xl font-bold text-gray-900">Restaurant Details</h2>`)).toEqual([1]);
    expect(scan(`<p className="text-gray-700 leading-relaxed">{d}</p>`)).toEqual([1]);
    expect(scan(`<p className="text-gray-800">x</p>`)).toEqual([1]);
    expect(scan(`<input className="w-full bg-white border-0" />`)).toEqual([1]);
  });

  it("accepts the same class with a dark: pair for that property", () => {
    expect(scan(`<h2 className="text-gray-900 dark:text-gray-100">x</h2>`)).toEqual([]);
    expect(scan(`<div className="bg-white dark:bg-card">x</div>`)).toEqual([]);
    expect(scan(`<div className="bg-white dark:md:bg-card">x</div>`)).toEqual([]);
    // dark:bg-white is a pair: it says the surface is white on purpose.
    expect(scan(`<div className="bg-white dark:bg-white p-4">qr</div>`)).toEqual([]);
  });

  it("wants the pair for the same property, not any dark: class", () => {
    expect(scan(`<div className="bg-white dark:text-gray-100">x</div>`)).toEqual([1]);
    expect(scan(`<p className="text-gray-900 dark:bg-card">x</p>`)).toEqual([1]);
    expect(scan(`<p className="text-gray-900 bg-white dark:bg-card">x</p>`)).toEqual([1]);
    expect(scan(`<p className="text-gray-900 bg-white dark:bg-card dark:text-white">x</p>`)).toEqual([]);
  });

  it("reads every string in one className, so a cn() pair counts", () => {
    expect(scan(`<div className={cn("bg-white p-2", on && "dark:bg-card")} />`)).toEqual([]);
    expect(scan(`<div className={cn("bg-white p-2", on && "ring-2")} />`)).toEqual([1]);
    expect(scan("<div className={`bg-white ${on ? 'dark:bg-card' : ''}`} />")).toEqual([]);
    expect(scan("<div className={`bg-white ${on ? 'ring-2' : ''}`} />")).toEqual([1]);
  });

  it("checks class strings outside a className one literal at a time", () => {
    expect(scan(`const variants = { light: "bg-white text-sm", dark: "bg-card" };`)).toEqual([1]);
    expect(scan(`const variants = { light: "bg-white dark:bg-card text-sm" };`)).toEqual([]);
  });

  it("ignores tokens that only look alike", () => {
    expect(scan(`<div className="bg-white/10 text-gray-600 hover:bg-white" />`)).toEqual([]);
    expect(scan(`<div className="text-gray-900/50 md:text-gray-800/40" />`)).toEqual([]);
    expect(scan(`<div className="bg-white text-gray-600" />`)).toEqual([1]);
  });

  it("ignores a class named in a comment", () => {
    expect(scan(`// the list was bg-white with text-gray-900\nconst a = 1;`)).toEqual([]);
    expect(scan(`/* bg-white */ const s = "bg-white";`)).toEqual([1]);
  });

  it("reports the line of each offending group", () => {
    const src = [`<div>`, `  <h2 className="text-gray-900">a</h2>`, `  <p className="text-foreground">b</p>`, `  <span className="bg-white">c</span>`, `</div>`].join("\n");
    expect(scan(src)).toEqual([2, 4]);
  });
});

describe("isUnpaired", () => {
  it("splits on quotes and template braces as well as spaces", () => {
    expect(isUnpaired(`"bg-white"`)).toBe(true);
    expect(isUnpaired("${x}bg-white${y}")).toBe(true);
    expect(isUnpaired(`"bg-white" "dark:bg-card"`)).toBe(false);
  });
});
