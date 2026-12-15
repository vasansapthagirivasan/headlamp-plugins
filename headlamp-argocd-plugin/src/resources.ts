/**
 * Resource classes for the Argo CD kinds and the plugin's routes. Argo CD serves a single
 * version (argoproj.io/v1alpha1) of all three kinds.
 */
import { KubeObject, KubeObjectInterface } from '@kinvolk/headlamp-plugin/lib/k8s/cluster';
import { ApplicationJson, ApplicationSetJson, AppProjectJson } from './model/types';

export const PLUGIN = 'argocd-gitops';
export const BASE = `/${PLUGIN}`;

export const ROUTES = {
  apps: `${PLUGIN}-applications`,
  app: `${PLUGIN}-application`,
  appSets: `${PLUGIN}-applicationsets`,
  appSet: `${PLUGIN}-applicationset`,
  projects: `${PLUGIN}-projects`,
  project: `${PLUGIN}-project`,
  resources: `${PLUGIN}-resources`,
  releases: `${PLUGIN}-releases`,
  inventory: `${PLUGIN}-inventory`,
};

/** Headlamp's object shape with the Argo CD spec / status on top. */
type Obj<J> = KubeObjectInterface & Omit<J, 'metadata' | 'apiVersion' | 'kind'>;

export class Application extends KubeObject<Obj<ApplicationJson>> {
  static kind = 'Application';
  static apiName = 'applications';
  static apiVersion = 'argoproj.io/v1alpha1';
  static isNamespaced = true;
  static get detailsRoute() {
    return ROUTES.app;
  }
}

export class ApplicationSet extends KubeObject<Obj<ApplicationSetJson>> {
  static kind = 'ApplicationSet';
  static apiName = 'applicationsets';
  static apiVersion = 'argoproj.io/v1alpha1';
  static isNamespaced = true;
  static get detailsRoute() {
    return ROUTES.appSet;
  }
}

export class AppProject extends KubeObject<Obj<AppProjectJson>> {
  static kind = 'AppProject';
  static apiName = 'appprojects';
  static apiVersion = 'argoproj.io/v1alpha1';
  static isNamespaced = true;
  static get detailsRoute() {
    return ROUTES.project;
  }
}
