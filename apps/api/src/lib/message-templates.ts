/**
 * Shared vocabulary of the RCON message-template library. The built-in
 * templates are seeded once by migration `0119_message_templates_seed_once`,
 * never at request time, so deleting one is permanent (#36). The category and
 * locale sets live in `@squad/db/schema`, where the `message_templates` CHECK
 * constraints are declared from them.
 */
export { MESSAGE_TEMPLATE_CATEGORIES, MESSAGE_TEMPLATE_LOCALES } from '@squad/db/schema';

export const MESSAGE_BODY_MAX = 512;
