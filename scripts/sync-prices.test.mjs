import { describe, expect, it } from "vitest";
import catalog from "../data/models.json";
import { rewriteCopy } from "./lib/copy-rewrite.mjs";
import { diffModel } from "./sync-prices.mjs";

const model = (id) => structuredClone(catalog.models.find((m) => m.id === id));

describe("daily reconciliation", () => {
  it("never treats a price pair as a model identifier, even within the changed record", () => {
    const gpt = model("gpt-5-6");
    gpt.i18n.en.tagline = "GPT-5.6 — $4.00/$20.00 per 1M tokens";
    gpt.i18n.en.description = "GPT-5.6 is priced at $4.00 input / $20.00 output per 1M tokens. Opus 5.5 ($4.00/$20.00).";
    gpt.i18n.zh.description = "GPT-5.6 定价为输入 $4.00 / 输出 $20.00（每 1M token）。Opus 5.5（$4.00/$20.00）。";
    const sonnet = model("claude-sonnet-5-5");
    const original = structuredClone(sonnet);
    const before = { input: 4, output: 20, cachedInput: 0.4 };
    const after = { input: 5, output: 30, cachedInput: 0.5 };
    const result = rewriteCopy([{ model: gpt, before, after }], [gpt, sonnet]);
    expect(result.rewritten).toEqual([gpt.id]);
    expect(sonnet).toEqual(original);
    for (const lang of ["en", "zh"]) {
      expect(sonnet.i18n[lang].description).toContain("$4.00/$20.00");
      expect(gpt.i18n[lang].description).toContain("$4.00/$20.00");
      expect(gpt.i18n[lang].description).toContain("$30.00");
    }
    expect(gpt.i18n.en.tagline).toContain("$5.00/$30.00");
  });

  it("does not overwrite total context with the registry input cap or re-price retired models", () => {
    const astra = model("gpt-6-3-astra");
    expect(astra.limits).toMatchObject({ contextWindow: 1050000, maxInput: 922000 });
    expect(diffModel(astra, { max_input_tokens: 922000 }, "2026-12-12")).toEqual([]);
    expect(diffModel(model("gpt-5-mini"), { max_input_tokens: 272000, input_cost_per_token: 1 }, "2026-12-12")).toEqual([]);
  });

  it("changes all five Gemini text rates together on Jan 1, not early or a second time", () => {
    const flash = model("gemini-3-6-flash");
    expect(flash.deprecatedAt).toBeNull();
    expect(flash.status).toBe("legacy");
    flash.pricing = { ...flash.pricing, input: 0.75, output: 3.75, cachedInput: 0.075, batchInput: 0.375, batchOutput: 1.875 };
    const early = { input_cost_per_token: 1.5e-6, output_cost_per_token: 7.5e-6 };
    const late = { input_cost_per_token: 0.75e-6, output_cost_per_token: 3.75e-6 };
    expect(diffModel(flash, early, "2026-12-31")).toEqual([]);
    const changes = diffModel(flash, late, "2027-01-01");
    expect(changes.map((c) => c.to)).toEqual([1.5, 7.5, 0.15, 0.75, 3.75]);
    expect(changes.every((c) => c.scheduled)).toBe(true);
    for (const c of changes) flash.pricing[c.field.split(".")[1]] = c.to;
    expect(diffModel(flash, late, "2027-01-02")).toEqual([]);
    const other = diffModel(flash, { input_cost_per_token: 12e-6 }, "2027-01-02");
    expect(other[0].scheduled).toBeUndefined();
  });
});
