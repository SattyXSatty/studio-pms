const ROLE_LABELS: Record<string, string> = {
  admin: "Admin",
  sales: "Sales / Accounts",
  design_head: "Design Head",
  artist: "Artist",
  client_owner: "Client Owner",
  client_reviewer: "Client Reviewer",
};

export function formatRoleName(role: string): string {
  return ROLE_LABELS[role] ?? role.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function formatStudioRoles(roles?: string[] | null): string {
  if (!roles || roles.length === 0) return "Studio member";
  return roles.map(formatRoleName).join(" + ");
}

export function formatUserRoleSummary(user: {
  side: string;
  studioRoles?: string[] | null;
  memberRole?: string | null;
  isBackupApprover?: boolean | null;
}): string {
  if (user.side === "studio") {
    return formatStudioRoles(user.studioRoles);
  }
  const base = user.memberRole ? formatRoleName(user.memberRole) : "Client";
  return user.isBackupApprover ? `${base} (Backup)` : base;
}
