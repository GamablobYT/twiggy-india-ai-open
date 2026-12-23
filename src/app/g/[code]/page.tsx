import type { Metadata } from "next";
import { AppError } from "@/core/errors";
import { friendToken } from "@/core/friend-cookie";
import { groupView } from "@/core/group";
import { Lamp } from "@/app/_genie/art";
import { FriendPage } from "@/app/_genie/friend-page";
import "@/app/_genie/genie.css";

export const metadata: Metadata = {
  title: "Add your dishes to our order", description: "Pick what you'd like. Your friend places the order for everyone.",
  robots: { index: false }, referrer: "no-referrer", // the address is the key to the order
};

export default async function GroupPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const view = await groupView(code, await friendToken(code)).catch((e) => {
    if (e instanceof AppError) return null;
    throw e;
  });
  if (view) return <FriendPage initial={view} />;
  return (
    <div className="genie friend">
      <main><p className="brand"><Lamp />Twiggy Genie</p><h1>This link doesn't work</h1><p className="lead">Ask your friend to send it again.</p></main>
    </div>
  );
}
