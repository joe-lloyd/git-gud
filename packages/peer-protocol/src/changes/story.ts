import { catchUpReplay, growthReplay, shrinkReplay } from "./growth";
import { withoutReplaced } from "./match";
import { rewriteReplay } from "./rewrite";
import { count, firstStage, tellerOf } from "./teller";
import type { ChangeFacts, CommitFacts, Replay } from "./types";
import { type Cast, briefOf, sceneryOf } from "./view";

function hugeReplay(facts: ChangeFacts): Replay {
  const { summary, before, after, upstream } = facts;
  const teller = tellerOf(sceneryOf(facts), firstStage(facts, briefOf(before)));
  const { ids, cards }: Cast = briefOf(after);
  teller.play({
    motion: "add",
    caption: `Changes more than ${count(Math.max(before.length, after.length), "commit")} on ${summary.branch}`,
    hot: ids,
    detail: { title: summary.branch, card: "", files: [] },
    change: { branch: ids, tip: ids[0] ?? teller.ground, cards, isMoved: upstream.commits.length > 0 },
  });
  return teller.replay();
}

const isEmpty = (commits: CommitFacts[]): boolean => commits.length === 0;

export function replayOf(facts: ChangeFacts): Replay {
  if (facts.isCut) return hugeReplay(facts);
  const isOnNewGround = facts.upstream.commits.length > 0;
  const own = { ...facts, before: withoutReplaced(facts.before, facts.upstream.commits) };
  if (isOnNewGround && isEmpty(own.before) && isEmpty(own.after)) return catchUpReplay(own);
  if (isEmpty(facts.before)) return growthReplay(facts);
  return !isOnNewGround && isEmpty(facts.after) ? shrinkReplay(facts) : rewriteReplay(own);
}
