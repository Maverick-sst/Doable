import { redirect } from "next/navigation";

/** Old address of the project list, which is now part of Home. */
export default function DashboardPage() {
  redirect("/");
}
