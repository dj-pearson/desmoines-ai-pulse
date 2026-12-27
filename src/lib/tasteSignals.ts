/**
 * One category of evidence behind the For You ranking, from
 * get_my_taste_signals (20261228081210). Everything here has already been
 * decided by the database; this file only puts it into words.
 */
export interface TasteSignal {
  /** events.category, or "" for events that have none. */
  category: string;
  likes: number;
  boosts: number;
  opens: number;
  skips: number;
  saves: number;
  views: number;
  last_signal_at: string | null;
  /** "less" when swipes push the category down and nothing was saved or viewed. */
  direction: string;
}

export function signalName(signal: Pick<TasteSignal, "category">): string {
  return signal.category || "Events with no category";
}

const count = (n: number, one: string, many: string) => (n > 0 ? [`${n} ${n === 1 ? one : many}`] : []);

/** "6 likes, 2 saves in your history" */
export function signalEvidence(signal: TasteSignal): string {
  const swipes = [
    ...count(signal.likes, "like", "likes"),
    ...count(signal.boosts, "boost", "boosts"),
    ...count(signal.opens, "opened", "opened"),
    ...count(signal.skips, "skip", "skips"),
  ];
  const history = [...count(signal.saves, "save", "saves"), ...count(signal.views, "view", "views")];
  return [...swipes, ...history].join(", ") + (history.length > 0 ? " in your history" : "");
}

/** "Music: 6 likes" or "Showing you less Sports: 4 skips" */
export function signalSentence(signal: TasteSignal): string {
  const name = signalName(signal);
  const subject = signal.direction === "less" ? `Showing you less ${name}` : name;
  return `${subject}: ${signalEvidence(signal)}`;
}
