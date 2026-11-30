"use client";
import { switchSessionTerm } from "@/actions/cookies/auth-cookie";
import { _trpc } from "@/components/static-trpc";
import { resolveDashboardNavigation } from "@/features/navigation/dashboard-navigation";
import { useAuth } from "@/hooks/use-auth";
import { useTRPC } from "@/trpc/client";
import { ModuleAccessNotice } from "./settings/module-access-notice";
import type { ModuleId } from "@school-clerk/utils/module-config";
import { createSiteNavContext, SiteNav } from "@school-clerk/site-nav";
import { Icons } from "@school-clerk/ui/custom/icons";
import { usePathname } from "next/navigation";
import { Header } from "./header";
import { toProductPath } from "@school-clerk/tenant-url";
import { TenantLink } from "@school-clerk/tenant-url/next";
import { useLocalTenantHref, useTenantUrl,
} from "@school-clerk/tenant-url/react";
import { AssistantHost } from "./assistant/assistant-host";
import { isAssistantReleasedRole } from "@school-clerk/ai/contracts";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import {
  AcademicDataDirectionProvider,
  type DataDirection,
} from "./academic-data-direction/provider";

const NO_MODULES: readonly ModuleId[] = [];

export function NavLayoutClient({
  children,
  initialRole,
  academicDataDirection,
  schoolId,
}: {
  children: React.ReactNode;
  initialRole?: string | null;
  academicDataDirection: DataDirection;
  schoolId: string;
}) {
  const auth = useAuth();
  const trpc = useTRPC();
  const moduleQuery = useQuery(trpc.schoolSettings.getModules.queryOptions({ schoolId }));
  const moduleAccess = moduleQuery.data?.access;
  // Missing, invalid and failed configuration reads do not grant navigation.
  // Settings and account recovery remain outside module-specific policies.
  const tenantModules = moduleQuery.isError
    ? NO_MODULES
    : (moduleAccess?.effectiveModules ?? NO_MODULES);
  const pathName = usePathname();
  const tenantUrl = useTenantUrl();
  const tenantHref = useLocalTenantHref();
  useEffect(() => {
    if (!auth.isPending && !auth.isSessionError && !auth.id) {
      const login = new URL(tenantHref("/login"), window.location.origin);
      login.searchParams.set("return_to", window.location.pathname + window.location.search);
      window.location.replace(login);
    }
  }, [auth.isPending, auth.isSessionError, auth.id, tenantHref]);
  // The server-resolved context only knows the first request; follow client navigations too.
  const productPathName = tenantUrl
    ? toProductPath(tenantUrl.context, pathName, tenantUrl.config)
    : pathName;
  const navigationRole = auth.role ?? initialRole;
  const navigation = useMemo(
    () => resolveDashboardNavigation(navigationRole, {
      tenantModules,
      institutionType: moduleQuery.data?.institutionType,
    }),
    [navigationRole, tenantModules, moduleQuery.data?.institutionType],
  );
  // The server still decides each role's tools and the school's role grants.
  const canUseChat =
		isAssistantReleasedRole(navigationRole) &&
    tenantModules.includes("AI_ASSISTANT");
  const onLogout = () => {
    window.location.href = tenantHref("/signout");
  };

  return (
    <AcademicDataDirectionProvider direction={academicDataDirection}>
      <SiteNav.Provider
      value={createSiteNavContext({
        pathName: productPathName,
        navigation,
        Link: TenantLink,
        mobileSidebarLogo: <Icons.LogoLg />,
        mobileSidebarFooter: (
          <SidebarUserMenu
            auth={auth}
            dropdownSide="top"
            expanded
            onLogout={onLogout}
          />
        ),
      })}
    >
      <div className="relative ">
        <SiteNav.Sidebar>
          <SidebarUserMenu auth={auth} onLogout={onLogout} />
        </SiteNav.Sidebar>
        <SiteNav.Shell className="pb-8">
          <WorkspaceTermBootstrap enabled={tenantModules.includes("ACADEMIC_PROGRAMS")} />
          <Header />
          <div className="min-w-0 px-2 sm:px-6">
            <ModuleAccessNotice
              status={moduleQuery.isError ? "error" : (moduleAccess?.status ?? "loading")
								}
              canManage={navigationRole === "Admin" || navigationRole === "ADMIN"}
              isFetching={moduleQuery.isFetching}
              onRetry={() => { void moduleQuery.refetch(); }}
            />
            {children}
          </div>
        </SiteNav.Shell>
					<AssistantHost
						available={canUseChat}
						scope={[
							schoolId,
							auth.id,
							auth.profile?.sessionId,
							auth.profile?.termId,
						].join(":")}
					/>
				</div>
      </SiteNav.Provider>
    </AcademicDataDirectionProvider>
  );
}

function WorkspaceTermBootstrap({ enabled }: { enabled: boolean }) {
  const auth = useAuth();
  const didSwitchTerm = useRef(false);
  const shouldSelectTerm = enabled && !!auth.profile?.schoolId && !auth.profile?.termId;
  const { data: dashboardData } = useQuery(
    _trpc.academics.dashboard.queryOptions(
      {},
      {
        enabled: shouldSelectTerm,
      },
    ),
  );

  useEffect(() => {
    if (!shouldSelectTerm || didSwitchTerm.current) return;

    const currentSession = dashboardData?.sessions?.find(
      (session) => session.currentTerm,
    );
    const currentTerm = currentSession?.currentTerm;

    if (!currentSession || !currentTerm) return;

    didSwitchTerm.current = true;
    switchSessionTerm({
      termId: currentTerm.id,
      termTitle: currentTerm.title,
      sessionId: currentSession.id,
      sessionTitle: currentSession.name,
    })
      .then(() => {
        window.location.reload();
      })
      .catch(() => {
        didSwitchTerm.current = false;
      });
  }, [dashboardData?.sessions, shouldSelectTerm]);

  return null;
}

function SidebarUserMenu({
  auth,
  onLogout,
  expanded,
  dropdownSide,
}: {
  auth: ReturnType<typeof useAuth>;
  onLogout: () => void;
  expanded?: boolean;
  dropdownSide?: "top" | "right" | "bottom" | "left";
}) {
  return (
    <SiteNav.User
      user={auth}
      onLogout={onLogout}
      expanded={expanded}
      dropdownSide={dropdownSide}
    />
  );
}
