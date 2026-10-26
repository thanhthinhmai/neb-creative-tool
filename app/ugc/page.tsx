import { redirect } from "next/navigation";

// UGC is a kind in the one creator, not a page of its own.
export default function Page() {
  redirect("/create");
}
