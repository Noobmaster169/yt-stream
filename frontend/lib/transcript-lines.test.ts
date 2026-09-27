import { expect, test } from "vitest";

import type { Segment, Speaker } from "./api/schemas";
import { toLines } from "./transcript-lines";

const w = (text: string, t0: number, speaker_id: string | null) => ({ w: text, t0, t1: t0 + 0.4, p: 1, speaker_id });
const segment = (id: number, words: Segment["words"], text = words.map((x) => x.w).join(" ")): Segment => ({
  id, session_id: "s", t0: words[0]?.t0 ?? 0, t1: 99, text, words,
});
const merged: Speaker = { speaker_id: "S2", first_seen_t: 0, last_seen_t: 0, talk_s: 0, merged_into: "S1" };

test("a segment splits into runs of the same resolved speaker", () => {
  const lines = toLines([segment(1, [w("a", 0, "S1"), w("b", 1, "S2"), w("c", 2, "S3"), w("d", 3, null)])], [merged], { 1: 5 });
  expect(lines.map((l) => [l.key, l.speakerId, l.text, l.t0, l.revision])).toEqual([
    ["1:0", "S1", "a b", 0, 5],
    ["1:1", "S3", "c", 2, 5],
    ["1:2", null, "d", 3, 5],
  ]);
});

test("a segment without words is one unlabelled line", () => {
  expect(toLines([segment(4, [], "raw")], [], {})).toEqual([{ key: "4:0", segmentId: 4, t0: 0, speakerId: null, text: "raw", revision: 0 }]);
});
