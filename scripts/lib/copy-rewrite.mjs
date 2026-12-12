import { money } from "./model-draft.mjs";

// Never infer ownership from a dollar amount. GPT-5.6 and Opus 5.5 both
// cost $4/$20 at one point. Only edit recognizable first-party draft slots;
// put prose, peer citations and derived comparisons on the review list.
function updateDraft(text, name, before, after) {
  const prefixes = (price) => [
    `${name} — ${money(price.input)}/${money(price.output)} per 1M`,
    `${name} is priced at ${money(price.input)} input / ${money(price.output)} output per 1M`,
    `${name} —— 输入 ${money(price.input)} / 输出 ${money(price.output)}（每 1M`,
    `${name} 定价为输入 ${money(price.input)} / 输出 ${money(price.output)}（每 1M`,
  ];
  const old = prefixes(before);
  const index = old.findIndex((prefix) => text.startsWith(prefix));
  if (index < 0) return text;
  let next = prefixes(after)[index] + text.slice(old[index].length);

  if (before.cachedInput != null && after.cachedInput != null) {
    for (const label of [". Cached input ", "。缓存输入 "]) {
      next = next.replace(`${label}${money(before.cachedInput)}/1M`,
        () => `${label}${money(after.cachedInput)}/1M`);
    }
  }
  const call = (p) => `$${(p.input / 1000 + p.output / 2000).toFixed(5)}`;
  for (const label of ["A 1,000-in / 500-out call costs ", "一次 1000 输入 / 500 输出的调用约 "]) {
    next = next.replace(label + call(before), () => label + call(after));
  }
  return next;
}

export function rewriteCopy(changes, models) {
  const rewritten = new Set();
  const review = new Set();
  for (const { model, before, after } of changes) {
    for (const lang of ["en", "zh"]) {
      for (const key of ["tagline", "description"]) {
        const copy = model.i18n[lang];
        const next = updateDraft(copy[key], model.name, before, after);
        if (copy[key] !== next) {
          copy[key] = next;
          rewritten.add(model.id);
        }
      }
    }
    // Numeric pairs in other records are never sufficient evidence to edit.
    for (const other of models) {
      if (other.id === model.id || ["en", "zh"].some((lang) =>
        Object.values(other.i18n[lang]).some((text) => text.includes(model.name))
      )) review.add(other.id);
    }
  }
  return { rewritten: [...rewritten], review: [...review] };
}
