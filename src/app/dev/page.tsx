import { notFound } from "next/navigation";
import { CITY_NAMES } from "@/core/geo";
import { getDb } from "@/db";
import { restaurants } from "@/db/tables";
import { DevConsole } from "./console";
import "./dev.css";

export const metadata = { title: "Twiggy dev console" };

/** A plain page for trying the commerce API by hand. It does not exist in a production build. */
export default async function DevPage() {
  if (process.env.NODE_ENV !== "development") notFound();
  const rows = await (await getDb()).select().from(restaurants).orderBy(restaurants.id);
  return (
    <DevConsole
      cities={CITY_NAMES}
      restaurants={rows.map((r) => ({
        id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, isOpen: r.isOpen, description: r.description,
      }))}
    />
  );
}
