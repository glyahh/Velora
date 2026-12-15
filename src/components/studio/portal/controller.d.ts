export function mount(home: HTMLElement): {
 transition(direction: "in" | "out" | null, done: () => void): void
 dispose(): void
}
