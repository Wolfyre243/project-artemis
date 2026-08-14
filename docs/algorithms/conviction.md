# Conviction

**Implementation:** `server/src/ai/conviction.ts` (pure).

## What it answers

"How sure is the _system_, as opposed to how sure the model says it is?"

A language model asked for a confidence returns a number. The number is not
meaningless, but it is not calibrated either, and it is produced by the same
process that produced the claim — so gating on it alone gates a model against
itself. Conviction keeps that number as one term of six and multiplies it by
five facts about the evidence that the model does not control.

## The formula

```
conviction = modelConfidence
           × corroboration
           × consistency
           × freshness
           × citations
           × calibration
```

| Factor            | Definition                                                | Source                                        |
| ----------------- | --------------------------------------------------------- | --------------------------------------------- |
| `modelConfidence` | the model's self-report, clamped to 0-1                   | the verdict                                   |
| `corroboration`   | `min(1, independentSources / AI_MIN_INDEPENDENT_SOURCES)` | [corroboration](./corroboration.md)           |
| `consistency`     | `agreementRatio`, or `0.6` when nothing is directional    | corroboration                                 |
| `freshness`       | `max(0.5, 0.5 ^ (freshestAgeHours / halfLife))`           | corroboration                                 |
| `citations`       | `min(1, resolvedCitations / AI_MIN_CITATIONS)`            | `validateVerdict`                             |
| `calibration`     | `1.0` until enough forecasts are graded                   | [forecast grading](./forecast-calibration.md) |

Each ratio caps at 1: exceeding a bar is not extra credit. Eight sources is not
twice as convincing as four when three was enough, and letting it be would mean
one strong term could mask a weak one.

`resolvedCitations` counts only the citations that survived being matched back
against the articles the model was actually shown. A model that invents a source
therefore makes its own verdict _weaker_, which is the property worth having.

## Hard blockers

Checked before the arithmetic. Any of them returns `conviction: 0` regardless of
the product:

- `too_few_sources` — fewer clusters than `AI_MIN_INDEPENDENT_SOURCES`
- `contradicted` — more clusters disagree than agree
- `too_few_citations` — fewer resolved citations than `AI_MIN_CITATIONS`

These are not penalties. A case with one source behind it is not a weaker case
in the same units as a well-sourced one; it is a case where no call should be
made. Multiplying it down to 0.4 would leave it comparable with a genuinely
mediocre verdict, which it is not.

`too_few_sources` is also checked _before_ the model is called at all
(`VerdictService.judge`), so a thin case costs nothing.

## What 0.80 means, and what it does not

`AI_CONVICTION_THRESHOLD` defaults to 0.80 and the gate is inclusive.

**It is a policy score, not a probability.** Until at least
`AI_CALIBRATION_MIN_SAMPLES` forecasts have been graded, `calibration` is
exactly 1.0 and 0.80 means "cleared the bar we set", nothing more. It does not
mean the call is right 80% of the time, and no Telegram string is allowed to
imply that it does — the track-record line is printed only once there is a
measured hit rate to print.

## Limitations

- **The factors are judgement calls, not fitted parameters.** The 0.6 for absent
  directionality, the 0.5 freshness floor, the 12-hour half-life: all chosen for
  shape, none estimated from data. They are config, and the point of the
  `factors` jsonb column on `forecast` is that a later tuning does not silently
  rewrite what past verdicts were measured against.
- **Multiplicative aggregation is unforgiving.** Six factors at 0.9 each produce
  0.53, well under the bar. This is intentional — a call should need every leg
  to hold — but it means the threshold cannot be read as "90% confident on
  average".
- **Agreement is not correctness.** See the corroboration limitations.
