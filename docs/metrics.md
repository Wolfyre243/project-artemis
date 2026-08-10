# Metrics Documentation

This document will grow as we discover more approaches to score a stock.

## Primary Metrics

**Factor / multi-factor models**

- Value: low P/E, P/B, EV/EBITDA, earnings yield.
- Momentum: 6–12 month past returns (often skipping the most recent month to
  avoid short-term reversal).
- Quality / profitability: high ROE, ROA, gross profitability, low accruals,
  strong balance-sheet metrics (e.g., Piotroski F-Score components).
- Growth: earnings/revenue growth, estimate revisions.
- Low volatility / defensive: low beta or realized volatility.
- Size, investment, etc.

**Momentum and trend-following**

- Time-series: price above moving averages (SMA/EMA), positive MACD, rising ADX
  with +DI > –DI.
- Cross-sectional: rank by recent returns and go long winners / short losers.
- Works best on intermediate horizons (weeks to months).

**Mean-reversion / statistical arbitrage**

- Short-term overreactions: RSI extremes, distance from moving averages or
  Bollinger Bands, z-score of price or residual vs. peers.
- Pairs or basket trading: cointegrated spreads that diverge beyond 2 standard
  deviations are expected to converge.
- Typically shorter holding periods (hours to days/weeks).

**Technical and microstructure features**

- RSI, MACD, volume-price trends, VWAP distance, order-flow imbalance (net bid
  vs. ask volume changes), short interest / borrow rates, gap analysis.

**Machine learning and ensemble models**

- Gradient boosting (XGBoost, LightGBM) — workhorses for tabular data.
- Random forests, neural nets (including LSTMs/Transformers for sequences).
- Supervised learning framed as return prediction or classification (will the
  stock outperform the median / its sector?).
- Features combine traditional factors + technicals + alternative data.
- Ensemble / multi-model approaches (e.g., half traditional factors, half ML)
  with interpretability layers so portfolio managers understand the drivers.
- Regime detection (Gaussian mixtures, unsupervised methods) to condition
  signals on market state.

**Sentiment analysis**

- NLP / LLMs classify news or filings as positive/negative/neutral and produce
  polarity scores.
- Social-media volume and sentiment, web traffic, credit-card data, satellite
  imagery of facilities, etc.
