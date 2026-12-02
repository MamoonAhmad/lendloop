import type { AuthConfig } from "convex/server";

// Clerk issues a JWT from its "convex" JWT template; Convex verifies it against
// this issuer. Set CLERK_JWT_ISSUER_DOMAIN on the Convex deployment.
export default {
  providers: [
    {
      domain: process.env.CLERK_JWT_ISSUER_DOMAIN!,
      applicationID: "convex",
    },
  ],
} satisfies AuthConfig;
