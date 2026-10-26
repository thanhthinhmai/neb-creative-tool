import { redirect } from "next/navigation";

// Merged into the one creator (/create) and the one list (/videos); a project's plan stays at /social/[id].
export default function SocialPage() {
  redirect("/videos?kind=social");
}
