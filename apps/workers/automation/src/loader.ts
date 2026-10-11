import type { PluginRegistration, PluginRegistry } from './registry.js';

/**
 * Plugins compiled into the automation worker. The list is empty: no
 * first-party automation plugin (AUTO-1 triggers, AUTO-3 alerts, ...) exists.
 * The worker registers only plugins compiled into this array; it does not
 * discover third-party plugin packages from the filesystem.
 */
export const BUILTIN_PLUGINS: PluginRegistration[] = [];

/**
 * Registers every given plugin registration into `registry`, in order.
 * Throws if any manifest is invalid or duplicates an already-registered
 * plugin id — a loader failure is meant to fail worker startup loudly
 * rather than run with a partially-loaded plugin set.
 */
export function loadPlugins(registry: PluginRegistry, plugins: PluginRegistration[]): void {
  for (const plugin of plugins) {
    registry.register(plugin);
  }
}
