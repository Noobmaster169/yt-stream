import { expect, test } from "vitest";

import { markQuote } from "./quote-mark";

const text = "## new lines\n[00:30 S11] The Fed will cut in   December, I think\n[00:36 --] and oil is heading higher.";

test("marks the quote where it sits, forgiving whitespace differences in both", () => {
  expect(markQuote(text, "The Fed will cut in December")).toEqual({
    before: "## new lines\n[00:30 S11] ",
    hit: "The Fed will cut in   December",
    after: ", I think\n[00:36 --] and oil is heading higher.",
  });
});

test("a quote across a line break is marked across it, prefix included, the last occurrence wins, and a miss is null", () => {
  expect(markQuote(text, "I think and oil")?.hit).toBe("I think\n[00:36 --] and oil");
  expect(markQuote(text, "S11] The Fed")).toBeNull();
  expect(markQuote("oil up. oil up.", "oil up")).toEqual({ before: "oil up. ", hit: "oil up", after: "." });
  expect(markQuote(text, "the Fed will cut")).toBeNull();
  expect(markQuote(text, "   ")).toBeNull();
});
