import { growthReplay, shrinkReplay } from "./growth";
import { rewriteReplay } from "./rewrite";
import { count, firstStage, tellerOf } from "./teller";
import type { ChangeFacts, Replay } from "./types";
import { castOf, sceneryOf } from "./view";

function hugeReplay(facts: ChangeFacts): Replay {
  const { summary, before, after } = facts;
  const teller = tellerOf(sceneryOf(facts), firstStage(facts, castOf(before.length > 0 ? before : after, () => false)));
  const caption = `Changes more than ${count(Math.max(before.length, after.length), "commit")} on ${summary.branch}`;
  teller.play({ motion: "mark", caption, hot: teller.stage().branch, detail: { title: summary.branch, card: "", files: [] } });
  return teller.replay();
}

export function replayOf(facts: ChangeFacts): Replay {
  if (facts.isCut) return hugeReplay(facts);
  if (facts.before.length === 0) return growthReplay(facts);
  return facts.after.length === 0 && facts.upstream.commits.length === 0 ? shrinkReplay(facts) : rewriteReplay(facts);
}
