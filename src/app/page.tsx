import { pageState } from "@/agent/state";
import { userForToken } from "@/core/accounts";
import { sessionToken } from "@/core/http";
import { Genie } from "./_genie/genie";
import { Welcome } from "./_genie/welcome";
import "./_genie/genie.css";

export default async function Home() {
  const token = await sessionToken();
  const user = token && (await userForToken(token));
  return user ? <Genie initial={await pageState(user)} /> : <Welcome />;
}
