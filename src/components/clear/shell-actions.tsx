"use client";

import { createContext, useContext } from "react";

/** Shell actions the page header's avatar menu offers (set by AppShell). */
export type ShellActions = { openGlobe?: () => void; toggleSidebar?: () => void; sidebarHidden?: boolean };
export const ShellActionsContext = createContext<ShellActions>({});
export const useShellActions = () => useContext(ShellActionsContext);
