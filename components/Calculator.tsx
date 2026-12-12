"use client";

import { useState, useMemo, useEffect, useRef } from "react";
import { Check, ChevronDown, Link2 } from "lucide-react";
// Still used by the currency selector — five fixed options don't need search.
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { AffiliateCTA } from "./AffiliateCTA";
import { ModelPicker } from "./ModelPicker";
import { CostComparisonStrip } from "./CostComparison";
import { ScenarioTemplates, type Scenario } from "./ScenarioTemplates";
import { calculateCost, calculateComparison, pricingFor } from "@/lib/calculator";
import { ALL_CURRENCIES, formatCost, type CurrencyCode } from "@/lib/currency";
import { track, trackDebounced } from "@/lib/analytics";
import { cn, formatRate } from "@/lib/utils";
import { parseShareState, serializeShareState } from "@/lib/share-state";
import type { Model } from "@/lib/types";

interface CalculatorProps {
  models: Model[];
  defaultModelId?: string;
}

export function Calculator({ models, defaultModelId }: CalculatorProps) {
  const [modelId, setModelId] = useState(defaultModelId ?? models[0]?.id);
  const [inputTokens, setInputTokens] = useState("1000");
  const [outputTokens, setOutputTokens] = useState("500");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [cachingEnabled, setCachingEnabled] = useState(false);
  const [cachedPortion, setCachedPortion] = useState(0.5);
  const [batchEnabled, setBatchEnabled] = useState(false);
  const [currency, setCurrency] = useState<CurrencyCode>("USD");
  const [activeScenarioId, setActiveScenarioId] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // Shared links: apply the query string once, after hydration. The server HTML
  // is always the default calculator, so the static page stays identical for
  // search engines; see lib/share-state.ts for why this isn't useSearchParams.
  const restored = useRef(false);
  useEffect(() => {
    const s = parseShareState(window.location.search, models.map((m) => m.id));
    /* eslint-disable react-hooks/set-state-in-effect -- one-time sync from the URL, an external source */
    if (s.modelId) setModelId(s.modelId);
    if (s.inputTokens) setInputTokens(s.inputTokens);
    if (s.outputTokens) setOutputTokens(s.outputTokens);
    if (s.cachingEnabled) setCachingEnabled(true);
    if (s.cachedPortion !== undefined) setCachedPortion(s.cachedPortion);
    if (s.batchEnabled) setBatchEnabled(true);
    if (s.currency) setCurrency(s.currency);
    // Show the options the link turned on, or the recipient can't see why the number differs.
    if (s.cachingEnabled || s.batchEnabled || s.currency) setAdvancedOpen(true);
    /* eslint-enable react-hooks/set-state-in-effect */
    if (Object.keys(s).length) track("shared_link_opened", { model_id: s.modelId ?? modelId });
    restored.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once on mount
  }, []);

  const shareQuery = serializeShareState(
    { modelId, inputTokens, outputTokens, cachingEnabled, cachedPortion, batchEnabled, currency },
    defaultModelId ?? models[0]?.id,
  );

  // Keep the address bar in step, so copying the URL by hand works too.
  // replaceState, not pushState: every keystroke would otherwise become a Back step.
  useEffect(() => {
    if (!restored.current) return;
    const { pathname, hash } = window.location;
    window.history.replaceState(null, "", pathname + shareQuery + hash);
  }, [shareQuery]);

  async function handleCopyLink() {
    const url = window.location.origin + window.location.pathname + shareQuery;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
      track("share_link_copied", { model_id: modelId });
    } catch {
      // Clipboard can be blocked (insecure context, permissions); the address bar is already up to date.
      window.prompt("Copy this link:", url);
    }
  }

  function handleScenarioSelect(scenario: Scenario) {
    setInputTokens(String(scenario.inputTokens));
    setOutputTokens(String(scenario.outputTokens));
    setActiveScenarioId(scenario.id);
    track("scenario_template_selected", { scenario_id: scenario.id });
    // If user's current model isn't in recommended set, switch to first recommended that exists
    if (!scenario.recommendedModelIds.includes(modelId)) {
      const firstAvailable = scenario.recommendedModelIds.find((id) =>
        models.some((m) => m.id === id && m.status !== "deprecated"),
      );
      if (firstAvailable) setModelId(firstAvailable);
    }
  }

  function handleModelChange(newId: string) {
    setModelId(newId);
    // Not `source`: GA4 reads that parameter as the session's traffic source, so every
    // model change was showing up in acquisition reports as a visit from
    // "calculator_dropdown" (12 sessions by 2026-09-30).
    track("model_selected", { model_id: newId, ui_location: "calculator_picker" });
  }

  // If user manually changes inputs, clear active scenario + fire debounced event
  function handleInputChange(setter: (v: string) => void) {
    return (e: React.ChangeEvent<HTMLInputElement>) => {
      setter(e.target.value);
      setActiveScenarioId(null);
      trackDebounced("calculator_used", { model_id: modelId });
    };
  }

  function handleCachingToggle(enabled: boolean) {
    setCachingEnabled(enabled);
    track("caching_toggled", { enabled, model_id: modelId });
  }

  function handleBatchToggle(enabled: boolean) {
    setBatchEnabled(enabled);
    track("batch_toggled", { enabled, model_id: modelId });
  }

  function handleCurrencyChange(c: CurrencyCode) {
    setCurrency(c);
    track("currency_switched", { currency: c });
  }

  function handleAdvancedToggle() {
    const next = !advancedOpen;
    setAdvancedOpen(next);
    if (next) track("advanced_options_opened", { model_id: modelId });
  }

  const selectedModel = useMemo(
    () => models.find((m) => m.id === modelId) ?? models[0],
    [models, modelId],
  );

  const inputNum = Number(inputTokens) || 0;
  const outputNum = Number(outputTokens) || 0;

  const cost = useMemo(
    () =>
      calculateCost(inputNum, outputNum, selectedModel, {
        cachingEnabled,
        cachedPortion,
        batchEnabled,
      }),
    [inputNum, outputNum, selectedModel, cachingEnabled, cachedPortion, batchEnabled],
  );

  const comparison = useMemo(
    () => calculateComparison(inputNum, outputNum, selectedModel, cachedPortion),
    [inputNum, outputNum, selectedModel, cachedPortion],
  );

  const rates = pricingFor(selectedModel, inputNum);
  const isExactTokenizer = selectedModel.tokenization.encoder !== "approximate";
  const supportsCaching = selectedModel.supports.caching && rates.cachedInput !== null;
  const supportsBatch = selectedModel.supports.batch && rates.batchInput !== null;

  const batchActive = batchEnabled && supportsBatch;
  const inputRate = batchActive ? rates.batchInput ?? rates.input : rates.input;
  const outputRate = batchActive ? rates.batchOutput ?? rates.output : rates.output;
  const readCache = !batchActive && cachingEnabled && supportsCaching;

  return (
    <Card className="w-full max-w-3xl">
      <CardContent className="p-6 space-y-6">
        {/* Model selector */}
        <div className="space-y-2">
          <Label htmlFor="model-select">Model</Label>
          <ModelPicker
            id="model-select"
            models={models}
            value={modelId}
            onChange={handleModelChange}
          />
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {isExactTokenizer ? (
              <span className="inline-flex items-center gap-1 text-[color:var(--accent)]">
                ✓ Exact tokenizer
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-[color:var(--warning)]">
                ≈ Estimated tokenizer
              </span>
            )}
            <span>·</span>
            <span>${formatRate(inputRate)} in</span>
            <span>·</span>
            <span>${formatRate(outputRate)} out (per 1M)</span>
            {batchActive && <span>· Batch</span>}
            {readCache && rates.cachedInput !== null && (
              <span>· ${formatRate(rates.cachedInput)} cached in (reads only)</span>
            )}
          </div>
          {rates.longContext && inputNum > rates.longContext.aboveInputTokens && (
            <p className="text-xs text-muted-foreground">
              Long-context rates apply to the whole request above {rates.longContext.aboveInputTokens.toLocaleString("en-US")} input tokens.
            </p>
          )}
          {cachingEnabled && !supportsCaching && selectedModel.supports.caching && (
            <p className="text-xs text-muted-foreground">No verified cache rate at this length. Showing uncached pricing.</p>
          )}
          {batchEnabled && !supportsBatch && selectedModel.supports.batch && (
            <p className="text-xs text-muted-foreground">No published Batch rate at this length. Showing non-Batch pricing.</p>
          )}
          {selectedModel.limits.maxInput && inputNum > selectedModel.limits.maxInput && (
            <p className="text-xs text-destructive">Exceeds this model’s maximum input. Estimate only.</p>
          )}
        </div>

        {/* Scenario templates */}
        <ScenarioTemplates
          onSelect={handleScenarioSelect}
          activeId={activeScenarioId}
        />

        {/* Token inputs */}
        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label htmlFor="input-tokens">Input tokens</Label>
            <Input
              id="input-tokens"
              type="number"
              min={0}
              value={inputTokens}
              onChange={handleInputChange(setInputTokens)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="output-tokens">Output tokens</Label>
            <Input
              id="output-tokens"
              type="number"
              min={0}
              value={outputTokens}
              onChange={handleInputChange(setOutputTokens)}
            />
          </div>
        </div>

        {/* Advanced options collapsible */}
        <div className="border-t pt-4">
          <button
            type="button"
            onClick={handleAdvancedToggle}
            className="flex w-full items-center justify-between text-sm font-medium hover:text-primary transition-colors"
          >
            <span>Advanced options</span>
            <ChevronDown
              className={cn(
                "h-4 w-4 transition-transform",
                advancedOpen && "rotate-180",
              )}
            />
          </button>

          {advancedOpen && (
            <div className="mt-4 space-y-5">
              {/* Caching */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div className="space-y-1">
                    <Label htmlFor="caching-switch">Use prompt caching</Label>
                    {!supportsCaching && (
                      <p className="text-xs text-muted-foreground">No verified cached-read rate for this request</p>
                    )}
                  </div>
                  <Switch
                    id="caching-switch"
                    checked={cachingEnabled && supportsCaching}
                    onCheckedChange={handleCachingToggle}
                    disabled={!supportsCaching}
                  />
                </div>
                {cachingEnabled && supportsCaching && (
                  <div className="space-y-2 pl-1">
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                      <span>Cached portion of input</span>
                      <span className="font-mono tabular-nums">
                        {Math.round(cachedPortion * 100)}%
                      </span>
                    </div>
                    <Slider
                      value={[cachedPortion]}
                      onValueChange={(v) => setCachedPortion(v[0])}
                      min={0}
                      max={1}
                      step={0.05}
                    />
                  </div>
                )}
              </div>

              {/* Batch */}
              <div className="flex items-center justify-between">
                <div className="space-y-1">
                  <Label htmlFor="batch-switch">Use Batch API (~24h, 50% off)</Label>
                  {!supportsBatch && (
                    <p className="text-xs text-muted-foreground">No published Batch rate for this request</p>
                  )}
                </div>
                <Switch
                  id="batch-switch"
                  checked={batchEnabled && supportsBatch}
                  onCheckedChange={handleBatchToggle}
                  disabled={!supportsBatch}
                />
              </div>

              {/* Currency */}
              <div className="space-y-2">
                <Label htmlFor="currency-select">Currency</Label>
                <Select
                  value={currency}
                  onValueChange={(v) => handleCurrencyChange(v as CurrencyCode)}
                >
                  <SelectTrigger id="currency-select" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {ALL_CURRENCIES.map((c) => (
                      <SelectItem key={c.code} value={c.code}>
                        <span className="font-mono mr-2">{c.symbol}</span>
                        {c.code} <span className="text-muted-foreground">· {c.name}</span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {currency !== "USD" && (
                  <p className="text-xs text-muted-foreground">
                    AI APIs are billed in USD. Other currencies shown for reference only (~).
                  </p>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Result */}
        <div className="border-t pt-6 space-y-4">
          <div className="flex items-baseline justify-between">
            <span className="text-sm text-muted-foreground">Total cost per call</span>
            <span className="text-3xl font-semibold font-mono tabular-nums">
              {formatCost(cost.totalCost, currency)}
            </span>
          </div>
          <div className="flex justify-end">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={handleCopyLink}
              aria-live="polite"
              className="text-muted-foreground"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 mr-1.5 text-[color:var(--accent)]" aria-hidden />
              ) : (
                <Link2 className="h-3.5 w-3.5 mr-1.5" aria-hidden />
              )}
              {copied ? "Link copied" : "Copy link to this calculation"}
            </Button>
          </div>
          <div className="grid grid-cols-2 gap-2 text-xs text-muted-foreground">
            <div className="flex justify-between rounded-md bg-muted px-3 py-2">
              <span>Input</span>
              <span className="font-mono tabular-nums">
                {formatCost(cost.inputCost, currency)}
              </span>
            </div>
            <div className="flex justify-between rounded-md bg-muted px-3 py-2">
              <span>Output</span>
              <span className="font-mono tabular-nums">
                {formatCost(cost.outputCost, currency)}
              </span>
            </div>
          </div>
        </div>

        {/* F1.5 three-column comparison */}
        <CostComparisonStrip comparison={comparison} currency={currency} />

        {/* Monetization: affiliate CTA in the highest-intent spot */}
        <AffiliateCTA model={selectedModel} placement="calculator" />
      </CardContent>
    </Card>
  );
}
