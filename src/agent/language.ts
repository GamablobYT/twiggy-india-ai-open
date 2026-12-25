import { SAYS } from "@/core/rules";

// Which language to answer in. Left alone, the model keeps to the language a chat began in,
// so one "kuch spicy chahiye" would bring Hinglish replies to every English message after it.

/** Words that make a message Hinglish, however much English is around them. Dish names are not here. */
const HINGLISH = new Set((
  "kuch kuchh mujhe mujhko mera mere meri hume humko aap aapka tum hai hain hoon hun hu tha thi ka ki ke ko se mein kya kyaa kaise kab kaha kahan " +
  "kitna kitne kitni kaun kaunsa kyun kyu nahi nahin nai mat haan haanji han acha accha achha theek thik aur bhi wala wali wale chahiye chaiye chahie " +
  "karo kar karna karke kardo krdo dedo dena dijiye bhej bhejo bhejdo mangwa mangwao mangwado manga mangao mangado dikhao dikha batao bata lao laga " +
  "lagao yaar bhai bhaiya koi sab kam zyada jyada teekha meetha halka abhi aaj jaldi khana khane bhook bhookh wahi ye yeh wo woh isme usme iska uska " +
  "hata hatao rehne chalo bas ek teen toh phir fir"
).split(" "));

/** Words nobody uses in Hinglish on their own. "ok", "please", "thanks", "under" and dish names say nothing either way. */
const ENGLISH = new Set((
  "what whats how which where wheres when why who is are was does did will would can could should have has something anything everything nothing else other another " +
  "i im id ill ive my it its this that these those there their you your want need like with without instead and or for from but not dont " +
  "make show give get tell add remove change more less too very any some of an a"
).split(" "));

function isEnglish(message: string): boolean {
  if (/[^\p{Script=Latin}\P{L}]/u.test(message)) return false; // another script
  const words = message.toLowerCase().replace(/['’]/g, "").split(/[^\p{L}]+/u);
  return !words.some((w) => HINGLISH.has(w)) && words.some((w) => ENGLISH.has(w));
}

/** A line for the app's note, when code can tell. Otherwise the model decides, as for "biryani" or a message in Tamil. */
export function languageNote(message: string): string | null {
  if (Object.values(SAYS).includes(message)) return "The user tapped a button, so its words say nothing about their language. Reply in the language the chat was in.";
  return isEnglish(message) ? "The user's latest message is in English, so write the whole reply in English, even if the chat was in Hindi or Hinglish until now." : null;
}
