import type { City, Point } from "./geo";

// The street and area at a point, in words, for the rider's address. The lookup is Photon's, on
// OpenStreetMap data. Our server asks, so Photon never learns who the user is, and only when they
// tap "Use my location". Their terms allow occasional use.

type Place = { type?: string; name?: string; housenumber?: string; street?: string; locality?: string; district?: string; postcode?: string };

/** "100 Feet Road, Indiranagar, Bengaluru 560038", or null when the map knows too little to help a rider. */
export function addressOf(p: Place, city: City): string | null {
  const area = [p.locality, p.district].find((a) => a && !/\bward\b/i.test(a)); // riders don't know ward numbers
  const street = p.street ? [p.housenumber, p.street].filter(Boolean).join(" ") : p.type === "street" ? p.name : undefined;
  const parts = [...new Set([street, area].filter((x): x is string => Boolean(x)))];
  if (!parts.length) return null;
  return `${parts.join(", ").slice(0, 150)}, ${city}${p.postcode ? ` ${p.postcode}` : ""}`;
}

/** Null if there is no answer. The location still counts then, and the user types the address. */
export async function addressAt({ lat, lng }: Point, city: City): Promise<string | null> {
  // Four decimals are about ten metres: enough for a street, and less than we were given.
  const query = new URLSearchParams({ lat: lat.toFixed(4), lon: lng.toFixed(4), limit: "1", lang: "en" });
  try {
    const res = await fetch(`https://photon.komoot.io/reverse?${query}`, { signal: AbortSignal.timeout(4_000) });
    if (!res.ok) throw new Error(`Photon answered ${res.status}`);
    const { features } = (await res.json()) as { features?: { properties?: Place }[] };
    const found = features?.[0]?.properties;
    return found ? addressOf(found, city) : null;
  } catch (e) {
    console.error("No address for a location:", (e as Error).message);
    return null;
  }
}
