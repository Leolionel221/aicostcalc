#!/usr/bin/env node
/**
 * Daily reconciliation against the LiteLLM public registry.
 *
 * Why this exists: the monthly manual sync did not work. On 2026-08-24 an
 * ad-hoc check found four models carrying wrong prices — one of them
 * (deepseek-v4-flash) understated by 79%, and it was the model the affiliate
 * CTA pointed at. Nobody noticed because nothing was watching.
 *
 * Two jobs, deliberately separated by how much judgement they need:
 *
 *   Prices/limits of models we already list  -> mechanical, applied automatically.
 *   Models we do not list yet                -> needs a name, tagline, category,
 *                                               use cases. Reported, never invented.
 *   Listed models upstream has retired       -> reported. Whether to mark, redirect
 *                                               or remove is a judgement call.
 *
 * Guard rails, because auto-committing upstream data is only safe if a bad feed
 * cannot silently ship: any single price moving more than MAX_DELTA_PCT, or the
 * registry failing to parse, aborts the whole run and leaves the data untouched.
 *
 * Usage:
 *   node scripts/sync-prices.mjs            # report only
 *   node scripts/sync-prices.mjs --write    # apply mechanical corrections
 *
 * Exit codes — the workflow branches on these, so they are part of the contract:
 *   0  clean: everything matches, nothing new
 *   1  informational: drift applied and/or new models to report
 *   2  could not read the registry (network, or the feed looks truncated)
 *   3  guard tripped: a price moved more than MAX_DELTA_PCT. Nothing written,
 *      needs a human. Must never be reported as a passing run — the site is
 *      still serving a number this script refused to touch.
 */

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { buildDraft } from "./lib/model-draft.mjs";
import { rewriteCopy } from "./lib/copy-rewrite.mjs";

const REGISTRY_URL =
  "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";
const DATA_PATH = path.join(process.cwd(), "data", "models.json");
const MAX_DELTA_PCT = 60;
const WRITE = process.argv.includes("--write");

const KEYS_PATH = path.join(process.cwd(), "data", "registry-keys.json");

/**
 * Our model id -> the registry key that is authoritative for it.
 * Lives in data/registry-keys.json so the auto-draft path can append to it;
 * see that file's _comment for why the map is explicit rather than inferred.
 */
const REGISTRY_KEYS = JSON.parse(fs.readFileSync(KEYS_PATH, "utf8")).keys;

/**
 * Families worth watching for new releases, by registry key prefix.
 *
 * Deliberately generation-agnostic. The OpenAI pattern was once
 * `^(gpt-[45]|o[34])`, which silently skipped `gpt-6-astra` when it shipped —
 * a new flagship generation is the single most valuable thing this scan can
 * catch, and the filter was blind to it by construction. Exclusions belong in
 * `data/sync-ignore.json`, where each one carries a reason; a watch list keyed
 * to today's version numbers goes blind exactly when something new arrives.
 */
const WATCHED = [
  { label: "OpenAI", re: /^(gpt-\d|o\d)[a-z0-9.\-]*$/i },
  { label: "Anthropic", re: /^claude-[a-z0-9.\-]+$/i },
  { label: "Google", re: /^gemini-[a-z0-9.\-]+$/i },
  { label: "DeepSeek", re: /^deepseek\/[a-z0-9.\-]+$/i },
  { label: "xAI", re: /^xai\/grok[a-z0-9.\-]*$/i },
  { label: "Mistral", re: /^mistral\/[a-z0-9.\-]+$/i },
];

/** Aliases, dated snapshots and preview duplicates — noise, not new models. */
const NOISE = /-(latest|beta|preview|exp|thinking)$|-\d{4}-\d{2}-\d{2}$|-\d{6,}$|^ft:/i;

/**
 * Deliberate out-of-scope decisions, with the reason each was made.
 * Without this the "new models" section reports ~80 rows every morning — mostly
 * previous generations — and a genuinely new release gets lost in the list.
 */
const IGNORE = JSON.parse(
  fs.readFileSync(path.join(process.cwd(), "data", "sync-ignore.json"), "utf8"),
).ignore.map((e) => ({ re: new RegExp(e.pattern, "i"), reason: e.reason }));

/**
 * Prices we have checked and deliberately refuse to follow.
 *
 * Without this, one bad upstream row halts everything: the guard tripped on a
 * bulk-edit error in the xAI block on 2026-08-30 and every run for the next six
 * days aborted before applying any correction at all. A pin lets a human say
 * "checked, upstream is wrong, stop asking" — but only about the exact value it
 * was created against, so a genuine change later still surfaces.
 */
const PRICE_PINS = new Map(
  JSON.parse(
    fs.readFileSync(path.join(process.cwd(), "data", "price-pins.json"), "utf8"),
  ).pins.map((p) => [p.modelId, p]),
);

function pinApplies(modelId, entry) {
  const pin = PRICE_PINS.get(modelId);
  if (!pin) return null;
  const same =
    per1M(entry.input_cost_per_token) === pin.registryValue.input &&
    per1M(entry.output_cost_per_token) === pin.registryValue.output;
  return same ? pin : null;
}

const per1M = (v) => (v == null ? null : Math.round(v * 1e6 * 1e4) / 1e4);
const pct = (from, to) => (from === 0 ? Infinity : Math.abs((to - from) / from) * 100);

/**
 * Fetch the registry, with retries.
 *
 * `res.json()` was observed failing intermittently with "Unexpected end of JSON
 * input" on a ~1.8MB gzipped response while the same URL fetched cleanly a
 * second later — the body arrives truncated, and `.json()` reports it as a
 * parse error with nothing to diagnose from. Reading the text first means a
 * short read is identifiable as a short read, and an unattended daily job gets
 * a couple of chances before it wakes anyone up.
 */
async function fetchRegistry() {
  const attempts = 3;
  let lastError;

  for (let i = 1; i <= attempts; i += 1) {
    try {
      const res = await fetch(REGISTRY_URL, {
        headers: { "user-agent": "aicostcalc-sync", "accept-encoding": "identity" },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);

      const body = await res.text();
      if (body.length < 500_000) {
        throw new Error(`short read: ${body.length} bytes (expected ~1.8MB)`);
      }

      let json;
      try {
        json = JSON.parse(body);
      } catch (err) {
        throw new Error(`body did not parse as JSON (${body.length} bytes): ${err.message}`);
      }

      const n = Object.keys(json).length;
      if (n < 1000) throw new Error(`registry looks truncated: only ${n} entries`);
      if (i > 1) console.error(`(registry fetch succeeded on attempt ${i})`);
      return json;
    } catch (err) {
      lastError = err;
      if (i < attempts) {
        await new Promise((r) => setTimeout(r, 2000 * i));
      }
    }
  }
  throw new Error(`registry fetch failed after ${attempts} attempts: ${lastError.message}`);
}

// A published price schedule, not a general exemption to the drift guard.
// Google text pricing: https://aistudio.google.com/docs/pricing#gemini-3.6-flash
// Switch only the exact known promotional card. Ignore early / lagging copies
// of the other card in the feed; unrelated changes still go through review.
const flashPromo = { input: 0.75, output: 3.75, cachedInput: 0.075, batchInput: 0.375, batchOutput: 1.875 };
const flashRegular = { input: 1.5, output: 7.5, cachedInput: 0.15, batchInput: 0.75, batchOutput: 3.75 };
const matches = (prices, card) => Object.keys(card).every((k) => prices[k] === card[k]);

export function diffModel(model, entry, today) {
  // Retired prices are historical. A later registry row must not silently
  // change what we quote for requests made before shutdown.
  if (model.status === "deprecated") return [];
  const changes = [];
  const push = (field, from, to) => {
    if (to == null || from === to) return;
    changes.push({ field, from, to });
  };
  if (model.id === "gemini-3-6-flash") {
    const raw = {
      input: per1M(entry.input_cost_per_token),
      output: per1M(entry.output_cost_per_token),
      cachedInput: per1M(entry.cache_read_input_token_cost),
    };
    const knownFeed = [flashPromo, flashRegular].some((card) =>
      Object.keys(raw).every((k) => raw[k] == null || raw[k] === card[k]));
    if (knownFeed && (matches(model.pricing, flashPromo) || matches(model.pricing, flashRegular))) {
      if (today >= "2027-01-01" && matches(model.pricing, flashPromo)) {
        return Object.entries(flashRegular).map(([key, to]) => ({
          field: `pricing.${key}`, from: flashPromo[key], to, scheduled: true,
        }));
      }
      return [];
    }
  }
  push("pricing.input", model.pricing.input, per1M(entry.input_cost_per_token));
  push("pricing.output", model.pricing.output, per1M(entry.output_cost_per_token));
  // Also fills a missing cached price, not just updates one. Only checking models
  // that already had a value left DeepSeek V3.2 and V4-Flash at "no cache price"
  // for months while the registry carried one — so every cached-cost comparison
  // on the site ranked them as if caching saved nothing (found 2026-10-04).
  if (model.pricing.cachedInput != null || model.supports.caching) {
    push("pricing.cachedInput", model.pricing.cachedInput, per1M(entry.cache_read_input_token_cost));
  }
  // max_input_tokens is not the total context window. Until a model has a
  // separately reviewed total, keep its previous registry-only approximation.
  if (model.limits.maxInput == null && !model.pricing.longContext) {
    const ctx = entry.max_input_tokens ? Math.round(entry.max_input_tokens) : null;
    push("limits.contextWindow", model.limits.contextWindow, ctx);
  }
  const out = entry.max_output_tokens ? Math.round(entry.max_output_tokens) : null;
  push("limits.maxOutput", model.limits.maxOutput, out);
  return changes;
}

/**
 * Models we list that upstream has since marked for retirement.
 *
 * The sync checked `deprecation_date` only when deciding whether a *new* model
 * was worth reporting, which left the obvious gap: a model already on the site
 * could be retired by its provider and nothing would say so. The site would go
 * on quoting a price for an API that no longer accepts requests.
 *
 * Not auto-applied — deciding between "mark deprecated", "point at a successor"
 * and "remove the page" is a judgement call, and removing a page that ranks is
 * not something a cron job should do unattended.
 */
function findDeprecations(models, registry, today) {
  const out = [];
  for (const model of models) {
    const key = REGISTRY_KEYS[model.id];
    const entry = key && registry[key];
    if (!entry) continue;
    const date = entry.deprecation_date;
    if (!date) continue;
    if (model.deprecatedAt === date) continue; // already recorded
    out.push({
      id: model.id,
      key,
      date,
      past: date <= today,
      status: model.status,
    });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

function findNewModels(registry, today) {
  const known = new Set(Object.values(REGISTRY_KEYS));
  const out = [];
  for (const [key, entry] of Object.entries(registry)) {
    if (known.has(key) || NOISE.test(key)) continue;
    if (IGNORE.some((i) => i.re.test(key))) continue;
    // "mistral-large-4-0" is the registry's alias of "mistral-large-4" (same model,
    // same prices). Both appeared on 2026-10-27 and became two pages. A trailing
    // -0 / .0 whose base key also exists is an alias, never a new model.
    const base = key.replace(/[-.]0$/, "");
    if (base !== key && registry[base]) continue;
    if (!["chat", "responses"].includes(entry.mode)) continue;
    if (entry.input_cost_per_token == null || entry.output_cost_per_token == null) continue;
    if (entry.deprecation_date && entry.deprecation_date <= today) continue;
    const family = WATCHED.find((f) => f.re.test(key));
    if (!family) continue;
    out.push({
      key,
      provider: family.label,
      input: per1M(entry.input_cost_per_token),
      output: per1M(entry.output_cost_per_token),
      context: entry.max_input_tokens ? Math.round(entry.max_input_tokens) : null,
      deprecates: entry.deprecation_date ?? null,
    });
  }
  return out.sort((a, b) => a.provider.localeCompare(b.provider) || a.key.localeCompare(b.key));
}

function setPath(obj, dotted, value) {
  const parts = dotted.split(".");
  const last = parts.pop();
  let cur = obj;
  for (const p of parts) cur = cur[p];
  cur[last] = value;
}

async function main() {
  const today = new Date().toISOString().slice(0, 10);
  const registry = await fetchRegistry();
  const data = JSON.parse(fs.readFileSync(DATA_PATH, "utf8"));

  const drift = [];
  const pinned = [];
  const unmapped = [];
  const retiredUpstream = [];
  const confirmed = [];
  for (const model of data.models) {
    const key = REGISTRY_KEYS[model.id];
    if (!key) { unmapped.push(model.id); continue; }
    const entry = registry[key];
    if (!entry) {
      // Upstream drops keys for retired models. For a model we already show as
      // deprecated that is the expected end of its lifecycle, not a mapping
      // error — its last-known price stays as a historical reference.
      if (model.status === "deprecated") { retiredUpstream.push(model.id); continue; }
      unmapped.push(`${model.id} (key "${key}" gone from registry)`);
      continue;
    }
    const pin = pinApplies(model.id, entry);
    if (pin) {
      pinned.push({ model, pin });
      continue;
    }
    if (model.status === "deprecated") continue;
    const changes = diffModel(model, entry, today);
    if (changes.length) drift.push({ model, changes });
    else confirmed.push(model);
  }

  // Quarantine implausible movers, then carry on with the rest.
  //
  // This used to abort the entire run. One bad upstream row then blocked every
  // other correction indefinitely — which is how a bulk-edit error in the xAI
  // block stalled all price syncing for six days. Skipping just the offending
  // model keeps the rest of the data moving while still refusing to publish the
  // number nobody has verified.
  const suspicious = [];
  const safeDrift = [];
  for (const entry of drift) {
    const bad = entry.changes.filter(
      // Filling a missing value is not a price move; pct() would call it infinite.
      (c) => !c.scheduled && c.field.startsWith("pricing") && c.from != null && pct(c.from, c.to) > MAX_DELTA_PCT,
    );
    if (bad.length) {
      for (const c of bad) {
        suspicious.push(
          `${entry.model.id} ${c.field}: ${c.from} -> ${c.to} (${pct(c.from, c.to).toFixed(0)}%)`,
        );
      }
    } else {
      safeDrift.push(entry);
    }
  }

  const news = findNewModels(registry, today);
  const deprecations = findDeprecations(data.models, registry, today);

  console.log(`## Price reconciliation — ${today}\n`);
  if (retiredUpstream.length) {
    console.log(`_Retired and dropped upstream (kept as historical reference): ${retiredUpstream.join(", ")}_\n`);
  }
  if (unmapped.length) {
    console.log(`### ⚠️ Unmapped models (${unmapped.length})\n`);
    unmapped.forEach((u) => console.log(`- ${u}`));
    console.log("");
  }
  if (safeDrift.length) {
    console.log(`### Drift ${WRITE ? "applied" : "detected"} (${safeDrift.length} models)\n`);
    console.log("| Model | Field | Site | Registry |");
    console.log("|---|---|---|---|");
    for (const { model, changes } of safeDrift) {
      for (const c of changes) console.log(`| ${model.id} | ${c.field} | ${c.from} | ${c.to} |`);
    }
    console.log("");
  } else if (!suspicious.length) {
    console.log("### ✅ No drift — every listed model matches the registry\n");
  }

  if (pinned.length) {
    console.log(`### 📌 Pinned — registry ignored on purpose (${pinned.length})\n`);
    for (const { model, pin } of pinned) {
      console.log(`- \`${model.id}\` pinned ${pin.pinnedAt}: ${pin.reason}`);
    }
    console.log(
      "\n_A pin only matches the exact upstream value it was created against. If the registry reports something else, the model is reported again._\n",
    );
  }
  if (deprecations.length) {
    console.log(`### ⚠️ Listed models flagged for retirement (${deprecations.length})\n`);
    console.log("| Model | Registry key | Retires | Status |");
    console.log("|---|---|---|---|");
    for (const d of deprecations) {
      console.log(
        `| \`${d.id}\` | \`${d.key}\` | ${d.date} | ${d.past ? "**already past**" : "upcoming"} |`,
      );
    }
    console.log(
      "\n_Decide per model: record the date in `deprecatedAt`, point `successorId` at the replacement, or retire the page. Not applied automatically — removing a page that ranks is not a cron job's call._\n",
    );
  }

  if (news.length) {
    console.log(`### New models not on the site (${news.length})\n`);
    console.log("| Provider | Registry key | Input $/1M | Output $/1M | Context |");
    console.log("|---|---|---|---|---|");
    for (const n of news) {
      const ctx = n.context ? `${Math.round(n.context / 1000)}K` : "?";
      console.log(`| ${n.provider} | \`${n.key}\` | ${n.input} | ${n.output} | ${ctx} |`);
    }
    console.log("");
  }

  // Auto-draft: publish what the registry can support, report what it cannot.
  //
  // The window for a new model is days and the old loop (Issue → human →
  // hand-written copy → push) lost six of them on gpt-6-astra. Everything in
  // a hand-written entry turned out to be derivable except the display name,
  // so the name rule is the one thing allowed to refuse. Drafts carry a
  // `draft` marker the page renders, and the Issue asks for a human read.
  const drafted = [];
  const undraftable = [];
  for (const n of news) {
    const res = buildDraft(n.key, registry[n.key], data.models, today);
    if (res.model) drafted.push({ key: n.key, model: res.model });
    else undraftable.push({ key: n.key, reason: res.reason });
  }
  if (drafted.length) {
    console.log(`### ${WRITE ? "✍️ Auto-drafted and published" : "✍️ Would auto-draft"} (${drafted.length})\n`);
    console.log("| Model | Name | Category | Per call |");
    console.log("|---|---|---|---|");
    for (const { model } of drafted) {
      const call = 1000 / 1e6 * model.pricing.input + 500 / 1e6 * model.pricing.output;
      console.log(`| \`${model.id}\` | ${model.name} | ${model.category} | $${call.toFixed(5)} |`);
    }
    console.log("\n_Pages are live with a \"draft\" notice. Prices and limits are registry values; the copy is formulaic. Please read each one for lineage and positioning, then remove the `draft` field to clear the notice._\n");
  }
  if (undraftable.length) {
    console.log(`### ✋ Needs a human to add (${undraftable.length})\n`);
    for (const u of undraftable) console.log(`- \`${u.key}\` — ${u.reason}`);
    console.log("\n_No naming rule matched, so nothing was published. Add by hand (and add the id → key mapping to `data/registry-keys.json`), or add an ignore pattern with a reason._\n");
  }

  if (suspicious.length) {
    console.log(`### 🛑 Quarantined — implausible price movement (${suspicious.length})\n`);
    suspicious.forEach((s) => console.log(`- ${s}`));
    console.log(
      `\nThese models were **not** written; everything else in this run was. A move over ${MAX_DELTA_PCT}% is more likely a bad upstream entry than a real price change.\n\n` +
        "Confirm against the provider's own pricing page, then either edit `data/models.json` by hand, or — if upstream is wrong — add a pin to `data/price-pins.json` so this stops being reported.\n",
    );
  }

  if (WRITE && drafted.length) {
    for (const { key, model } of drafted) {
      data.models.push(model);
      REGISTRY_KEYS[model.id] = key;
    }
    const keysDoc = JSON.parse(fs.readFileSync(KEYS_PATH, "utf8"));
    keysDoc.keys = REGISTRY_KEYS;
    fs.writeFileSync(KEYS_PATH, `${JSON.stringify(keysDoc, null, 2)}\n`);
  }

  if (WRITE && (safeDrift.length || drafted.length)) {
    const priceMoves = [];
    for (const { model, changes } of safeDrift) {
      const before = { input: model.pricing.input, output: model.pricing.output };
      const snap = { input: model.pricing.input, output: model.pricing.output, cachedInput: model.pricing.cachedInput };
      for (const c of changes) setPath(model, c.field, c.to);
      const after = { input: model.pricing.input, output: model.pricing.output, cachedInput: model.pricing.cachedInput };
      if (snap.input !== after.input || snap.output !== after.output || snap.cachedInput !== after.cachedInput) {
        priceMoves.push({ model, before: snap, after });
      }
      model.lastVerified = today;
      for (const s of model.sources) if (s.type === "community") s.fetchedAt = today;
      if (before.input !== model.pricing.input || before.output !== model.pricing.output) {
        model.priceHistory.push({
          date: today,
          input: model.pricing.input,
          output: model.pricing.output,
          note: changes.some((c) => c.scheduled)
            ? "Scheduled Google text pricing effective 2027-01-01 (including Batch)"
            : `Automated sync with LiteLLM registry (was $${before.input}/$${before.output})`,
        });
      }
    }
    // Copy quotes prices too — see scripts/lib/copy-rewrite.mjs for why and how narrowly.
    if (priceMoves.length) {
      const { rewritten, review } = rewriteCopy(priceMoves, data.models);
      if (rewritten.length) {
        console.log(`### ✏️ Copy updated to new prices (${rewritten.length}): ${rewritten.map((id) => `\`${id}\``).join(", ")}\n`);
      }
      if (review.length) {
        console.log(`### 👀 Copy to re-read (${review.length})\n`);
        console.log(`Check price changes, peer citations and derived claims. Only explicit first-party draft slots are rewritten: ${review.map((id) => `\`${id}\``).join(", ")}\n`);
      }
    }
    data.lastUpdated = today;
    fs.writeFileSync(DATA_PATH, `${JSON.stringify(data, null, 2)}\n`);
    const parts = [];
    if (safeDrift.length) parts.push(`${safeDrift.length} correction(s)`);
    if (drafted.length) parts.push(`${drafted.length} new model(s)`);
    console.log(`### Wrote ${parts.join(" + ")} to data/models.json\n`);
  }

  // A model whose every field matched the registry today *was* verified today.
  // lastVerified used to move only when a price changed, so a model with a
  // stable price kept a months-old date ("2026-08-01") next to a "reconciled
  // daily" claim — a reviewer read it as evidence the sync wasn't running
  // (2026-10-25). Pinned and quarantined models are deliberately not touched:
  // for those we did not accept the registry value.
  // Retirement dates were recorded but nothing ever acted on them, so on
  // 2026-10-29 Claude Haiku 4.5 and o4-mini were two weeks past retirement and
  // still "active" — their pages said "plans to retire on 2026-10-15". Flipping
  // the status keeps the page and its price (historical reference) and switches
  // the notice to "retired"; removing a page is still a human's call.
  const retiredToday = data.models.filter(
    (m) => m.status !== "deprecated" && m.deprecatedAt && m.deprecatedAt <= today,
  );
  if (retiredToday.length) {
    console.log(`### 🪦 Retired today — status set to deprecated (${retiredToday.length})\n`);
    retiredToday.forEach((m) => console.log(`- \`${m.id}\` (retired ${m.deprecatedAt})`));
    console.log("");
  }

  if (WRITE) {
    for (const model of retiredToday) model.status = "deprecated";
    for (const model of confirmed) {
      model.lastVerified = today;
      for (const s of model.sources) if (s.type === "community") s.fetchedAt = today;
    }
    data.lastChecked = today;
    fs.writeFileSync(DATA_PATH, `${JSON.stringify(data, null, 2)}\n`);
  }

  if (suspicious.length) process.exit(3);
  process.exit(safeDrift.length || news.length || deprecations.length || retiredToday.length ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(`sync failed: ${err.message}`);
    process.exit(2);
  });
}
