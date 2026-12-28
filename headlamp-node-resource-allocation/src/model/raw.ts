/**
 * The subset of Kubernetes API JSON this plugin reads. Every field is optional because the API
 * omits empty fields; adapters.ts narrows these into the model types.
 */
import { PodSpecLike, PodStatusLike } from './podResources';

type ResourceList = Record<string, string>;

export interface RawMeta {
  name?: string;
  namespace?: string;
  uid?: string;
  labels?: Record<string, string>;
  creationTimestamp?: string;
  deletionTimestamp?: string;
  ownerReferences?: Array<{ kind: string; name: string; controller?: boolean }>;
  /** Field managers; the first entry is the client that created the object. */
  managedFields?: Array<{ manager?: string; operation?: string }>;
}

export interface RawCondition {
  type?: string;
  status?: string;
  reason?: string;
  message?: string;
  lastTransitionTime?: string;
}

export interface RawTaint {
  key: string;
  value?: string;
  effect: string;
}

export interface RawNode {
  metadata?: RawMeta;
  spec?: { unschedulable?: boolean; taints?: RawTaint[]; podCIDR?: string; podCIDRs?: string[] };
  status?: {
    conditions?: RawCondition[];
    capacity?: ResourceList;
    allocatable?: ResourceList;
    nodeInfo?: {
      kubeletVersion?: string;
      osImage?: string;
      architecture?: string;
      containerRuntimeVersion?: string;
    };
  };
}

export interface RawPod {
  metadata?: RawMeta;
  spec?: PodSpecLike;
  status?: PodStatusLike & {
    phase?: string;
    qosClass?: string;
    reason?: string;
    message?: string;
    nominatedNodeName?: string;
    conditions?: RawCondition[];
  };
}

export interface RawUsage {
  cpu?: string;
  memory?: string;
}

export interface RawNodeMetrics {
  metadata?: RawMeta;
  usage?: RawUsage;
}

export interface RawPodMetrics {
  metadata?: RawMeta;
  containers?: Array<{ name?: string; usage?: RawUsage }>;
}

export interface RawList<T> {
  items?: T[];
}

export interface RawEvent {
  reason?: string;
  message?: string;
  /** events.k8s.io/v1 name for message. */
  note?: string;
  type?: string;
  lastTimestamp?: string;
  eventTime?: string;
  count?: number;
  series?: { count?: number; lastObservedTime?: string };
  metadata?: RawMeta;
  involvedObject?: { kind?: string; name?: string; namespace?: string; uid?: string };
  regarding?: { kind?: string; name?: string; namespace?: string; uid?: string };
}
