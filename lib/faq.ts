import type { Model } from "./types";
import { formatContext, formatRate } from "./utils";

export interface FAQItem {
  q: string;
  a: string;
}

/**
 * Build the FAQ list for a model landing page.
 *
 * Lives here (not in the component) so the server can render matching
 * FAQPage JSON-LD from the exact same source. Google requires structured
 * data to match what the user actually sees; sharing this function is what
 * guarantees that, rather than a second hand-maintained copy.
 */
export function buildFAQs(model: Model): FAQItem[] {
  const inputPrice = `$${formatRate(model.pricing.input)}`;
  const outputPrice = `$${formatRate(model.pricing.output)}`;
  const ctx = `${formatContext(model.limits.contextWindow)}`;

  const tier = model.pricing.longContext;
  const scope = tier ? ` for up to ${formatContext(tier.aboveInputTokens)} input tokens` : "";
  const faqs: FAQItem[] = [
    {
      q: `How much does ${model.name} cost per API call?`,
      a: `${model.name} costs ${inputPrice} per 1M input tokens and ${outputPrice} per 1M output tokens${scope}. A typical chat call (1000 input + 500 output tokens) costs approximately $${(model.pricing.input / 1000 + model.pricing.output / 2000).toFixed(4)}. Use the calculator above to estimate your specific use case.`,
    },
    {
      q: `What's the context window of ${model.name}?`,
      a: `${model.name} supports a ${ctx} token context window with a max output of ${model.limits.maxOutput.toLocaleString()} tokens.${
        model.limits.maxInput ? ` Maximum input: ${formatContext(model.limits.maxInput)} tokens.` : ""
      }${
        model.limits.knowledgeCutoff
          ? ` Knowledge cutoff: ${model.limits.knowledgeCutoff}.`
          : ""
      }`,
    },
  ];

  if (tier) {
    faqs.push({
      q: `When does long-context pricing apply to ${model.name}?`,
      a: `Above ${tier.aboveInputTokens.toLocaleString("en-US")} input tokens, the entire request is billed at ${tier.inputMultiplier}× input and ${tier.outputMultiplier}× output rates.${tier.batch ? " This includes cached reads and Batch requests." : " No long-context Batch rate is listed."}`,
    });
  }

  if (model.supports.caching && model.pricing.cachedInput !== null) {
    const savings = Math.round(
      ((model.pricing.input - model.pricing.cachedInput) / model.pricing.input) * 100,
    );
    faqs.push({
      q: `Does ${model.name} support prompt caching?`,
      a: `Yes. Cached input is priced at $${formatRate(model.pricing.cachedInput)} per 1M tokens${scope} — ${savings}% cheaper than uncached input. This is especially valuable for repeated system prompts, long-context retrieval, and chat threads with shared history.`,
    });
  }

  if (model.supports.batch && model.pricing.batchInput !== null && model.pricing.batchOutput !== null) {
    faqs.push({
      q: `Can I use the Batch API with ${model.name}?`,
      a: `Yes. ${model.name} supports the Batch API at $${formatRate(model.pricing.batchInput)} input / $${formatRate(model.pricing.batchOutput)} output per 1M tokens${scope} — typically 50% off standard pricing. Batch jobs complete within ~24 hours, ideal for non-realtime workloads like overnight data processing or content generation pipelines.`,
    });
  }

  if (model.supports.vision) {
    faqs.push({
      q: `Does ${model.name} support image input?`,
      a: `Yes, ${model.name} accepts image input. Vision token pricing is generally calculated based on image dimensions and folded into the input token count. Specific image-specific pricing varies — refer to ${model.provider}'s official documentation.`,
    });
  }

  faqs.push({
    q: `How accurate is this calculator?`,
    a: `${
      model.tokenization.encoder !== "approximate"
        ? `Token counts for ${model.name} use the official ${model.tokenization.encoder} tokenizer (exact). Cost calculations use the prices verified on ${model.lastVerified}.`
        : `Token counts for ${model.name} are estimated from character ratios (~10-20% margin). Cost calculations use prices verified on ${model.lastVerified}.`
    } For final billing accuracy, always verify with ${model.provider}'s usage dashboard.`,
  });

  faqs.push({
    q: `Is ${model.name} available for fine-tuning?`,
    a: model.supports.fineTuning
      ? `Yes, ${model.provider} offers fine-tuning for ${model.name}. Fine-tuned model pricing is separate from base model pricing — check ${model.provider}'s pricing page for current fine-tuning rates.`
      : `${model.name} does not currently support fine-tuning. Consider another model in the ${model.provider} family if fine-tuning is required.`,
  });

  return faqs;
}
