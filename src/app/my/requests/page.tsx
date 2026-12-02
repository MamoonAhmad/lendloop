"use client";

import { useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import { LoanList } from "@/components/LoanList";
import { PageTitle } from "@/components/ui";

export default function MyRequestsPage() {
  const loans = useQuery(api.loans.myRequests);
  return (
    <div>
      <PageTitle title="My requests" subtitle="Tools you've asked to borrow." />
      <LoanList loans={loans} perspective="borrower" empty="You haven't requested anything yet." />
    </div>
  );
}
