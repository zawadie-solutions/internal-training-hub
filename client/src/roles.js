export const ROLE_WORDS = { admin: 'Admin', team_lead: 'Team lead', learner: 'Learner' };
export const ROLES = ['learner', 'team_lead', 'admin'];

/** First word of the name, or the part of the email before the @. */
export function firstName(user) {
  const name = user?.name?.trim();
  if (name) return name.split(/\s+/)[0];
  return (user?.email ?? '').split('@')[0];
}
