import type { User } from "@/db/tables";
import { CITIES, type City } from "./geo";
import { getSettings } from "./settings";

// What time it is for the user, and what it is like outside. Used only for ideas:
// it never changes what is safe, in stock or allowed.

export type Weather = { celsius: number; kind: "rain" | "hot" | "cold" | "mild" };
export type Moment = { part: "breakfast" | "lunch" | "evening" | "dinner" | "late"; weather: Weather | null; line: string };

const GOOD_MS = 30 * 60_000, FAILED_MS = 5 * 60_000;
const cache = new Map<string, { until: number; weather: Promise<Weather | null> }>();

/** From Open-Meteo, for the centre of the city. The user's own address is never sent. */
async function load(city: City): Promise<Weather | null> {
  const { lat, lng } = CITIES[city];
  const res = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current=temperature_2m,precipitation,weather_code`, { signal: AbortSignal.timeout(1500) });
  if (!res.ok) throw new Error(`Weather: ${res.status}`);
  const { temperature_2m, precipitation, weather_code: code } = (await res.json()).current;
  if (typeof temperature_2m !== "number") throw new Error("Weather: no temperature");
  const wet = precipitation > 0 || (code >= 51 && code <= 67) || (code >= 80 && code <= 82) || code >= 95;
  return { celsius: Math.round(temperature_2m), kind: wet ? "rain" : temperature_2m >= 32 ? "hot" : temperature_2m <= 18 ? "cold" : "mild" };
}

/** Never fails and never holds up a page for long: without weather there is still the time of day. */
function weatherIn(city: City) {
  const now = Date.now(), known = cache.get(city);
  if (known && known.until > now) return known.weather;
  const entry = { until: now + GOOD_MS, weather: load(city).catch(() => { entry.until = Date.now() + FAILED_MS; return null; }) };
  cache.set(city, entry);
  return entry.weather;
}

const hourInIndia = (now: Date) => Number(now.toLocaleString("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", hour12: false })) % 24;
const partOf = (hour: number): Moment["part"] =>
  hour < 5 ? "late" : hour < 11 ? "breakfast" : hour < 16 ? "lunch" : hour < 19 ? "evening" : hour < 23 ? "dinner" : "late";

const DAYPART = { breakfast: "morning", lunch: "afternoon", evening: "evening", dinner: "night", late: "late night" };
const FEEL = { rain: "Rainy", hot: "Hot", cold: "Chilly", mild: "Pleasant" };

export function describeMoment(now: Date, weather: Weather | null, city: string): Moment {
  const part = partOf(hourInIndia(now)), when = DAYPART[part];
  return {
    part, weather,
    line: weather ? `${FEEL[weather.kind]} ${when} in ${city}, ${weather.celsius}°C` : `${when[0]!.toUpperCase()}${when.slice(1)} in ${city}`,
  };
}

export const momentFor = async (user: Pick<User, "city">, now = new Date()) =>
  describeMoment(now, (await getSettings()).weather === "off" ? null : await weatherIn(user.city as City), user.city);

const BY_TIME: Record<Moment["part"], string[]> = {
  breakfast: ["Idli Sambar", "Rava Upma", "Aloo Paratha", "Masala Dosa"],
  lunch: ["Veg Thali", "Hyderabadi Chicken Biryani", "Veg Dum Biryani", "Dal Makhani", "Millet Khichdi", "Lemon Rice"],
  evening: ["Pani Puri", "Bhel Puri", "Medu Vada", "Sprouts Chaat", "Vada Pav"],
  dinner: ["Butter Chicken", "Paneer Butter Masala", "Mutton Biryani", "Paneer Biryani", "Fish Fry", "Jeera Rice"],
  late: ["Chicken Kathi Roll", "Veg Hakka Noodles", "Masala Dosa", "Idli Sambar"],
};
const BY_WEATHER: Record<Weather["kind"], string[]> = {
  rain: ["Pav Bhaji", "Veg Manchurian", "Medu Vada", "Chilli Paneer"],
  hot: ["Fruit Custard", "Quinoa Salad", "Paneer Tikka Salad", "Bhel Puri", "Lemon Rice"],
  cold: ["Dal Makhani", "Rogan Josh", "Gulab Jamun", "Chole Bhature", "Idli Sambar"],
  mild: [],
};
const FOR_TIME = { breakfast: "for breakfast", lunch: "for lunch", evening: "for an evening snack", dinner: "for dinner", late: "for a late bite" };
const FOR_WEATHER = { rain: "for this rain", hot: "to beat the heat", cold: "to warm up", mild: "" };

/** Dishes that suit the moment, best first. Whether they can be ordered is for search to say. */
export const cravingsFor = ({ part, weather }: Moment) => ({
  weather: weather ? BY_WEATHER[weather.kind].map((dish) => ({ dish, why: FOR_WEATHER[weather.kind] })) : [],
  time: BY_TIME[part].map((dish) => ({ dish, why: FOR_TIME[part] })),
});
