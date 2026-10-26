import { redirect } from "next/navigation";

// The one creator is the start page; the list of videos is a click away.
export default function Home() {
  redirect("/create");
}
