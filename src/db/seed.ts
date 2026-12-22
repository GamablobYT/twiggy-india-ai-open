import { readFile } from "node:fs/promises";
import { getTableColumns, sql } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import type { Db } from "./index";
import { dishes, restaurants } from "./tables";

const DATA = "./twiggy_genie_v1";
const readJson = async (file: string) => JSON.parse(await readFile(`${DATA}/${file}`, "utf8"));

/** On conflict, overwrite every column with the dataset's value. */
function overwrite(table: PgTable) {
  return Object.fromEntries(
    Object.entries(getTableColumns(table)).map(([key, col]) => [key, sql.raw(`excluded."${col.name}"`)]),
  );
}

export async function seed(db: Db) {
  const rs: any[] = await readJson("restaurants.json");
  const ds: any[] = await readJson("dishes.json");

  await db.insert(restaurants).values(rs.map((r) => ({
    id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, description: r.description,
    lat: r.lat, lng: r.lng, rating: r.rating, openHours: r.open_hours, isOpen: r.is_open,
    priceBand: r.price_band,
  }))).onConflictDoUpdate({ target: restaurants.id, set: overwrite(restaurants) });

  for (let i = 0; i < ds.length; i += 500) {
    await db.insert(dishes).values(ds.slice(i, i + 500).map((d) => ({
      id: d.id, restaurantId: d.restaurant_id, name: d.name, vegType: d.veg_type,
      jainFriendly: d.jain_friendly, spiceLevel: d.spice_level, allergens: d.allergens,
      price: d.price, prepMinutes: d.prep_minutes, rating: d.rating,
    }))).onConflictDoUpdate({ target: dishes.id, set: overwrite(dishes) });
  }
  return { restaurants: rs.length, dishes: ds.length };
}
