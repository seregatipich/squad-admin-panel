/** The fields of a role that role pickers show, as `GET /api/v1/roles` returns them. */
export interface RoleOption {
  id: string;
  name: string;
  color: string;
  is_system_role: boolean;
}
