// Treat roles as unknown at the policy boundary.
// Unexpected database values must never grant access.
export function canManageMembership(
  actorRole: unknown,
  desiredRole: unknown,
  currentRole: unknown = null,
): boolean {
  const assignable = ['admin', 'assessor', 'viewer'];
  const lowerRoles = ['assessor', 'viewer'];

  if (typeof desiredRole !== 'string' || !assignable.includes(desiredRole)) {
    return false;
  }

  // null means a new membership.
  // Existing owner or unknown roles cannot be modified.
  if (
    currentRole !== null &&
    (typeof currentRole !== 'string' || !assignable.includes(currentRole))
  ) {
    return false;
  }

  if (actorRole === 'owner') {
    return true;
  }

  if (actorRole === 'admin') {
    return (
      lowerRoles.includes(desiredRole) &&
      (currentRole === null || lowerRoles.includes(currentRole as string))
    );
  }

  return false;
}
