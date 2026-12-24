import { describe, expect, it } from 'vitest';
import { podResources } from './podResources';

const c = (req?: Record<string, string>, lim?: Record<string, string>, restartPolicy?: string) => ({
  restartPolicy,
  resources: { requests: req, limits: lim },
});

describe('request and limit aggregation', () => {
  it('sums regular containers', () => {
    const r = podResources({
      containers: [
        c({ cpu: '500m', memory: '1Gi' }, { cpu: '1', memory: '2Gi' }),
        c({ cpu: '250m', memory: '512Mi' }, { cpu: '500m', memory: '1Gi' }),
      ],
    });
    expect(r.cpuRequest.value).toBe(750);
    expect(r.memoryRequest.value).toBe(1.5 * 1024 ** 3);
    expect(r.cpuLimit.value).toBe(1500);
    expect(r.memoryLimit.value).toBe(3 * 1024 ** 3);
  });
});

describe('init containers', () => {
  it('uses the init peak when it exceeds the app total', () => {
    const r = podResources({
      containers: [c({ cpu: '200m' })],
      initContainers: [c({ cpu: '1' }), c({ cpu: '500m' })],
    });
    expect(r.cpuRequest.value).toBe(1000); // max(200, max(1000, 500))
  });
  it('uses the app total when it exceeds every init container', () => {
    const r = podResources({
      containers: [c({ cpu: '600m' }), c({ cpu: '600m' })],
      initContainers: [c({ cpu: '1' })],
    });
    expect(r.cpuRequest.value).toBe(1200);
  });
  it('does not add regular init containers together (they run one at a time)', () => {
    const r = podResources({
      containers: [c({ memory: '100Mi' })],
      initContainers: [c({ memory: '1Gi' }), c({ memory: '1Gi' })],
    });
    expect(r.memoryRequest.value).toBe(1024 ** 3);
  });
  it('counts restartable init containers (sidecars) for the Pod lifetime', () => {
    const r = podResources({
      containers: [c({ cpu: '500m' })],
      initContainers: [c({ cpu: '100m' }, undefined, 'Always')],
    });
    expect(r.cpuRequest.value).toBe(600);
  });
  it('adds earlier sidecars to a later regular init container', () => {
    const r = podResources({
      containers: [c({ cpu: '100m' })],
      initContainers: [c({ cpu: '300m' }, undefined, 'Always'), c({ cpu: '2' })],
    });
    // init phase peaks at 2000 + 300 sidecar; steady state is 100 + 300
    expect(r.cpuRequest.value).toBe(2300);
  });
  it('lets a sidecar startup count even if the app total is smaller', () => {
    const r = podResources({
      containers: [c({ cpu: '50m' })],
      initContainers: [c({ cpu: '1' }, undefined, 'Always')],
    });
    expect(r.cpuRequest.value).toBe(1050);
  });
});

describe('pod overhead', () => {
  it('is added once on top of the effective request', () => {
    const r = podResources({
      containers: [c({ cpu: '500m', memory: '1Gi' })],
      overhead: { cpu: '250m', memory: '120Mi' },
    });
    expect(r.cpuRequest.value).toBe(750);
    expect(r.memoryRequest.value).toBe(1024 ** 3 + 120 * 1024 ** 2);
  });
  it('is added to the init-peak case too', () => {
    const r = podResources({
      containers: [c({ cpu: '100m' })],
      initContainers: [c({ cpu: '1' })],
      overhead: { cpu: '100m' },
    });
    expect(r.cpuRequest.value).toBe(1100);
  });
});

describe('missing requests and limits', () => {
  it('flags nothing-set as undefined (N/A), not zero', () => {
    const r = podResources({ containers: [c(), c()] });
    expect(r.cpuRequest.defined).toBe(false);
    expect(r.memoryLimit.defined).toBe(false);
    expect(r.cpuRequest.value).toBe(0);
  });
  it('flags partial coverage as a lower bound', () => {
    const r = podResources({ containers: [c({ cpu: '500m' }), c()] });
    expect(r.cpuRequest.defined).toBe(true);
    expect(r.cpuRequest.partial).toBe(true);
    expect(r.cpuRequest.value).toBe(500);
  });
  it('tracks cpu and memory independently', () => {
    const r = podResources({ containers: [c({ cpu: '1' })] });
    expect(r.cpuRequest.defined).toBe(true);
    expect(r.memoryRequest.defined).toBe(false);
  });
  it('tolerates an undefined spec', () => {
    expect(podResources(undefined).cpuRequest.defined).toBe(false);
  });
});

describe('pod-level resources', () => {
  it('prefers spec.resources over the container sum', () => {
    const r = podResources({
      containers: [c({ cpu: '1' }), c({ cpu: '1' })],
      resources: { requests: { cpu: '1500m' } },
    });
    expect(r.cpuRequest.value).toBe(1500);
  });
});
