/**
 * A team's content is locked unless the viewer is an admin or leads that team (spec section 4).
 * Learners see every team locked until M4 adds assignments, which will open the teams whose courses they hold.
 */
export const isTeamLocked = (user, isLeadOfTeam) => !(user.role === 'admin' || isLeadOfTeam);
