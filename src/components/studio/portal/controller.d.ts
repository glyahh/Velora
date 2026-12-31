export function preloadWater(): void;
export type PortalStartup = "loading" | "animated" | "reducedMotion" | "gpuUnavailable" | "failed";

export function mount(home: HTMLElement, present?: (phase: PortalStartup) => void): {
 transition(direction: "in" | "out" | null, done: () => void): void
 warm(): void
 dispose(): void
}
