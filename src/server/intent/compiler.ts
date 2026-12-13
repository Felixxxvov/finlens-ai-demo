import "server-only";
import { createHash, randomUUID } from "node:crypto";
import {
  UserIntentSchema, type Clarification, type IntentFragment, type IssueCode, type MetricDefinition,
  type MetricId, type PoolRef, type StrategyCondition, type UserIntent,
} from "@/contracts/dto";
import { ModelOutputSchema, type ModelOutput } from "@/contracts/model";
import { isCanonicalThreshold } from "@/contracts/decimal";
import {
  boundaryCodes, businessWords, clauses, defaultMissingOperator, invalidOutput, issueText, locate,
  metricWords, overlaps, stableWords, thresholds, uncertainPredicate, type Span,
} from "./semantics";

type WireFragment = Extract<ModelOutput, { kind: "initial" }>["fragments"][number];
type Candidate = WireFragment["conditions"][number];
type Part = { fragment: IntentFragment; rows: StrategyCondition[] };
export type Proposal = {
  intent: UserIntent;
  universe: PoolRef;
  rounds: number;
  discarded: string[];
};
export type CompilerCatalog = { metricVersion: string; metrics: readonly MetricDefinition[] };

function stableId(...parts: (string | number)[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
}

function activation(text: string, metric: MetricId) {
  return metricWords[metric].test(text) ||
    (metric === "revenue_yoy" || metric === "profit_yoy") && businessWords.test(text) ||
    (metric === "volatility_20d" || metric === "max_drawdown_60d") && stableWords.test(text);
}

function anchoredConditions(part: WireFragment, quote: string, context: string, metrics: readonly MetricDefinition[]): Candidate[] {
  const explicitMetrics = metrics.filter((item) => metricWords[item.id].test(context));
  return part.conditions.map((row) => {
    const metric = metrics.find((item) => item.id === row.metricId);
    if (!metric || !part.candidates.includes(row.metricId) || row.unit !== metric.unit ||
        (row.op && !metric.operators.includes(row.op))) throw invalidOutput();
    const proof = activation(quote, row.metricId) || (explicitMetrics.length === 1 && explicitMetrics[0].id === row.metricId);
    if (!proof) throw invalidOutput();
    if (row.threshold === null) {
      return { ...row, op: defaultMissingOperator(quote, row.metricId) };
    }
    const supported = thresholds(quote).some((item) => item.value === row.threshold && item.op === row.op &&
      (item.unit === row.unit || item.unit === null && row.unit === "multiple"));
    if (!supported || !isCanonicalThreshold(row.threshold) ||
        metrics.filter((item) => metricWords[item.id].test(quote)).length > 1 ||
        (explicitMetrics.length > 1 && !metricWords[row.metricId].test(quote))) throw invalidOutput();
    return row;
  });
}

function compileParts(raw: unknown, kind: ModelOutput["kind"], text: string, universe: PoolRef, catalog: CompilerCatalog,
                      intentId: string, target?: IntentFragment): Part[] {
  const output = ModelOutputSchema.safeParse(raw);
  if (!output.success || output.data.kind !== kind) throw invalidOutput();
  const list = output.data.kind === "initial" ? output.data.fragments : output.data.replacement;
  const hint = output.data.questionIndex;
  if (hint !== null && (!list[hint] || list[hint].state !== "needs_input" &&
      list[hint].issueCode !== "UNSUPPORTED_SCOPE")) throw invalidOutput();
  const enabled = catalog.metrics.filter((item) => item.enabled);
  const enabledIds = enabled.map((item) => item.id);
  const chunks = clauses(text);
  const logicChunks = new Set<Span>();
  chunks.forEach((chunk, index) => {
    if (!boundaryCodes(chunk.text, universe.id, enabledIds).includes("UNSUPPORTED_LOGIC")) return;
    logicChunks.add(chunk);
    if (/^\s*(?:或|\bOR\b)/i.test(chunk.text) && index > 0) logicChunks.add(chunks[index - 1]);
    if (/(?:或|或者|\bOR)\s*$/i.test(chunk.text) && chunks[index + 1]) logicChunks.add(chunks[index + 1]);
  });
  const pieces: (Part & { span?: Span })[] = [];

  function block(span: Span, code: IssueCode) {
    if (pieces.some((part) => part.fragment.issueCode === code && part.span && overlaps(part.span, span))) return;
    pieces.push({
      span, rows: [],
      fragment: { id: "", text: span.text.trim().slice(0, 500), state: "unsupported", candidates: [], issueCode: code },
    });
  }

  for (const part of list) {
    const matches = locate(text, part.quote);
    const usesPriorQuote = !matches.length && target?.text.includes(part.quote);
    if ((!matches.length && !usesPriorQuote) || !part.quote.trim()) throw invalidOutput();
    const span = matches[0];
    const contexts = span ? chunks.filter((chunk) => overlaps(span, chunk)) : [];
    const clause = contexts[0];
    const previous = chunks[chunks.indexOf(clause) - 1];
    const carryMetric = clause && previous && /^\s*(?:且|并且|AND\b)/i.test(clause.text) &&
      !enabled.some((metric) => metricWords[metric.id].test(clause.text)) && !logicChunks.has(previous);
    const context = contexts.length === 1 ? (carryMetric ? previous.text + clause.text : clause.text) : part.quote;
    const codes = boundaryCodes(part.quote, universe.id, enabledIds);
    const contextual = boundaryCodes(context, universe.id, enabledIds);
    const blocked = codes.length > 0 || uncertainPredicate(part.quote) ||
      contextual.includes("UNSUPPORTED_BASIS") || contexts.some((chunk) => logicChunks.has(chunk));
    if (part.state === "unsupported") {
      if (part.conditions.length || part.candidates.length ||
          !part.issueCode || !issueText[part.issueCode]) throw invalidOutput();
      pieces.push({
        span, rows: [],
        fragment: { id: "", text: part.quote, state: "unsupported", candidates: [], issueCode: part.issueCode },
      });
      continue;
    }
    if (blocked) continue;
    if (part.conditions.some((row) => row.threshold !== null) && (contexts.length > 1 || usesPriorQuote)) throw invalidOutput();
    if (!part.candidates.length || new Set(part.candidates).size !== part.candidates.length ||
        part.candidates.some((id) => !enabledIds.includes(id))) throw invalidOutput();
    const ambiguous = part.state === "needs_input" && part.issueCode === "AMBIGUOUS_METRIC";
    const missing = part.state === "needs_input" && part.issueCode === "MISSING_THRESHOLD";
    if (ambiguous && (part.conditions.length || part.candidates.some((id) => !activation(context, id))) ||
        missing && part.conditions.some((row) => row.threshold !== null) ||
        part.state === "needs_input" && !ambiguous && !missing ||
        part.state === "mapped" && (part.issueCode !== null || !part.conditions.length ||
          part.conditions.some((row) => row.threshold === null))) throw invalidOutput();
    if (target?.candidates.length && part.candidates.some((id) => !target.candidates.includes(id))) throw invalidOutput();
    if (missing && !part.conditions.length) throw invalidOutput();
    const rows = anchoredConditions(part, usesPriorQuote ? text : part.quote, context, enabled);
    const fragment = {
      id: "", text: part.quote, state: part.state, candidates: part.candidates, issueCode: part.issueCode ?? undefined,
    };
    if (!pieces.some((item) => item.fragment.text === fragment.text && item.fragment.issueCode === fragment.issueCode)) {
      pieces.push({ span, fragment, rows: rows.map((row) => ({ ...row, id: "" })) });
    }
  }

  for (const chunk of chunks) {
    const codes = boundaryCodes(chunk.text, universe.id, enabledIds);
    if (logicChunks.has(chunk) && !codes.includes("UNSUPPORTED_LOGIC")) codes.push("UNSUPPORTED_LOGIC");
    for (const code of codes) block(chunk, code);
    if (codes.length) continue;
    if (uncertainPredicate(chunk.text)) {
      block(chunk, "UNMAPPED");
      continue;
    }
    const related = pieces.filter((piece) => (piece.span && overlaps(piece.span, chunk)) ||
      (!piece.span && kind === "answer"));
    const rows = related.flatMap((piece) => piece.rows);
    const evidence = thresholds(chunk.text);
    const metricMentioned = enabled.some((item) => activation(chunk.text, item.id));
    const thresholdOmitted = evidence.some((atom) => !rows.some((row) =>
      row.op === atom.op && row.threshold === atom.value && row.threshold !== null &&
      (row.unit === atom.unit || atom.unit === null && row.unit === "multiple")));
    if (thresholdOmitted || metricMentioned && !related.length) block(chunk, "UNMAPPED");
  }
  if (!pieces.length || pieces.length > 20 || pieces.flatMap((item) => item.rows).length > 20) throw invalidOutput();
  pieces.sort((a, b) => (a.span?.start ?? 0) - (b.span?.start ?? 0));
  return pieces.map((item, index) => {
    const fragment = { ...item.fragment, id: stableId(intentId, target?.id ?? "initial", index, item.fragment.text) };
    return { fragment, rows: item.rows.map((row, i) => ({
      ...row, id: stableId(fragment.id, i, row.metricId), fragmentId: fragment.id,
    })) };
  });
}

function clarification(parts: Part[], discarded: readonly string[], intentId: string, revision: number,
                       catalog: CompilerCatalog): Clarification | null {
  const unresolved = parts.filter(({ fragment }) => !discarded.includes(fragment.id));
  const scope = unresolved.find(({ fragment }) => fragment.issueCode === "UNSUPPORTED_SCOPE");
  const ambiguity = unresolved.filter(({ fragment }) => fragment.issueCode === "AMBIGUOUS_METRIC")
    .sort((a, b) => Number(stableWords.test(b.fragment.text)) - Number(stableWords.test(a.fragment.text)));
  const part = scope ?? ambiguity[0];
  if (!part) return null;
  const id = stableId(intentId, revision, part.fragment.id);
  if (scope) {
    return { id, fragmentId: part.fragment.id, question: issueText.UNSUPPORTED_SCOPE!,
      options: [{ id: "use-selected-pool", label: "舍弃该范围要求，使用当前固定汽车样本" }], allowText: false };
  }
  const options: Clarification["options"] = part.fragment.candidates.map((metricId) => ({
    id: metricId, metricId, label: catalog.metrics.find((metric) => metric.id === metricId)!.label,
  }));
  if (options.length > 1 && options.length < 6) options.push({ id: "all-candidates", label: "以上口径均设为 AND 条件" });
  return { id, fragmentId: part.fragment.id,
    question: "这段意图应采用哪个口径？", options: options.slice(0, 6), allowText: true };
}

function assemble(parts: Part[], base: Omit<Proposal, "intent">, identity: {
  id: string; revision: number; originalText: string; origin: UserIntent["origin"]; strategyId: string;
}, catalog: CompilerCatalog): Proposal {
  if (parts.length > 20 || parts.flatMap((item) => item.rows).length > 20) throw invalidOutput();
  const { id, revision, originalText, origin, strategyId } = identity;
  const hasLegalPart = parts.some(({ fragment }) => fragment.state !== "unsupported");
  const needsInput = parts.some(({ fragment }) => fragment.state !== "mapped" && !base.discarded.includes(fragment.id));
  return {
    ...base,
    intent: UserIntentSchema.parse({
      id, revision, originalText, origin, state: !hasLegalPart ? "unsupported" : needsInput ? "needs_input" : "draft_ready",
      fragments: parts.map(({ fragment }) => fragment),
      clarification: hasLegalPart && base.rounds < 3 ? clarification(parts, base.discarded, id, revision, catalog) : null,
      draft: hasLegalPart ? {
        id: strategyId, revision, logical: "and", metricVersion: catalog.metricVersion, universe: base.universe,
        conditions: parts.flatMap(({ rows }) => rows),
        intent: { id, revision, decisions: parts.flatMap(({ fragment, rows }) => base.discarded.includes(fragment.id)
          ? [{ fragmentId: fragment.id, action: "discard", conditionIds: [] }]
          : rows.length ? [{ fragmentId: fragment.id, action: "map", conditionIds: rows.map((row) => row.id) }] : []) },
      } : null,
    }),
  };
}

export function compileInitial(raw: unknown, text: string, universe: PoolRef, catalog: CompilerCatalog,
                               origin: UserIntent["origin"]): Proposal {
  const id = randomUUID();
  const parts = compileParts(raw, "initial", text, universe, catalog, id);
  return assemble(parts, { universe, rounds: 0, discarded: [] },
    { id, revision: 1, originalText: text, origin, strategyId: randomUUID() }, catalog);
}

export function compileAnswer(proposal: Proposal, answer: { optionId: string } | { text: string; raw: unknown },
                              catalog: CompilerCatalog): Proposal {
  const { intent } = proposal;
  const question = intent.clarification!;
  const target = intent.fragments.find((fragment) => fragment.id === question.fragmentId)!;
  const parts = intent.fragments.map((fragment) => ({
    fragment, rows: intent.draft?.conditions.filter((row) => row.fragmentId === fragment.id) ?? [],
  }));
  const index = parts.findIndex(({ fragment }) => fragment.id === target.id);
  const discarded = [...proposal.discarded];
  if ("optionId" in answer) {
    if (answer.optionId === "use-selected-pool") discarded.push(target.id);
    else {
      const ids = answer.optionId === "all-candidates" ? target.candidates : [answer.optionId as MetricId];
      parts[index] = {
        fragment: { ...target, state: "needs_input", issueCode: "MISSING_THRESHOLD", candidates: ids },
        rows: ids.map((id) => ({ id: stableId(target.id, id), fragmentId: target.id, metricId: id, op: null,
          threshold: null, unit: catalog.metrics.find((item) => item.id === id)!.unit })),
      };
    }
  } else {
    const replacement = compileParts(answer.raw, "answer", answer.text, proposal.universe, catalog, intent.id, target);
    if (parts[index].rows.some((row) => row.threshold !== null)) throw invalidOutput();
    parts.splice(index, 1, ...replacement);
  }
  return assemble(parts, { universe: proposal.universe, rounds: proposal.rounds + 1, discarded }, {
    id: intent.id, revision: intent.revision + 1, originalText: intent.originalText, origin: intent.origin, strategyId: intent.draft!.id,
  }, catalog);
}
