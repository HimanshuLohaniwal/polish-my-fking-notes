/**
 * Error with a message that is safe to show directly to the user.
 */
export class PolishError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'PolishError';
	}
}

/**
 * Thrown when a polish run is stopped on purpose: the user cancelled it or the
 * note was edited while the model was working.
 */
export class PolishCancelledError extends PolishError {
	constructor(message = 'Polishing was cancelled.') {
		super(message);
		this.name = 'PolishCancelledError';
	}
}
