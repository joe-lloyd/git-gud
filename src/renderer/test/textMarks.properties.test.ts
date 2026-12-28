import { expect, it } from "vitest";
import { array, assert, constantFrom, nat, property, string, tuple } from "fast-check";
import { classifyResolved, diffBlock, markRanges, wordRanges, type BlockLine, type Range } from "../lib/conflictDiff";
import { findInLines, markHtmlMatches } from "../lib/findInText";
import { highlightLines } from "../lib/highlight";

const line = string({ unit: "grapheme-ascii", maxLength: 30 });
const word = string({ unit: "grapheme-ascii", minLength: 1, maxLength: 3 });
const letter = constantFrom("a", "A", "b", "İ", "ß", "é");
const ranges = array(
  tuple(nat(30), nat(8)).map(([start, length]): Range => [start, start + length]),
  { maxLength: 4 },
);

const ENTITIES = new Map([
  ["&lt;", "<"],
  ["&gt;", ">"],
  ["&quot;", '"'],
  ["&#x27;", "'"],
  ["&amp;", "&"],
]);

const highlighted = (code: string) => highlightLines(code, "typescript").join("\n");
const withoutMarks = (html: string) => html.replaceAll(/<\/?mark[^>]*>/g, "");
const textOf = (html: string) => html.replaceAll(/<[^>]*>/g, "").replaceAll(/&[^;]+;/g, (entity) => ENTITIES.get(entity) ?? entity);
const markedText = (html: string) => Array.from(html.matchAll(/<mark[^>]*>(.*?)<\/mark>/gs), ([, inside]) => textOf(String(inside))).join("");
const findAll = (code: string, query: string) => findInLines([code], query).map(({ start, end }): Range => [start, end]);

const isInside = (marked: Range[], index: number) => marked.some(([start, end]) => index >= start && index < end);
const textOutside = (text: string, marked: Range[]) => text.split("").filter((_, index) => !isInside(marked, index)).join("");
const sharedLines = (side: BlockLine[]) => side.filter(({ same }) => same).map(({ text }) => text);

it("adds marks to any highlighted line without changing its code", async () => {
  await assert(
    property(line, ranges, (code, marked) => {
      const html = markRanges(highlighted(code), marked);
      expect(withoutMarks(html)).toBe(highlighted(code));
      expect(textOf(html)).toBe(code);
    }),
  );
});

it("marks exactly the text that was searched for", async () => {
  await assert(
    property(line, word, (code, query) => {
      const hits = findAll(code, query);
      const html = markHtmlMatches(highlighted(code), hits, [0, query.length]);
      expect(markedText(html).toLowerCase()).toBe(query.toLowerCase().repeat(hits.length));
    }),
  );
});

it("finds only text that matches, whatever letters come before it", async () => {
  await assert(
    property(string({ unit: letter, maxLength: 12 }), string({ unit: letter, minLength: 1, maxLength: 2 }), (code, query) => {
      const found = findAll(code, query).map(([start, end]) => code.slice(start, end).toLowerCase());
      expect(found).toEqual(found.map(() => query.toLowerCase()));
    }),
  );
});

it("leaves the same text on both sides once the changed words are taken out", async () => {
  await assert(
    property(line, line, (current, incoming) => {
      const changed = wordRanges(current, incoming);
      expect(textOutside(current, changed.a)).toBe(textOutside(incoming, changed.b));
    }),
  );
});

it("pairs the same shared lines on both sides of any conflict", async () => {
  await assert(
    property(array(word, { maxLength: 8 }), array(word, { maxLength: 8 }), (current, incoming) => {
      const block = diffBlock(current, incoming);
      expect(sharedLines(block.current)).toEqual(sharedLines(block.incoming));
      expect(block.current.map(({ text }) => text)).toEqual(current);
      expect(block.incoming.map(({ text }) => text)).toEqual(incoming);
    }),
  );
});

it("traces every line of a conflict back to one of its sides", async () => {
  await assert(
    property(array(word), array(word), (ours, theirs) => {
      const [current, incoming] = [ours.join("\n"), theirs.join("\n")];
      const file = { path: "a.ts", sections: [{ kind: "conflict" as const, current, incoming, currentLabel: "HEAD", incomingLabel: "topic" }] };
      const strangers = classifyResolved([...ours, ...theirs], file).filter((origin) => !["current", "incoming", "both", "blank"].includes(origin));
      expect(strangers).toEqual([]);
    }),
  );
});
