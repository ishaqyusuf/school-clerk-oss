"use client";

import { clearAuthCookie } from "@/actions/cookies/auth-cookie";
import { authClient } from "@/auth/client";
import { clearImportDrafts } from "@/features/import-center/draft";
import { useLocalTenantHref } from "@school-clerk/tenant-url/react";
import { useEffect } from "react";

export default function SignoutPage() {
  const tenantHref = useLocalTenantHref();

  useEffect(() => {
    try {
      clearImportDrafts();
    } catch {
      /* Storage may be unavailable; sign-out continues. */
    }
    void clearAuthCookie().finally(() => {
      void authClient.signOut({
        fetchOptions: {
          onSuccess: () => {
            window.location.replace(tenantHref("/login"));
          },
        },
      });
    });
  }, [tenantHref]);

  return <></>;
}
