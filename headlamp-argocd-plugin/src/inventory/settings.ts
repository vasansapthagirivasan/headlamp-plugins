/**
 * The Release inventory's part of the plugin settings: the software rules and where a release's
 * client and instance are read from.
 */
import { Settings } from '../settings';
import { DEFAULT_FIELDS, Fields } from './model/inventory';
import { DEFAULT_CLIENT_FROM, DEFAULT_INSTANCE_FROM, parseRefs, parseRules } from './model/rules';

export { useSettings } from '../settings';

export const DEFAULT_CLIENT_TEXT = DEFAULT_CLIENT_FROM.join(', ');
export const DEFAULT_INSTANCE_TEXT = DEFAULT_INSTANCE_FROM.join(', ');

/** The settings as the model uses them, and the parts that could not be read. */
export function fieldsOf(s: Settings): { fields: Fields; errors: string[] } {
  const rules = parseRules(s.inventoryRules);
  const client = parseRefs(s.inventoryClientFrom);
  const instance = parseRefs(s.inventoryInstanceFrom);
  return {
    fields: {
      rules: rules.rules,
      clientFrom: client.refs.length ? client.refs : DEFAULT_FIELDS.clientFrom,
      instanceFrom: instance.refs.length ? instance.refs : DEFAULT_FIELDS.instanceFrom,
    },
    errors: [...rules.errors, ...client.errors, ...instance.errors],
  };
}
