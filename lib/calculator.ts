import type {
  CalculationOptions,
  CostBreakdown,
  CostComparison,
  Model,
  ModelPricing,
  MonthlyEstimate,
} from "./types";

const TOKENS_PER_MILLION = 1_000_000;

function priceFor(tokens: number, perMillion: number): number {
  return (tokens / TOKENS_PER_MILLION) * perMillion;
}

/**
 * Choose a tier before splitting out cache hits, and never multiply only the
 * excess tokens. Only models with published tiers opt in (see provider sources
 * in models.json). Missing cache / Batch prices are not free tokens.
 */
export function pricingFor(model: Model, inputTokens: number): ModelPricing {
  const p = model.pricing;
  const tier = p.longContext;
  if (!tier || inputTokens <= tier.aboveInputTokens) return p;

  const { inputMultiplier: input, outputMultiplier: output } = tier;
  return {
    ...p,
    input: p.input * input,
    output: p.output * output,
    cachedInput: tier.cachedReads === false || p.cachedInput === null ? null : p.cachedInput * input,
    cacheWrite: p.cacheWrite === null ? null : p.cacheWrite * input,
    batchInput: !tier.batch || p.batchInput === null ? null : p.batchInput * input,
    batchOutput: !tier.batch || p.batchOutput === null ? null : p.batchOutput * output,
  };
}

export function calculateStandard(
  inputTokens: number,
  outputTokens: number,
  model: Model,
): CostBreakdown {
  const pricing = pricingFor(model, inputTokens);
  const inputCost = priceFor(inputTokens, pricing.input);
  const outputCost = priceFor(outputTokens, pricing.output);
  return { inputCost, outputCost, totalCost: inputCost + outputCost };
}

export function calculateCached(
  inputTokens: number,
  outputTokens: number,
  model: Model,
  cachedPortion: number,
): CostBreakdown | null {
  const pricing = pricingFor(model, inputTokens);
  if (pricing.cachedInput === null) return null;
  const clampedPortion = Math.max(0, Math.min(1, cachedPortion));
  const cachedTokens = inputTokens * clampedPortion;
  const uncachedTokens = inputTokens - cachedTokens;
  const inputCost =
    priceFor(uncachedTokens, pricing.input) +
    priceFor(cachedTokens, pricing.cachedInput);
  const outputCost = priceFor(outputTokens, pricing.output);
  return { inputCost, outputCost, totalCost: inputCost + outputCost };
}

export function calculateBatch(
  inputTokens: number,
  outputTokens: number,
  model: Model,
): CostBreakdown | null {
  const pricing = pricingFor(model, inputTokens);
  if (pricing.batchInput === null || pricing.batchOutput === null) {
    return null;
  }
  const inputCost = priceFor(inputTokens, pricing.batchInput);
  const outputCost = priceFor(outputTokens, pricing.batchOutput);
  return { inputCost, outputCost, totalCost: inputCost + outputCost };
}

export function calculateCost(
  inputTokens: number,
  outputTokens: number,
  model: Model,
  options: CalculationOptions,
): CostBreakdown {
  if (options.batchEnabled && model.supports.batch) {
    const batch = calculateBatch(inputTokens, outputTokens, model);
    if (batch) return batch;
  }
  if (options.cachingEnabled && model.supports.caching) {
    const cached = calculateCached(
      inputTokens,
      outputTokens,
      model,
      options.cachedPortion,
    );
    if (cached) return cached;
  }
  return calculateStandard(inputTokens, outputTokens, model);
}

export function calculateComparison(
  inputTokens: number,
  outputTokens: number,
  model: Model,
  cachedPortion = 0.5,
): CostComparison {
  return {
    standard: calculateStandard(inputTokens, outputTokens, model),
    cached: calculateCached(inputTokens, outputTokens, model, cachedPortion),
    batch: calculateBatch(inputTokens, outputTokens, model),
  };
}

export function estimateMonthlyCost(
  costPerCall: number,
  callsPerDay: number,
): MonthlyEstimate {
  return {
    daily: costPerCall * callsPerDay,
    monthly: costPerCall * callsPerDay * 30,
    yearly: costPerCall * callsPerDay * 365,
  };
}
