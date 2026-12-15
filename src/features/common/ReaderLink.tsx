import { createContext, useContext, type ComponentProps } from "react";
import { handleInternalLinkClick } from "../../lib/url";
import { getRouteState, type RouteState } from "../../router";

export const ReaderNavigation = createContext<((route: RouteState, path: string) => void) | null>(null);

export function ReaderLink({ href, ...props }: ComponentProps<"a"> & { href: string }) {
  const navigate = useContext(ReaderNavigation);
  return <a {...props} href={href} onClick={(event) => {
    event.stopPropagation();
    if (navigate) handleInternalLinkClick(event, () => navigate(getRouteState(href), href));
  }} />;
}
