import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";

// PCC runs Persistent on any model. The Codex provider runs it alone without
// PCC, and otherwise only adds what Astra has for it. One of them owns the
// command, the sleep tool and the instructions.
const CHANNEL = "pi-codex-persistent:v1";

type Request =
	| { protocol: 1; action: "host"; hosted?: boolean }
	| { protocol: 1; action: "native"; ctx: ExtensionContext; native?: boolean }
	| { protocol: 1; action: "changed"; ctx: ExtensionContext };

/** What the Codex provider adds on the models it can run Persistent on natively. */
export interface NativePersistent {
	supports(ctx: ExtensionContext): boolean;
	changed(ctx: ExtensionContext): void;
}

const listen = (pi: ExtensionAPI, handle: (request: Request) => void) =>
	pi.events.on(CHANNEL, (value) => {
		const request = value as Request | undefined;
		if (request?.protocol === 1) handle(request);
	});

export function registerPersistentHost(
	pi: ExtensionAPI,
	hosts: () => boolean,
): () => void {
	return listen(pi, (request) => {
		if (request.action === "host" && hosts()) request.hosted = true;
	});
}

export function hasPersistentHost(pi: ExtensionAPI): boolean {
	const request: Request = { protocol: 1, action: "host" };
	pi.events.emit(CHANNEL, request);
	return request.hosted === true;
}

export function registerNativePersistent(
	pi: ExtensionAPI,
	native: NativePersistent,
): () => void {
	return listen(pi, (request) => {
		if (request.action === "native" && native.supports(request.ctx))
			request.native = true;
		else if (request.action === "changed") native.changed(request.ctx);
	});
}

export function nativePersistent(pi: ExtensionAPI): NativePersistent {
	return {
		supports(ctx) {
			const request: Request = { protocol: 1, action: "native", ctx };
			pi.events.emit(CHANNEL, request);
			return request.native === true;
		},
		changed(ctx) {
			pi.events.emit(CHANNEL, {
				protocol: 1,
				action: "changed",
				ctx,
			} satisfies Request);
		},
	};
}
