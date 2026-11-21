// A council: one question put to a few agents that each hold a different stance. They first answer
// without seeing each other (so no one leans on another's answer), then read the others and reply —
// rebutting, or changing their mind — and the votes are counted. The user decides; the council shows
// where the stances agree, where they stay apart, and what each one rests on.
//
// What is here is the part that needs no session: the stances, what each member is told, how an
// answer is read, and how the votes are counted. main.ts runs the members (runCouncil).

export type Vote = "for" | "against" | "conditional";

/** How a member is drawn in the app: round and calm, spiky and eager, or wavy and loose. */
export type Shape = "round" | "spiky" | "wavy";

export type Stance = { id: string; name: string; shape: Shape; brief: string };

/** The three that sit by default: enough for a majority, far enough apart to disagree. */
export const STANCES: Stance[] = [
  {
    id: "cautious",
    name: "Cautious",
    shape: "round",
    brief:
      "You look for what this could break and what it would cost later: failure cases, what cannot be undone, what gets harder to maintain, " +
      "what has not been checked. You are not against change; you want to know the price before paying it.",
  },
  {
    id: "bold",
    name: "Bold",
    shape: "spiky",
    brief:
      "You look for the value of acting now and the cost of not acting: what gets better and for whom, the smallest version that would already help, " +
      "what waiting or over-building would lose. You are not reckless; you want the work to ship and be learned from.",
  },
  {
    id: "user",
    name: "User's side",
    shape: "wavy",
    brief:
      "You speak for the people who will use the result: what they see and have to understand, whether it does what they would expect, " +
      "what would confuse or surprise them. Whether it is elegant inside matters to you only where it shows outside.",
  },
];

/** One thing an answer rests on. `evidence` is what can be checked: a file and line, a command's output, a quoted fact. */
export type Reason = { point: string; evidence: string };

export type Opinion = {
  vote: Vote;
  /** The position in a sentence. */
  claim: string;
  reasons: Reason[];
  /** For a conditional vote: what has to hold for it to be a yes. */
  condition: string;
};

/** A member's answer after reading the others. */
export type Reply = Opinion & {
  /** It votes otherwise than it first did. */
  changed: boolean;
  /** What it holds against another member's answer (`to` is that member's id). */
  rebuttals: { to: string; point: string }[];
};

export type Verdict = {
  outcome: "for" | "against" | "split";
  /** Votes that rest on something checkable. */
  tally: Record<Vote, number>;
  /** Members whose vote was not counted: it named nothing that can be checked. */
  ungrounded: string[];
  /** What the conditional votes ask for. */
  conditions: { member: string; condition: string }[];
};

const REASONS = {
  type: "array",
  maxItems: 4,
  items: {
    type: "object",
    properties: {
      point: { type: "string", description: "One sentence." },
      evidence: { type: "string", description: "What can be checked: a file and line you read, a command's output, a fact you quote. Empty if you have none." },
    },
    required: ["point", "evidence"],
  },
};

const OPINION_PROPS = {
  vote: { type: "string", enum: ["for", "against", "conditional"], description: "conditional: yes, but only if `condition` holds." },
  claim: { type: "string", description: "Your position in one sentence." },
  reasons: REASONS,
  condition: { type: "string", description: "For a conditional vote, what has to hold. Otherwise empty." },
};

export const OPINION_SCHEMA = { type: "object", properties: OPINION_PROPS, required: ["vote", "claim", "reasons", "condition"] };

export const REPLY_SCHEMA = {
  type: "object",
  properties: {
    ...OPINION_PROPS,
    changed: { type: "boolean", description: "True if you now vote otherwise than in your first answer." },
    rebuttals: {
      type: "array",
      maxItems: 3,
      items: {
        type: "object",
        properties: { to: { type: "string", description: "The id of the member you answer." }, point: { type: "string", description: "One or two sentences." } },
        required: ["to", "point"],
      },
    },
  },
  required: ["vote", "claim", "reasons", "condition", "changed", "rebuttals"],
};

/** What a member is, for the whole council. */
export function systemPrompt(s: Stance): string {
  return (
    `You sit on a council of ${STANCES.length} that is asked one question about a software project. Your stance: ${s.name}. ${s.brief}\n\n` +
    "A stance is where you look from, not a conclusion you owe. Vote the way the evidence points: a vote your stance would like but that you cannot ground is worth nothing here, " +
    "and only votes that rest on something checkable are counted.\n\n" +
    "You may read the project (Read, Grep, Glob) to check what you say; you cannot change anything. Read what the question is about before answering, and name what you read as evidence. " +
    "Keep it short: a claim of one sentence, at most four reasons of one sentence each. Answer in the language of the question."
  );
}

/** The first round: the question alone. */
export function openingPrompt(question: string): string {
  return `The question put to the council:\n\n${question}\n\nGive your answer. The other members answer at the same time and you do not see theirs yet.`;
}

const said = (o: Opinion) =>
  `vote: ${o.vote}${o.vote === "conditional" && o.condition ? ` (if: ${o.condition})` : ""}\nclaim: ${o.claim}\n` +
  o.reasons.map((r) => `- ${r.point}${r.evidence ? ` [evidence: ${r.evidence}]` : " [no evidence given]"}`).join("\n");

/** The second round: the question, the member's own answer, and the others'. */
export function rebuttalPrompt(question: string, self: Stance, own: Opinion, others: { stance: Stance; opinion: Opinion }[]): string {
  return (
    `The question put to the council:\n\n${question}\n\nYour first answer (${self.name}):\n${said(own)}\n\n` +
    others.map((o) => `The answer of ${o.stance.name} (id: ${o.stance.id}):\n${said(o.opinion)}`).join("\n\n") +
    "\n\nNow give your final answer. Where another member is wrong or rests on something that does not hold, say so in `rebuttals` (check it in the project first if you can). " +
    "Where another member has shown you something you missed, change your vote and set `changed`: holding a position against the evidence is the one thing a member must not do. " +
    "Do not repeat your first answer's reasons unless they answer the others."
  );
}

const VOTES: Vote[] = ["for", "against", "conditional"];
const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** An answer as a member gave it, made safe to show and count; null when it is no answer at all. */
export function readOpinion(raw: unknown): Opinion | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (!VOTES.includes(o.vote as Vote) || !text(o.claim, 1)) return null;
  const reasons = (Array.isArray(o.reasons) ? o.reasons : [])
    .map((r) => ({ point: text((r as Record<string, unknown>)?.point, 400), evidence: text((r as Record<string, unknown>)?.evidence, 400) }))
    .filter((r) => r.point)
    .slice(0, 4);
  return { vote: o.vote as Vote, claim: text(o.claim, 600), reasons, condition: o.vote === "conditional" ? text(o.condition, 400) : "" };
}

/** The same for a second-round answer. `members` are the ids a rebuttal may be addressed to (the member's own left out). */
export function readReply(raw: unknown, first: Opinion, members: string[]): Reply | null {
  const o = readOpinion(raw);
  if (!o) return null;
  const r = raw as Record<string, unknown>;
  const rebuttals = (Array.isArray(r.rebuttals) ? r.rebuttals : [])
    .map((x) => ({ to: text((x as Record<string, unknown>)?.to, 40), point: text((x as Record<string, unknown>)?.point, 500) }))
    .filter((x) => x.point && members.includes(x.to))
    .slice(0, 3);
  // Whether it changed is read off the votes: a member may say it did not while voting otherwise.
  return { ...o, changed: o.vote !== first.vote, rebuttals };
}

/** A vote counts when at least one of its reasons names something that can be checked. */
export const grounded = (o: Opinion) => o.reasons.some((r) => r.evidence.length > 0);

/**
 * The count: for and conditional together against against, among the votes that are grounded.
 * A tie, or nothing grounded at all, is a split.
 */
export function verdictOf(final: Record<string, Opinion>): Verdict {
  const tally: Record<Vote, number> = { for: 0, against: 0, conditional: 0 };
  const ungrounded: string[] = [];
  const conditions: Verdict["conditions"] = [];
  for (const [member, o] of Object.entries(final)) {
    if (!grounded(o)) {
      ungrounded.push(member);
      continue;
    }
    tally[o.vote]++;
    if (o.vote === "conditional" && o.condition) conditions.push({ member, condition: o.condition });
  }
  const yes = tally.for + tally.conditional;
  return { outcome: yes > tally.against ? "for" : tally.against > yes ? "against" : "split", tally, ungrounded, conditions };
}
