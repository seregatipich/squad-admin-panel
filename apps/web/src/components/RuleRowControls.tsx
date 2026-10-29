import { IconButton, Switch, TrashIcon } from '@/components/ui';

/**
 * The right-hand controls of a rule row on the settings pages that list rules (alerts,
 * automation): the on/off state text, the enable switch and, for a manager, the delete button.
 * A page adds its own extra controls (such as a dry-run button) next to it.
 *
 * @param name The rule's name; it goes into the switch and delete-button labels.
 * @param enabled Whether the rule is on.
 * @param canManage Whether the viewer may change rules; without it the switch is disabled and
 *   the delete button is not rendered.
 * @param busy A request for this rule is in flight: both controls are disabled meanwhile.
 * @param onToggle Called with the switch's new state.
 * @param onDelete Called when the delete button is pressed; the page asks for confirmation.
 */
export function RuleRowControls({
  name,
  enabled,
  canManage,
  busy,
  onToggle,
  onDelete,
}: {
  name: string;
  enabled: boolean;
  canManage: boolean;
  busy: boolean;
  onToggle: (next: boolean) => void;
  onDelete: () => void;
}) {
  return (
    <>
      <span className="text-xs text-ink-3">{enabled ? 'Включено' : 'Выключено'}</span>
      <Switch
        label={`Включить правило ${name}`}
        checked={enabled}
        disabled={!canManage || busy}
        onChange={onToggle}
      />
      {canManage ? (
        <IconButton
          icon={<TrashIcon />}
          label={`Удалить правило ${name}`}
          tone="destructive"
          disabled={busy}
          onClick={onDelete}
        />
      ) : null}
    </>
  );
}
