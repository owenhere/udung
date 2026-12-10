import type { UserRole } from "@/types";
import { USER_ROLES } from "@/types";

/** Normalize stored/legacy user docs to a canonical role. */
export function normalizeUserRole(user: {
  role?: unknown;
  isAdmin?: unknown;
} | null | undefined): UserRole {
  if (!user) return "caller";
  if (typeof user.role === "string" && USER_ROLES.includes(user.role as UserRole)) {
    return user.role as UserRole;
  }
  if (user.isAdmin === true) return "admin";
  return "caller";
}

export function isAdminRole(role: UserRole | string | null | undefined): boolean {
  return role === "admin";
}

export function isBidderRole(role: UserRole | string | null | undefined): boolean {
  return role === "bidder";
}

export function isKnownUserRole(value: unknown): value is UserRole {
  return typeof value === "string" && USER_ROLES.includes(value as UserRole);
}

/** Keep isAdmin in sync with role for legacy callers. */
export function roleToIsAdmin(role: UserRole): boolean {
  return role === "admin";
}

export function homePathForRole(role: UserRole): string {
  if (isAdminRole(role)) return "/admin/dashboard";
  if (isBidderRole(role)) return "/calendar";
  return "/calendar";
}
