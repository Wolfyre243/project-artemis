# Article intelligence

**Implementation:** `server/src/ai/article-intel.filter.ts`,
`server/src/ai/intel.validator.ts` **Rule type:** `ai_conviction`, and the
`discovery_source='ai'` admission path

## Formula

```
# Stage 1 — the free gate. Nothing below costs a token.
normalize(headline)   = lowercase, strip wire prefix, strip punctuation, collapse spaces
fingerprint(headline) = sha1(normalize(headline))

readable(article) =
      len(headline) >= 24
  and fingerprint(headline) not claimed in the last 48h
  and (symbolCount >= 1 or hasCatalystPhrase(headline + summary))

# Stage 2 — one model call per batch of N readable articles.
readings = extract(batch)                       # structured output, no prose

# Stage 3 — the free guard. Applied to every symbol the model named.
verified(sym) = universe.get(upper(trim(sym))) exists
                and isMajorListing(that entry)

# Stage 4 — admission. All four must hold.
admissible(reading, sym) =
      role(sym) == primary
  and direction(sym) == bullish
  and reading.forwardLooking
  and reading.confidence   >= AI_ADMISSION_CONFIDENCE
  and sym.confidence       >= AI_ADMISSION_CONFIDENCE

# The score stored beside the deterministic one, on the same 0-100 scale.
aiScore = 50 + 50 * clamp(confidence, 0, 1) * clamp(sentiment, -1, 1)
```

## Intuition

The deterministic news path can only see a symbol it can already name. It
matches cashtags and company names against the generated ticker universe and
counts keywords — so "Contract manufacturer wins $2bn order from unnamed
hyperscaler" is invisible, and "Regulator clears the second-line indication" is
invisible, and both are exactly the kind of article worth acting on before the
price has moved. Reading meaning rather than matching strings is what the model
is for.

That reading is only affordable because almost none of the feed reaches it. The
general-news endpoints are mostly stubs, mostly market commentary, and — above
all — mostly the same press release rewritten by four wires. Stage 1 throws all
three away for free, and the headline fingerprint is the largest single saving:
normalising away the wire prefix, the casing and the punctuation collapses every
syndicated copy of one story onto one identity, and only the first copy is ever
paid for. What survives goes out in batches, because the instructions are the
bulk of an extraction prompt and sending them once for twelve articles instead
of twelve times is close to an order of magnitude.

Stage 3 is what makes the whole arrangement safe. `docs/PLAN.md` §4.5 says
deterministic rules decide; this feature deliberately relaxes that, and the AI
may write a `ticker` row on its own judgement. So the judgement it is allowed to
exercise is narrowed to _which_ real symbol matters. Every ticker it emits is
looked up in `data/ticker-universe.json` and dropped if it is not there or is
not listed on a venue Artemis acts on. A hallucinated ticker cannot reach the
universe however confident the model was, because existence is not something the
model gets a vote on.

Two further containments keep the relaxation from spreading. The AI writes
`ticker.ai_score` and never `ticker.score` — `SignalService.rescore` owns that
column, rewrites it on every signal from structured rows alone, and it is what
the alert gate and the future decision engine read. And when a conviction does
reach the rule engine it arrives as a single number in Redis, thresholded by an
ordinary evaluator, so the resulting `signal` row is as structured and auditable
as any other. No model text ever crosses into a decision.

## Parameters used

Defaults, all overridable from the environment:

| Parameter                    | Default   | Why                                                                                              |
| ---------------------------- | --------- | ------------------------------------------------------------------------------------------------ |
| `AI_ADMISSION_CONFIDENCE`    | `0.6`     | The bar for acting on a reading, inclusive. Set by the user.                                     |
| `AI_ARTICLE_BATCH_SIZE`      | `12`      | Articles per call. Larger amortises the instructions further but degrades per-article attention. |
| `AI_MAX_ARTICLES_PER_PASS`   | `60`      | Ceiling per poll, so one busy cycle cannot spend a day's budget.                                 |
| `AI_MAX_ADMISSIONS_PER_SCAN` | `5`       | Mirrors `MAX_ADMISSIONS_PER_SCAN` in the deterministic funnel.                                   |
| `AI_MAX_ADMISSIONS_PER_DAY`  | `20`      | Redis-counted, so a restart loop cannot reset it.                                                |
| `AI_DAILY_TOKEN_BUDGET`      | `2000000` | Hard ceiling. Reserved before each call, reconciled after.                                       |
| `AI_ANALYZE_OUTSIDE_SESSION` | `false`   | Overnight wire noise is the cheapest thing to skip.                                              |

Fixed constants, in `article-intel.filter.ts`: minimum headline length 24
characters, headline fingerprint TTL 48 hours, and a ~40-word catalyst phrase
list. The list is kept short deliberately — a long one matches everything, and a
filter that matches everything is not a filter, it is a bill.

Seeded rule `AI conviction extreme`: `bullishThreshold: 80`,
`bearishThreshold: 20`, `tier: 'ai'`, `cooldownSeconds: 21600`. It is the only
seeded `ai`-tier rule, so it is what exercises the RAG digest worker.

## Limitations

- **A confident model is still a wrong model.** The validator proves a symbol
  exists; nothing proves the article means what the model said it means. The
  containment is that a mistake costs one polled ticker slot and one Telegram
  message, not a trade — admission does not size a position, and `ticker.score`
  is untouched.
- **Exact-match deduplication misses real rewrites.** Normalising the headline
  catches syndicated copies, which is where the money is, but a wire that
  genuinely rephrases a story ("Acme lifts outlook" vs "Acme raises full-year
  guidance") fingerprints differently and is read twice. Near-duplicate
  detection by edit distance would catch it and would cost a comparison against
  every headline in the window.
- **The catalyst list is a keyword list.** It reintroduces, on a much smaller
  scale, the weakness the AI pass exists to fix: an article describing a genuine
  catalyst in words the list does not contain, and naming no symbol, is never
  read. Widening the list trades that against cost directly.
- **`aiScore` is a mapping, not a model output.** Confidence times sentiment is
  a judgement call chosen so the number is comparable with `computeScore`'s
  output, not a calibrated probability. Asking the model for a 0-100 score
  directly was the alternative and was rejected: it has no stable scale to
  anchor such a number to, and the readings drift between calls.
- **Peer symbols are inert.** They are recorded and they feed theme breadth, but
  they cannot admit anything and are given `neutral` direction, because an
  article about a customer says nothing directional about its supplier that the
  article itself asserted.
- **A missing universe file disables most of this.** Without
  `TICKER_UNIVERSE_PATH`, `validateIntel` drops every symbol the model names —
  correctly, since nothing can be verified, but the pass then reads articles and
  admits nothing.
- **Cost scales with feed breadth, not with usefulness.** Enabling more
  general-news adapters multiplies stage-1 input without necessarily adding
  distinct stories. The daily token budget is the backstop, and it refuses
  rather than degrading.
