import type { Model } from "@/lib/types";
import { pricingFor } from "@/lib/calculator";
import { formatRate, formatContext } from "@/lib/utils";

interface ModelPricingTableProps {
  model: Model;
}

export function ModelPricingTable({ model }: ModelPricingTableProps) {
  const tier = model.pricing.longContext;
  const long = tier && pricingFor(model, tier.aboveInputTokens + 1);
  const rows = [
    {
      label: "Input",
      price: model.pricing.input,
      longPrice: long?.input,
      note: "Standard input tokens",
      always: true,
    },
    {
      label: "Output",
      price: model.pricing.output,
      longPrice: long?.output,
      note: "Generated output tokens",
      always: true,
    },
    {
      label: "Cached input",
      price: model.pricing.cachedInput,
      longPrice: long?.cachedInput,
      note: "Reused prompt content",
      always: false,
    },
    {
      label: "Cache write",
      price: model.pricing.cacheWrite,
      longPrice: long?.cacheWrite,
      note: "First-time cache deposit, not a cache read",
      always: false,
    },
    {
      label: "Batch input",
      price: model.pricing.batchInput,
      longPrice: long?.batchInput,
      note: "~24h delay, 50% off",
      always: false,
    },
    {
      label: "Batch output",
      price: model.pricing.batchOutput,
      longPrice: long?.batchOutput,
      note: "Batch API output",
      always: false,
    },
  ];

  return (
    <div className="rounded-xl border border-border overflow-hidden">
      <table className="w-full text-sm">
        {tier && (
          <caption className="p-3 text-left text-xs text-muted-foreground">
            USD per 1M tokens. Above {tier.aboveInputTokens.toLocaleString("en-US")} input tokens,
            long-context rates apply to the whole request. A dash means no verified rate.
          </caption>
        )}
        <thead>
          <tr className="border-b bg-muted/50 text-xs text-muted-foreground">
            <th className="text-left py-3 px-4 font-medium">Type</th>
            <th className="text-right py-3 px-4 font-medium">
              {tier ? `≤ ${formatContext(tier.aboveInputTokens)}` : "Price (per 1M tokens)"}
            </th>
            {tier && <th className="text-right py-3 px-4 font-medium">&gt; {formatContext(tier.aboveInputTokens)}</th>}
            <th className="text-left py-3 px-4 font-medium hidden sm:table-cell">Note</th>
          </tr>
        </thead>
        <tbody>
          {rows
            .filter((r) => r.always || r.price !== null)
            .map((r) => (
              <tr key={r.label} className="border-b border-border/50 last:border-b-0">
                <td className="py-3 px-4 font-medium">{r.label}</td>
                <td className="py-3 px-4 text-right font-mono tabular-nums">
                  {r.price !== null ? `$${formatRate(r.price)}` : (
                    <span className="text-muted-foreground italic text-xs">N/A</span>
                  )}
                </td>
                {tier && (
                  <td className="py-3 px-4 text-right font-mono tabular-nums">
                    {r.longPrice == null ? "—" : `$${formatRate(r.longPrice)}`}
                  </td>
                )}
                <td className="py-3 px-4 text-xs text-muted-foreground hidden sm:table-cell">
                  {r.note}
                </td>
              </tr>
            ))}
        </tbody>
      </table>
    </div>
  );
}
