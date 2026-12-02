"use client";

import { useAuth } from "@clerk/nextjs";
import { ConvexReactClient, useConvexAuth, useMutation } from "convex/react";
import { ConvexProviderWithClerk } from "convex/react-clerk";
import { useEffect, type ReactNode } from "react";
import { api } from "@convex/_generated/api";

const convex = new ConvexReactClient(process.env.NEXT_PUBLIC_CONVEX_URL!);

/** Creates or refreshes the signed-in user's Convex row from their verified JWT. */
function SyncUser() {
  const { isAuthenticated } = useConvexAuth();
  const syncMe = useMutation(api.users.syncMe);
  useEffect(() => {
    if (isAuthenticated) void syncMe();
  }, [isAuthenticated, syncMe]);
  return null;
}

export function ConvexClientProvider({ children }: { children: ReactNode }) {
  return (
    <ConvexProviderWithClerk client={convex} useAuth={useAuth}>
      <SyncUser />
      {children}
    </ConvexProviderWithClerk>
  );
}
