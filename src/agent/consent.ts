// Decides, in code, whether a message is a plain yes. The model never decides
// this: place_order is blocked unless the user's own latest message passes here.

const YES = /(^| )(yes|yeah|yep|yup|yess|ya|haan|haanji|han|ha|haa|ji|ok|okay|okey|sure|confirm|confirmed|proceed|bilkul|absolutely|definitely|हाँ|हां|जी|kar do|kar dijiye|kar dijie|kar dein|go ahead|do it|place it|order it|order kar|place the order|place order|place my order)( |$)/;

/** Every word of a yes must be on this list, so "yes but make it two" is not one. */
const ALLOWED = new Set((
  "yes yeah yep yup yess ya haan haanji han ha haa ji ok okay okey sure confirm confirmed proceed bilkul absolutely definitely " +
  "हाँ हां जी kar karo krdo kardo go ahead it place placed order the my this that please plz pls now thanks thank you " +
  "great perfect good fine correct right thats looks sounds all lets and still theek thik hai sahi chalo bhai yaar"
).split(" "));

export function isYes(message: string): boolean {
  if (/[?0-9]/.test(message)) return false;
  const text = message.toLowerCase().normalize("NFC").replace(/['’]/g, "").replace(/[^\p{L}\p{M}]+/gu, " ").trim();
  if (!text || text.length > 80 || !YES.test(text)) return false;
  // "do" is Hindi for two, so it only counts inside these phrases.
  return text.replace(/\b(kar do|kar dijiye|kar dijie|kar dein|do it|de do)\b/g, "ok").split(" ").every((w) => ALLOWED.has(w));
}
