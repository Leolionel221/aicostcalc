import { describe, it, expect } from "vitest";
import catalog from "@/data/models.json";
import { buildFAQs } from "./faq";
import { faqJsonLd, reportPriceUrl } from "./seo";
import { resolveBlogTokens } from "./blog-tokens";
import type { ModelsData } from "./types";

const get = (id: string) => (catalog as ModelsData).models.find((m) => m.id === id)!;

describe("published rates and limits", () => {
  it.each([
    ["gpt-5-mini", "$0.025"],
    ["deepseek-v4-flash", "$0.006"],
  ])("keeps %s sub-cent precision in FAQs, schema, Markdown and corrections", (id, rate) => {
    const model = get(id);
    expect(buildFAQs(model).map((f) => f.a).join(" ")).toContain(rate);
    expect(JSON.stringify(faqJsonLd(model))).toContain(rate);
    expect(resolveBlogTokens(`{{cached:${id}}}`)).toBe(rate);
    expect(new URL(reportPriceUrl(model)).searchParams.get("body")).toContain(rate);
  });

  it("formats Batch without cent rounding and distinguishes maximum input from total context", () => {
    const model = structuredClone(get("gemini-3-6-flash"));
    model.pricing.batchInput = 0.375;
    model.pricing.batchOutput = 1.875;
    expect(JSON.stringify(faqJsonLd(model))).toContain("$0.375 input / $1.875 output");
    const text = JSON.stringify(faqJsonLd(get("gpt-6-3-astra")));
    expect(text).toContain("1.05M token context window");
    expect(text).toContain("Maximum input: 922K");
    expect(resolveBlogTokens("{{ctx:gpt-6-3-astra}}")).toBe("1.05M");
  });
});
