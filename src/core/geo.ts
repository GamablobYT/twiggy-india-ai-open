/** City centres, taken as the mean location of each city's restaurants in the dataset. */
export const CITIES = {
  Bengaluru: { lat: 12.968, lng: 77.587 },
  Mumbai: { lat: 19.059, lng: 72.878 },
  Delhi: { lat: 28.622, lng: 77.215 },
  Hyderabad: { lat: 17.389, lng: 78.48 },
  Chennai: { lat: 13.069, lng: 80.275 },
  Pune: { lat: 18.512, lng: 73.874 },
} as const;

export type City = keyof typeof CITIES;
export const CITY_NAMES = Object.keys(CITIES) as [City, ...City[]];

const ALIASES: Record<string, City> = {
  bangalore: "Bengaluru", bombay: "Mumbai", "new delhi": "Delhi", madras: "Chennai", poona: "Pune",
};

export function parseCity(input: string): City | undefined {
  const key = input.trim().toLowerCase();
  return ALIASES[key] ?? CITY_NAMES.find((c) => c.toLowerCase() === key);
}

export type Point = { lat: number; lng: number };

const ROAD_FACTOR = 1.3; // roads are longer than the straight line
const SPEED_KMH = 25;

export function distanceKm(a: Point, b: Point) {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

const MAX_KM_FROM_CENTRE = 40;
export const isIn = (point: Point, city: City) => distanceKm(point, CITIES[city]) <= MAX_KM_FROM_CENTRE;
export const cityAt = (point: Point) => CITY_NAMES.find((c) => isIn(point, c));

export function travelMinutes(a: Point, b: Point) {
  return Math.ceil(((distanceKm(a, b) * ROAD_FACTOR) / SPEED_KMH) * 60);
}
