/**
 * The plugin's settings, kept per user in this browser by Headlamp: the Argo CD column in
 * resource lists, which Git product a self-hosted repository host runs (for commit and compare
 * links), where the Releases page reads an application's software and client names, and the
 * Release inventory's software rules.
 */
import { ConfigStore } from '@kinvolk/headlamp-plugin/lib';
import { setGitHostRules } from './model/git';

export interface Settings {
  /** "Argo CD" column in Headlamp's resource lists. */
  listColumn?: boolean;
  /** One rule per line: "<host or URL prefix> = <product or link templates>". */
  gitHosts?: string;
  /** Comma-separated places for the software name ("label:…, annotation:…, values:…"). */
  softwareFrom?: string;
  /** Comma-separated places for the client name. */
  clientFrom?: string;
  /** Release inventory: one software rule per line. */
  inventoryRules?: string;
  /** Release inventory: comma-separated field references for the client. */
  inventoryClientFrom?: string;
  /** Release inventory: comma-separated field references for the instance. */
  inventoryInstanceFrom?: string;
}

export const store = new ConfigStore<Settings>('headlamp-argocd-plugin');

export const settings = (): Settings => ({ listColumn: true, ...(store.get() || {}) });

/** Saves a change and applies the Git rules right away; returns the rules' errors, if any. */
export function updateSettings(p: Partial<Settings>): string[] {
  store.update(p);
  return setGitHostRules(settings().gitHosts);
}

/** The settings, re-read when they change. */
export const useSettings: () => Settings = (() => {
  const use = store.useConfig();
  return () => ({ listColumn: true, ...(use() || {}) });
})();

// Links on every page use the rules from the start.
setGitHostRules(settings().gitHosts);
