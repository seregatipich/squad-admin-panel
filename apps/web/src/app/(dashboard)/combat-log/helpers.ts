import { rolesOfSoldierPawn } from '@squad/shared-config/soldier-kit';
import { kitIconSrc, kitLabel } from '../servers/[id]/roster-format';

/** How a stored kit is shown: the label, the icon when every candidate role shares one, the role ids. */
export interface KitDisplay {
  label: string;
  iconSrc: string | null;
  /** The role ids behind the label, for the tooltip. */
  title: string;
}

/**
 * Turns `combat_events.attacker_kit` / `victim_kit` into what the kill feed shows. A role id
 * (`RU_Medic_01`) is one kit; a soldier pawn class (`BP_Soldier_ADF_MachineGunner`), stored when the
 * log did not settle which of the pawn's roles the player had, shows every candidate («MachineGunner / Raider»)
 * and an icon only when they all share it. `null` for a row without a kit (rows before the kits were
 * recorded, vehicles, bleed-outs of an unknown player).
 */
export function kitDisplay(kit: string | null): KitDisplay | null {
  if (!kit) return null;
  const pawnRoles = rolesOfSoldierPawn(kit);
  const roles = pawnRoles.length > 0 ? pawnRoles : [kit];
  const labels = [...new Set(roles.map((role) => kitLabel(role) ?? role))];
  const icons = new Set(roles.map(kitIconSrc));
  const [icon] = icons;
  return {
    label: labels.join(' / '),
    iconSrc: icons.size === 1 ? (icon ?? null) : null,
    title: roles.join(', '),
  };
}
