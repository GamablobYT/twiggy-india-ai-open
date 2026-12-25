// Hindi in English letters, the way people type it. What someone says is always written like this,
// because most people who speak Hindi to an app also chat in English letters, and Genie answers in
// the script it is given. A message typed in Devanagari is left alone.

/** Words that make a sentence Hinglish, however much English is around them. Dish names are not here. */
const WORDS = new Set((
  "kuch kuchh mujhe mujhko mera mere meri hume humko aap aapka aapki aapke tum hai hain hoon hun hu tha thi ka ki ke ko se mein kya kyaa kaise kab kaha kahan " +
  "kitna kitne kitni kaun kaunsa kyun kyu kyunki nahi nahin nai mat haan haanji han acha accha achha theek thik aur bhi wala wali wale chahiye chaiye chahie " +
  "karo kar karna karke kardo krdo dedo dena dijiye kijiye bhej bhejo bhejdo mangwa mangwao mangwado manga mangao mangado dikhao dikha batao bata bataiye lao laga " +
  "lagao yaar bhai bhaiya koi sab kam zyada jyada teekha meetha halka abhi aaj jaldi khana khane bhook bhookh wahi ye yeh wo woh isme usme iska uska " +
  "hata hatao rehne chalo bas ek teen toh phir fir gaya gayi hua raha rahi jayega jayegi jaayega jaayegi hoga hogi doon liye lekin lagbhag sakte sakta"
).split(" "));

export const wordsOf = (text: string) => text.toLowerCase().replace(/['’]/g, "").split(/[^\p{L}]+/u).filter(Boolean);
export const isHinglish = (text: string) => wordsOf(text).some((w) => WORDS.has(w));
/** Which voice should read this. English letters alone would make a voice read Hindi as if it were English. */
export const soundsHindi = (text: string) => /\p{Script=Devanagari}/u.test(text) || isHinglish(text);

/** Words that people don't spell the way they sound, and English ones that come back in Hindi letters. */
const KNOWN: Record<string, string> = Object.fromEntries((
  "हाँ haan हां haan हा haan नहीं nahi में mein मैं main यह ye वह wo कुछ kuch अच्छा accha चाहिए chahiye चाहिये chahiye दीजिए dijiye दीजिये dijiye कीजिए kijiye कीजिये kijiye " +
  "चाट chaat नान naan पाव pav वड़ा vada छोले chole भटूरे bhature चाय chai रायता raita खाना khana पूरी puri सांभर sambar मखनी makhani झींगा jhinga मूंगफली moongphali हैदराबादी hyderabadi रुपये rupaye रुपए rupaye " +
  "यस yes ओके ok ओक ok प्लीज please प्लीज़ please ऑर्डर order आर्डर order प्लेस place कन्फर्म confirm कंफर्म confirm कैंसिल cancel नो no थैंक्स thanks बजट budget मिनट minute " +
  "चिकन chicken मटन mutton एग egg बटर butter चीज़ cheese राइस rice करी curry वेज veg नॉनवेज nonveg फ्राइड fried नूडल्स noodles स्पाइसी spicy स्वीट sweet डिलीवरी delivery रेस्टोरेंट restaurant टाइम time"
).split(" ").reduce<[string, string][]>((all, w, i, list) => (i % 2 ? all : [...all, [w.normalize("NFC"), list[i + 1]!]]), []));

const pairs = (s: string) => new Map(s.split(" ").map((p) => [p[0]!, p.slice(1)] as const));
const CONSONANTS = pairs("कk खkh गg घgh ङn चch छchh जj झjh ञn टt ठth डd ढdh णn तt थth दd धdh नn पp फph बb भbh मm यy रr लl ळl वw शsh षsh सs हh");
const WITH_DOT = pairs("कq खkh गgh जz फf"); // क़ ख़ ग़ ज़ फ़
const VOWELS = pairs("अa आa इi ईee उu ऊoo ऋri एe ऐai ऍe ऑo ओo औau");
const SIGNS = pairs("ाa िi ीee ुu ूoo ृri ेe ैai ॅe ॉo ोo ौau");
const DOT = "\u093C", SILENT = "\u094D", NASAL = /[\u0901\u0902]/;

function spell(word: string): string {
  const known = KNOWN[word];
  if (known) return known;
  const sounds: { c: string; v: string; own?: boolean; nasal?: boolean }[] = [];
  for (const ch of word) {
    const last = sounds.at(-1);
    if (CONSONANTS.has(ch)) sounds.push({ c: ch, v: "a", own: true });
    else if (VOWELS.has(ch)) sounds.push({ c: "", v: VOWELS.get(ch)! });
    else if (!last) continue;
    else if (ch === DOT) last.c += ch;
    else if (ch === SILENT) { last.v = ""; last.own = false; }
    else if (SIGNS.has(ch)) { last.v = SIGNS.get(ch)!; last.own = false; }
    else if (NASAL.test(ch)) last.nasal = true;
  }
  // The "a" inside a consonant is silent at the end of a word, and between two sounded syllables: kit(a)naa is "kitna".
  for (let i = sounds.length - 1; i > 0; i--) {
    const s = sounds[i]!, before = sounds[i - 1]!, after = sounds[i + 1];
    if (s.own && !s.nasal && (!after || (after.c && after.v && before.v))) s.v = "";
  }
  return sounds.map(({ c, v, nasal }, i) => {
    const after = sounds[i + 1], letter = c.endsWith(DOT) ? WITH_DOT.get(c[0]!) ?? CONSONANTS.get(c[0]!) : CONSONANTS.get(c) ?? "";
    // Long vowels are written short at the end, and after another vowel: "ji", "bhai".
    const short = (!after && !nasal) || !c ? v.replace("ee", "i").replace("oo", "u") : v;
    const glide = v === "i" && after && !after.c && after.v === "e" ? "y" : ""; // "chahiye"
    return `${letter}${short}${nasal ? (/^[पफबभम]/.test(after?.c ?? "") ? "m" : "n") : ""}${glide}`;
  }).join("");
}

/** Devanagari in English letters. Everything else stays as it is. */
export const romanize = (text: string) => text.normalize("NFC")
  .replace(/[\u200C\u200D]/g, "").replace(/[।॥]/g, ".").replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x966))
  .replace(/[\u0900-\u0963\u0970-\u097F]+/g, spell);
