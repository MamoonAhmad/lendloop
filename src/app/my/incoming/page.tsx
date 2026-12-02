"use client";

import { useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import { LoanList } from "@/components/LoanList";
import { PageTitle } from "@/components/ui";

export default function IncomingRequestsPage() {
  const loans = useQuery(api.loans.incoming);
  return (
    <div>
      <PageTitle title="Incoming requests" subtitle="Neighbors asking to borrow your tools." />
      <LoanList loans={loans} perspective="lender" empty="No one has asked to borrow your tools yet." />
    </div>
  );
}
