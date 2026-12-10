import { redirect } from "next/navigation";

export default function BidderJobsPage() {
  redirect("/admin/applications?view=bids");
}
