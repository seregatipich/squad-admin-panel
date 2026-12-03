import { redirect } from 'next/navigation';

/**
 * `/settings/message-templates` — garnison-backend stores no message templates, so the editor
 * and the pickers in the message and moderation dialogs are gone. The address stays as a
 * redirect while the settings nav (`lib/nav.ts`) still lists it.
 */
export default function MessageTemplatesPage(): never {
  redirect('/settings');
}
