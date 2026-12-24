/* eslint-disable no-magic-numbers -- test fixtures are literal manifests */
/** Small manifest builders for unit tests. */
import {
  Container,
  EndpointSlice,
  Ingress,
  Node,
  OwnerReference,
  Pod,
  PodSpec,
  Service,
  ServicePort,
} from './types';

export function pod(
  name: string,
  o: {
    ns?: string;
    labels?: Record<string, string>;
    node?: string;
    containers?: Container[];
    spec?: Partial<PodSpec>;
    ready?: boolean;
    phase?: string;
    owner?: OwnerReference;
    ip?: string;
  } = {}
): Pod {
  return {
    metadata: {
      name,
      namespace: o.ns ?? 'default',
      labels: o.labels ?? {},
      ownerReferences: o.owner ? [o.owner] : undefined,
      uid: `uid-${name}`,
    },
    spec: {
      nodeName: o.node,
      containers: o.containers ?? [{ name: 'app', image: 'example/app:1.0' }],
      ...o.spec,
    },
    status: {
      phase: o.phase ?? 'Running',
      podIP: o.ip,
      conditions: [{ type: 'Ready', status: o.ready === false ? 'False' : 'True' }],
    },
  };
}

export function svc(
  name: string,
  selector: Record<string, string> | undefined,
  ports: ServicePort[],
  o: { ns?: string; type?: string; clusterIP?: string } = {}
): Service {
  return {
    metadata: { name, namespace: o.ns ?? 'default' },
    spec: { selector, ports, type: o.type ?? 'ClusterIP', clusterIP: o.clusterIP ?? '10.0.0.10' },
  };
}

export function slice(
  service: string,
  endpoints: Array<{ pod: string; ip: string; ready?: boolean; terminating?: boolean }>,
  o: { ns?: string; name?: string } = {}
): EndpointSlice {
  return {
    metadata: {
      name: o.name ?? `${service}-abc`,
      namespace: o.ns ?? 'default',
      labels: { 'kubernetes.io/service-name': service },
    },
    addressType: 'IPv4',
    endpoints: endpoints.map(e => ({
      addresses: [e.ip],
      conditions: { ready: e.ready ?? true, terminating: e.terminating ?? false },
      targetRef: { kind: 'Pod', name: e.pod, namespace: o.ns ?? 'default' },
    })),
  };
}

export function ingress(
  name: string,
  host: string,
  service: string,
  port: number,
  tls?: string
): Ingress {
  return {
    metadata: { name, namespace: 'default' },
    spec: {
      ingressClassName: 'traefik',
      tls: tls ? [{ hosts: [host], secretName: tls }] : undefined,
      rules: [
        {
          host,
          http: {
            paths: [
              {
                path: '/',
                pathType: 'Prefix',
                backend: { service: { name: service, port: { number: port } } },
              },
            ],
          },
        },
      ],
    },
  };
}

export function node(name: string, labels: Record<string, string> = {}, taints = []): Node {
  return {
    metadata: { name, labels: { 'kubernetes.io/hostname': name, ...labels } },
    spec: { taints },
    status: {
      conditions: [{ type: 'Ready', status: 'True' }],
      allocatable: { cpu: '4', memory: '8Gi', pods: '110' },
    },
  };
}

export const rsOwner = (name: string): OwnerReference => ({
  kind: 'ReplicaSet',
  name,
  controller: true,
  apiVersion: 'apps/v1',
});
