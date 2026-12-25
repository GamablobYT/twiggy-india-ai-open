import { isKnownAllergen, normalizeAllergens } from "./safety";

// Reads what someone typed: dish words, limits, allergies, and spelling, in English and Hinglish.

export const STOP = new Set(("a an the i me my we us you your want need get give order find show some something anything any food foods dish dishes " +
  "item items please for from of in on with and or to under below that is are am near nearby good best nice tasty great light fresh " +
  "lunch dinner breakfast snack meal eat eating have having like would restaurant restaurants place places two one options option friendly " +
  "arrive arrives arriving deliver delivers delivered delivery reach reaches minute minutes min mins hour rupees rs inr office team party " +
  "family friend friends people kids everyone hungry today tonight now quickly fast quick asap cheap cheapest affordable popular recommended " +
  "recommend suggest suggestion surprise whatever they them their make it do can could just very really also but so my allergic allergy allergies " +
  "vegetarian budget max maximum price cost total around about portion portions plate plates serving servings order's i'm " +
  // Hinglish. "do" is two, or part of "give me".
  "kuch mujhe mujhko hume mere mera meri liye chahiye chaiye mangwa mangwao mangwado manga mangao mangado bhej bhejo bhejdo de dedo dena dijiye lao kar karo kardo " +
  "ek teen bhai yaar hai hain hu hoon ka ki ke ko se mein aaj abhi khana khane khila khilao accha acha achha acchi sa si wala wali wale aur koi lagi bhook dost doston ghar").split(" "));
/** Words that say nothing about what someone wants. A query made only of these is a reason to ask. */
export const NO_HINT = new Set(("a an the i im am me my we us you your it that this want need get give order find show make do can could please for to of in on " +
  "and with some something anything any whatever surprise recommend suggest food foods dish dishes item items eat eating have having like would " +
  "nice good best tasty great yummy delicious hungry one two three four five now today just really very so " +
  "kuch mujhe mere mera liye chahiye chaiye mangwa mangwao mangwado manga mangao bhej bhejo bhejdo de dedo khila khilao khana khane kar karo kardo bhai yaar hai sa accha acha achha badhiya koi bhook lagi").split(" "));
const SYNONYMS: Record<string, string> = {
  biriyani: "biryani", briyani: "biryani", biriani: "biryani", dessert: "desserts", sweet: "desserts",
  mithai: "desserts", meetha: "desserts", murgh: "chicken", jhinga: "prawn", shrimp: "prawn", anda: "egg", ande: "egg", noodle: "noodles",
  murga: "chicken", murgi: "chicken", chawal: "rice", machli: "fish", machhli: "fish", kekda: "crab", gosht: "mutton",
};

export const words = (s: string) => s.toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9 ]+/g, " ").split(" ").filter(Boolean);
const singular = (w: string) => (w.length > 3 ? w.replace(/s$/, "") : w);
export const canon = (w: string) => {
  const s = singular(w);
  return singular(SYNONYMS[w] ?? SYNONYMS[s] ?? s);
};

function editDistance(a: string, b: string) {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = row;
  }
  return prev[b.length]!;
}

/** Fixes a misspelt word only when the catalogue has no exact match for it. */
export function correct(word: string, vocabulary: Set<string>) {
  if (vocabulary.has(word) || word.length < 5) return word;
  const allowed = word.length >= 7 ? 2 : 1;
  let best = word, bestDistance = allowed + 1;
  for (const v of vocabulary) {
    if (Math.abs(v.length - word.length) > allowed) continue;
    const d = editDistance(word, v);
    if (d < bestDistance) [best, bestDistance] = [v, d];
  }
  return best;
}

type Parsed = {
  terms: string[]; unknown: string[]; avoid: string[]; unchecked: string[]; vegOnly: boolean; jain: boolean;
  minSpice?: number; maxSpice?: number; maxPrice?: number; maxEta?: number; sort?: "price" | "eta";
};

const LIMIT = String.raw`\b(?:under|below|within|upto|up to|less than|not more than|no more than|at most|max(?:imum)?(?: of)?|budget(?: of| is)?|in)\s*(?:rs\.?|inr|₹)?\s*`;
const TIME_LIMIT = new RegExp(String.raw`${LIMIT}(\d{1,3})\s*(?:m|min|mins|minutes?)\b`);
const PRICE_LIMIT = new RegExp(String.raw`${LIMIT}(\d{2,5})\b(?!\s*(?:m|min|mins|minutes?|people|persons?)\b)|₹\s*(\d{2,5})\b|\b(\d{2,5})\s*(?:rs|rupees|bucks|max)\b`);
/** "300 ke andar", "300 se kam", "30 minute mein". */
const HINDI_LIMIT = String.raw`\s*(?:ke andar|ke andr|ke niche|ke neeche|se kam|tak)\b`;
const HINDI_TIME = new RegExp(String.raw`\b(\d{1,3})\s*(?:min|mins|minutes?)(?:${HINDI_LIMIT}|\s+(?:mein|me)\b)`);
const HINDI_PRICE = new RegExp(String.raw`(?:₹|\brs\.?)?\s*\b(\d{2,5})\s*(?:rs|rupees|rupaye|rupay|rupe)?${HINDI_LIMIT}`);
/** Asking for something they had before, instead of describing it. */
export const AGAIN = /\b(?:(?:my|the|your|mera|mere) )?usual\b|\bsame (?:as (?:last time|before|always)|again|thing|order)\b|\b(?:last|previous) (?:time|order)\b|\b(?:reorder|order again)\b|\bhamesha (?:wala|wali|jaisa)\b|\b(?:wahi|phir se|fir se|pichla|pichli)\b/g;
export const LAST_ONE = /\blast\b|\bprevious\b|\bpichl[ai]\b/;
const ALSO = String.raw`((?:\s*(?:,|and|or|nor|&)\s*(?:no\s+)?[a-z]+)*)`;

/**
 * Reads limits written inside the free-text query, because a small model often
 * sends the user's whole sentence. "No peanuts" must never search for peanuts.
 */
export function parseQuery(query: string, vocabulary: Set<string>): Parsed {
  const out: Parsed = { terms: [], unknown: [], avoid: [], unchecked: [], vegOnly: false, jain: false };
  const isAllergen = (word: string) => { const found = normalizeAllergens([word]); return found.length > 0 && found.every(isKnownAllergen); };
  // "no nuts or dairy, and a coke": the list goes on only while the words are allergens.
  const unwanted = (_: string, word: string, more: unknown) => {
    const rest = typeof more === "string" ? more : "";
    const listed = words(rest).filter((w) => !/^(and|or|nor|no)$/.test(w));
    const end = listed.findIndex((w) => !isAllergen(w));
    out.avoid.push(...listed.slice(0, end < 0 ? undefined : end));
    first(word);
    return ` ${end < 0 ? "" : listed.slice(end).join(" ")} `;
  };
  const first = (word: string) => {
    if (/^(spicy|spice|hot|teekha|teekhi|tikha|mirchi)$/.test(word)) out.maxSpice = 1;
    else if (isAllergen(word)) out.avoid.push(word);
    else if (!STOP.has(word)) out.unchecked.push(word);
  };
  const text = query.toLowerCase().replace(/['’]/g, "").replace(/(\d),(?=\d{3})/g, "$1")
    .replace(HINDI_TIME, (_, minutes) => { out.maxEta = Number(minutes); return " "; })
    .replace(HINDI_PRICE, (_, price) => { out.maxPrice = Number(price); return " "; })
    .replace(TIME_LIMIT, (_, minutes) => { out.maxEta = Number(minutes); return " "; })
    .replace(PRICE_LIMIT, (_, a, b, c) => { out.maxPrice = Number(a ?? b ?? c); return " "; })
    .replace(/\bnon[- ]?veg\w*/g, " ")
    .replace(new RegExp(String.raw`\ballergic to\s+([a-z]+)${ALSO}`, "g"), unwanted)
    .replace(/\b([a-z]+)\s+allerg(?:y|ies)\b/g, (all, word) => (isAllergen(word) ? unwanted("", word, "") : all))
    .replace(new RegExp(String.raw`\b(?:no|without|avoid|not|(?:cant|cannot|dont) (?:eat|have|want|like))\s+([a-z]+)${ALSO}`, "g"), unwanted)
    .replace(/\bbina\s+([a-z]+)(?:\s+(?:ke|wala|wali))?\b|\b([a-z]+)\s+(?:ke bina|(?:(?:nahi|nahin|nai|mat)(?:\s+(?:chahiye|dalna|daalna|dalo|ho|hona|khata|khati|khate))?|na\s+(?:dalna|daalna|dalo|ho)))\b/g,
      (_, before, after) => unwanted("", before ?? after, ""))
    .replace(/\b([a-z]+)[- ]free\b/g, (_, word) => unwanted("", word, ""));
  for (const w of words(text)) {
    if (/^(cheap|cheapest|affordable|sasta|saste|sasti)$/.test(w)) out.sort = "price";
    if (/^(fast|quick|quickly|fastest|asap|jaldi)$/.test(w)) out.sort = "eta";
    if (/^(veg|veggie|vegetarian)$/.test(w)) out.vegOnly = true;
    else if (/^\d+$/.test(w) || STOP.has(w) || /^(jaldi|sast[aei])$/.test(w)) continue;
    else if (w === "eggless") out.avoid.push("egg");
    else if (w === "vegan") {
      out.vegOnly = true;
      out.avoid.push("dairy");
    } else if (w === "jain") out.jain = true;
    else if (/^(spicy|teekha|teekhi|tikha|hot|fiery)$/.test(w)) out.minSpice = 4;
    else if (/^(mild|bland)$/.test(w)) out.maxSpice = 1;
    else {
      const term = correct(canon(w), vocabulary);
      if (vocabulary.has(term)) out.terms.push(term);
      else out.unknown.push(w);
    }
  }
  return out;
}
