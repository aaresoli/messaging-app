export type TextPart = { text: string; href?: string };

const URL_PATTERN = /\bhttps?:\/\/[^\s<>"]+/gi;
const TRAILING = /[.,!?;:'*。，、！？；：」』）】…]$/;
const OPENER: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

const count = (text: string, char: string) => text.split(char).length - 1;

/** Drops the punctuation that ends the sentence rather than the address. */
const trimUrl = (url: string) => {
  let trimmed = url;
  while (trimmed) {
    const last = trimmed[trimmed.length - 1];
    const opener = OPENER[last];
    const unmatched = opener && count(trimmed, last) > count(trimmed, opener);
    if (!unmatched && !TRAILING.test(trimmed)) break;
    trimmed = trimmed.slice(0, -1);
  }
  return trimmed;
};

const isWebAddress = (url: string) => {
  try {
    return /^https?:$/.test(new URL(url).protocol);
  } catch {
    return false;
  }
};

export const splitLinks = (text: string): TextPart[] => {
  const parts: TextPart[] = [];
  let end = 0;
  for (const match of text.matchAll(URL_PATTERN)) {
    const url = trimUrl(match[0]);
    if (!isWebAddress(url)) continue;
    if (match.index > end) parts.push({ text: text.slice(end, match.index) });
    parts.push({ text: url, href: url });
    end = match.index + url.length;
  }
  if (end < text.length) parts.push({ text: text.slice(end) });
  return parts;
};
