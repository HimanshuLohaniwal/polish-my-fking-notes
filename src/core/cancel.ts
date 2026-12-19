import { PolishCancelledError } from './errors';

/**
 * Minimal cancellation token. Lets the UI cancel a polish run even while a
 * long Ollama request is still in flight: `race()` rejects at once and the
 * late model response is ignored.
 */
export class CancelToken {
	private cancelled = false;
	private readonly listeners = new Set<() => void>();

	get isCancelled(): boolean {
		return this.cancelled;
	}

	cancel(): void {
		if (this.cancelled) {
			return;
		}
		this.cancelled = true;
		for (const listener of [...this.listeners]) {
			listener();
		}
		this.listeners.clear();
	}

	/** Registers a listener; fires immediately if the token is already cancelled. */
	onCancel(listener: () => void): () => void {
		if (this.cancelled) {
			listener();
			return () => {};
		}
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	/** Resolves/rejects like `promise`, unless cancelled first. */
	race<T>(promise: Promise<T>): Promise<T> {
		return new Promise<T>((resolve, reject) => {
			const off = this.onCancel(() => reject(new PolishCancelledError()));
			promise.then(
				(value) => {
					off();
					resolve(value);
				},
				(error: unknown) => {
					off();
					reject(error instanceof Error ? error : new Error(String(error)));
				},
			);
		});
	}
}
