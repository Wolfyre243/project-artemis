import { createHash } from 'node:crypto';

/**
 * A stable identity for a headline, ignoring the parts wires rewrite.
 *
 * Publisher prefixes ("Reuters -", "UPDATE 2-"), casing, punctuation and
 * whitespace all vary between syndicated copies of one story while the words do
 * not, so normalising those away collapses the copies onto one fingerprint.
 * Deliberately not fuzzy: near-duplicate detection by edit distance would need
 * to compare against every headline in the window, and exact-match-after-
 * normalisation catches the syndication case that actually costs money.
 *
 * This lives in `news/` rather than `ai/` because two callers need it and they
 * sit on opposite sides of the AI boundary: the reading filter uses it to avoid
 * paying to read the same story twice, and `NewsService` stores it on every row
 * so corroboration can later tell four wires apart from four sources.
 */
export function headlineFingerprint(headline: string): string {
  return createHash('sha1').update(normalizeHeadline(headline)).digest('hex');
}

const WIRE_PREFIX =
  /^(update\s*\d*|exclusive|breaking|correct(?:ed|ion)?)\s*[-:—]\s*/i;
const PUBLISHER_PREFIX = /^[a-z0-9 .&']{2,20}\s+[-—]\s+/i;

export function normalizeHeadline(headline: string): string {
  return headline
    .trim()
    .replace(WIRE_PREFIX, '')
    .replace(PUBLISHER_PREFIX, '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
